//! Audio of the track on the deck: downloaded once per track, then shared by the player, the waveform,
//! slices and the final download.

use crate::downloader::ffmpeg::{detect_ffmpeg, process_audio};
use crate::downloader::hls::{download_hls, download_progressive};
use crate::downloader::workfiles::{is_in_use, InUse};
use crate::models::{AudioFormat, AudioQuality, StreamCandidate, StreamCodec, StreamProtocol, TrackInfo};
use crate::temp_files::{temp_dir, TempFile};
use crate::universal::catalog::album_of;
use crate::universal::ytdlp::{download_with_ytdlp, resolve_ytmatch_on_album};
use crate::{local_media, path_ext_lower, AppState};
use std::collections::{BTreeMap, HashMap};
use std::future::Future;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime};
use tauri::State;
use tokio::sync::watch;

const MAX_AUDIO_CACHE_BYTES: u64 = 150 * 1024 * 1024; // about 50-60 Opus tracks
const CACHE_AGE: Duration = Duration::from_secs(2 * 3600);

/// Address of the SoundCloud stream that the cached audio of a track came from. It is not always the best stream,
/// and an HLS one has to be converted for the player.
static CACHED_STREAM: Mutex<BTreeMap<u64, String>> = Mutex::new(BTreeMap::new());

/// Downloaded audio of a track, shared by the preview, slices and exports for two hours.
pub(crate) fn preview_cache_path(track_id: u64) -> PathBuf {
    temp_dir().join(format!("cache_v2_{track_id}.raw"))
}

/// The file a command works on: a path, or the downloaded audio of the deck track.
pub(crate) fn audio_path(path: Option<String>, track_id: Option<u64>) -> Option<PathBuf> {
    path.filter(|p| !p.trim().is_empty()).map(PathBuf::from).or_else(|| track_id.map(preview_cache_path))
}

fn age(modified: std::io::Result<SystemTime>) -> Option<Duration> {
    modified.ok()?.elapsed().ok()
}

/// Keep the downloaded audio in the temp folder under 150 MB, oldest files first, and remove files left
/// there by killed batches after 30 minutes.
/// Dropped files (`drop_*`) are the only copy a loaded or queued track has, so they stay for a day.
pub fn prune_audio_cache_lru(temp_dir: &Path) {
    let Ok(rd) = std::fs::read_dir(temp_dir) else { return };
    let mut entries: Vec<(PathBuf, u64, SystemTime)> = Vec::new();
    let mut total: u64 = 0;
    for e in rd.flatten() {
        let p = e.path();
        let Some(name) = p.file_name().and_then(|n| n.to_str()) else { continue };
        let Some(meta) = e.metadata().ok().filter(|m| m.is_file()) else { continue };
        if is_in_use(&p) {
            continue;
        }
        if !name.starts_with("cache_v2_") {
            let max_age = Duration::from_secs(if name.starts_with("drop_") { 24 * 3600 } else { 1800 });
            if age(meta.modified()).is_none_or(|age| age > max_age) {
                let _ = std::fs::remove_file(&p);
            }
            continue;
        }
        total += meta.len();
        entries.push((p, meta.len(), meta.modified().unwrap_or(std::time::UNIX_EPOCH)));
    }
    if total <= MAX_AUDIO_CACHE_BYTES {
        return;
    }
    entries.sort_by_key(|(_, _, modified)| *modified);
    for (p, size, _) in entries {
        if total <= MAX_AUDIO_CACHE_BYTES * 80 / 100 {
            break;
        }
        if std::fs::remove_file(&p).is_ok() {
            total -= size;
        }
    }
}

pub type InFlightMap = Arc<Mutex<HashMap<u64, watch::Receiver<()>>>>;

/// Marks a preview download as running. Dropping it (success, error or panic) removes the entry
/// and wakes every waiter, so a failed download can never leave later previews hanging.
struct InFlightGuard {
    map: InFlightMap,
    id: u64,
    _done: watch::Sender<()>,
}

impl InFlightGuard {
    /// Waits until nobody else works on the audio of `id`.
    async fn claim(map: &InFlightMap, id: u64) -> Self {
        loop {
            let mut running = {
                let mut m = map.lock().unwrap_or_else(|e| e.into_inner());
                match m.get(&id) {
                    Some(rx) => rx.clone(),
                    None => {
                        let (tx, rx) = watch::channel(());
                        m.insert(id, rx);
                        return Self { map: map.clone(), id, _done: tx };
                    }
                }
            };
            // Resolves with Err once the sender is dropped, even if that happened before this call.
            let _ = running.changed().await;
        }
    }
}

impl Drop for InFlightGuard {
    fn drop(&mut self) {
        self.map.lock().unwrap_or_else(|e| e.into_inner()).remove(&self.id);
    }
}

/// Drop the cached raw audio of a track whose source changed, so preview and export use the new one.
#[tauri::command]
pub async fn discard_preview_cache(state: State<'_, AppState>, track_id: u64) -> Result<(), String> {
    const ERROR_SHARING_VIOLATION: i32 = 32;
    const WAIT_MS: u64 = 200;
    let cached_raw = preview_cache_path(track_id);
    // Hold the slot while deleting, so a download of the old source cannot recreate the file.
    let _slot = InFlightGuard::claim(&state.in_flight_cache, track_id).await;
    // FFmpeg may still read it for the waveform or BPM; a long recording takes some seconds
    for _ in 0..(15_000 / WAIT_MS) {
        match tokio::fs::remove_file(&cached_raw).await {
            Err(e) if e.raw_os_error() == Some(ERROR_SHARING_VIOLATION) => {
                tokio::time::sleep(Duration::from_millis(WAIT_MS)).await;
            }
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e.to_string()),
            _ => return Ok(()),
        }
    }
    Err("The old audio is still being analyzed. Try again in a moment.".into())
}

#[tauri::command]
pub async fn load_audio_preview(state: State<'_, AppState>, track: TrackInfo) -> Result<tauri::ipc::Response, String> {
    let file = preview_file(&state, &track).await?;
    let bytes = tokio::fs::read(file.path()).await.map_err(|e| e.to_string())?;
    Ok(tauri::ipc::Response::new(bytes))
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewSource {
    path: String,
    size_bytes: u64,
    modified_ms: u64,
}

/// File to stream for the preview, downloaded first when needed. `None` when it is smaller than
/// `min_bytes` or has to be converted: `load_audio_preview` then returns the audio itself.
#[tauri::command]
pub async fn prepare_audio_preview(
    state: State<'_, AppState>,
    track: TrackInfo,
    min_bytes: u64,
) -> Result<Option<PreviewSource>, String> {
    let Some(best) = track.best_stream.as_ref() else { return Ok(None) };
    let is_streamable = match best.url.strip_prefix("local::") {
        Some(path) => is_native_audio(Path::new(path)),
        None => best.protocol == StreamProtocol::Progressive,
    };
    if !is_streamable {
        return Ok(None);
    }
    let PreviewFile::Ready(path) = preview_file(&state, &track).await? else { return Ok(None) };
    let meta = tokio::fs::metadata(&path).await.map_err(|e| e.to_string())?;
    Ok((meta.len() >= min_bytes).then(|| PreviewSource {
        path: path.to_string_lossy().to_string(),
        size_bytes: meta.len(),
        modified_ms: local_media::modified_ms(&meta),
    }))
}

/// Formats the WebView plays without converting.
fn is_native_audio(path: &Path) -> bool {
    matches!(path_ext_lower(path).as_str(), "mp3" | "m4a" | "wav" | "ogg" | "opus" | "webm" | "flac")
}

enum PreviewFile {
    /// The user's own file or the cached download.
    Ready(PathBuf),
    /// Made for this call only.
    Converted(TempFile),
}

impl PreviewFile {
    fn path(&self) -> &Path {
        match self {
            Self::Ready(path) => path,
            Self::Converted(file) => file.path(),
        }
    }
}

async fn preview_file(state: &AppState, track: &TrackInfo) -> Result<PreviewFile, String> {
    let mut candidates: Vec<&StreamCandidate> = track.best_stream.iter().collect();
    for s in &track.streams {
        if !candidates.iter().any(|c| c.url == s.url) {
            candidates.push(s);
        }
    }
    let first = candidates.first().ok_or("No stream available for preview")?;

    tokio::fs::create_dir_all(temp_dir()).await.map_err(|e| e.to_string())?;
    let cached = preview_cache_path(track.id);
    *state.deck_audio.lock().unwrap_or_else(|e| e.into_inner()) = Some(InUse::new(&cached));
    if let Ok(meta) = tokio::fs::metadata(&cached).await {
        if age(meta.modified()).is_none_or(|age| age >= CACHE_AGE) {
            let _ = tokio::fs::remove_file(&cached).await;
        }
    }

    if let Some(path) = first.url.strip_prefix("local::").map(PathBuf::from) {
        if is_native_audio(&path) {
            return Ok(PreviewFile::Ready(path));
        }
        return to_m4a(&path, &StreamCodec::Original, track, "FFmpeg is required to preview video containers.").await;
    }

    let spec = first.url.strip_prefix("ytmatch::");
    if spec.is_some() || first.url.starts_with("ytdlp::") {
        fetch_once(&state.in_flight_cache, track.id, &cached, |part| async move {
            let page_url = match spec {
                Some(spec) => resolve_ytmatch_on_album(&state.sc.http, Some(&state.daemon), spec, album_of(track), &[]).await?.url,
                None => first.url.trim_start_matches("ytdlp::").to_string(),
            };
            download_page_audio(state, &page_url, &part).await
        })
        .await?;
        return Ok(PreviewFile::Ready(cached));
    }

    if cached.exists() {
        let url = CACHED_STREAM.lock().unwrap_or_else(|e| e.into_inner()).get(&track.id).cloned();
        if let Some(stream) = candidates.iter().find(|s| Some(&s.url) == url.as_ref()) {
            return playable(cached, stream, track).await;
        }
    }
    let mut last_err = String::from("No stream available for preview");
    for stream in candidates {
        let media_url = match state.sc.resolve_media_url(&stream.url).await {
            Ok(url) => url,
            Err(e) => {
                last_err = e.to_string();
                continue;
            }
        };
        // No other stream would work either
        let is_final = &AtomicBool::new(false);
        let fetched = fetch_once(&state.in_flight_cache, track.id, &cached, |part| async move {
            let cancel = Arc::new(AtomicBool::new(false));
            let done = if stream.protocol == StreamProtocol::Hls {
                download_hls(&state.sc.http, &media_url, &part, cancel, |_, _| {}).await
            } else {
                download_progressive(&state.sc.http, &media_url, &part, cancel, |_, _| {}).await
            };
            done.map_err(|e| {
                is_final.store(e.is_final(), Ordering::Relaxed);
                e.to_string()
            })
        })
        .await;
        match fetched {
            Ok(()) => {
                CACHED_STREAM.lock().unwrap_or_else(|e| e.into_inner()).insert(track.id, stream.url.clone());
                return playable(cached, stream, track).await;
            }
            Err(e) => last_err = e,
        }
        if is_final.load(Ordering::Relaxed) {
            break;
        }
    }
    Err(last_err)
}

/// The cached audio of a SoundCloud stream in a form the player takes.
async fn playable(cached: PathBuf, stream: &StreamCandidate, track: &TrackInfo) -> Result<PreviewFile, String> {
    if stream.protocol == StreamProtocol::Hls {
        return to_m4a(&cached, &stream.codec, track, "FFmpeg is required to preview HLS audio.").await;
    }
    Ok(PreviewFile::Ready(cached))
}

/// Makes `cached` with `download`, unless it is there already. Calls for the same track wait for each other.
async fn fetch_once<F: Future<Output = Result<(), String>>>(
    in_flight: &InFlightMap,
    track_id: u64,
    cached: &Path,
    download: impl FnOnce(PathBuf) -> F,
) -> Result<(), String> {
    let _slot = InFlightGuard::claim(in_flight, track_id).await;
    if cached.exists() {
        return Ok(());
    }
    let part = TempFile::new(cached.with_file_name(format!("part_v2_{track_id}_{}.part", uuid::Uuid::new_v4())));
    download(part.path().to_path_buf()).await?;
    if tokio::fs::rename(part.path(), cached).await.is_err() && !cached.exists() {
        tokio::fs::copy(part.path(), cached).await.map_err(|e| e.to_string())?;
    }
    tokio::task::spawn_blocking(|| prune_audio_cache_lru(&temp_dir()));
    Ok(())
}

/// Audio of a YouTube or other page: the fast way first, then yt-dlp.
pub(crate) async fn download_page_audio(state: &AppState, page_url: &str, dest: &Path) -> Result<(), String> {
    let cancel = Arc::new(AtomicBool::new(false));
    if state.daemon.fast_download_audio(&state.sc.http, page_url, dest, false, cancel.clone(), |_, _| {}).await.is_ok() {
        return Ok(());
    }
    let cookies = state.config.read().await.yt_cookies_browser.clone();
    let cookies = Some(cookies.as_str()).filter(|c| !c.trim().is_empty());
    download_with_ytdlp(&state.sc.http, page_url, dest, true, cookies, cancel, |_, _| {}).await
}

async fn to_m4a(src: &Path, codec: &StreamCodec, track: &TrackInfo, no_ffmpeg: &str) -> Result<PreviewFile, String> {
    let ffmpeg = detect_ffmpeg().await.path.ok_or(no_ffmpeg)?;
    let out = TempFile::in_temp_dir("preview", "m4a").map_err(|e| e.to_string())?;
    let seconds = track.duration_ms as f64 / 1000.0;
    process_audio(
        &ffmpeg, src, out.path(), codec, &AudioFormat::M4a, &AudioQuality::Best, None, None, seconds, None, None, false, 5, 2,
    )
    .await
    .map_err(|e| e.to_string())?;
    Ok(PreviewFile::Converted(out))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn test_in_flight_guard_releases_waiters_on_panic() {
        let map = InFlightMap::default();
        let guard = InFlightGuard::claim(&map, 1).await;
        let waiter = {
            let map = map.clone();
            tokio::spawn(async move { drop(InFlightGuard::claim(&map, 1).await) })
        };
        tokio::task::yield_now().await;
        assert!(!waiter.is_finished());
        let crashed = tokio::spawn(async move {
            let _guard = guard;
            panic!("simulated download panic");
        });
        assert!(crashed.await.is_err());
        let released = tokio::time::timeout(Duration::from_secs(5), waiter).await;
        released.expect("waiter must not hang").unwrap();
        assert!(map.lock().unwrap().is_empty(), "slot is free again");
    }

    #[tokio::test]
    async fn test_audio_is_downloaded_once_and_again_after_an_error() {
        let dir = tempfile::tempdir().unwrap();
        let (map, cached) = (InFlightMap::default(), dir.path().join("cache.raw"));
        let runs = std::sync::atomic::AtomicUsize::new(0);
        let runs = &runs;
        let fetch = |works: bool| {
            fetch_once(&map, 1, &cached, move |part| {
                runs.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                async move {
                    tokio::fs::write(&part, b"audio").await.unwrap();
                    tokio::time::sleep(Duration::from_millis(20)).await;
                    if works { Ok(()) } else { Err("offline".to_string()) }
                }
            })
        };
        assert!(fetch(false).await.is_err());
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 0, "nothing is left behind");
        let (a, b) = tokio::join!(fetch(true), fetch(true));
        assert!(a.is_ok() && b.is_ok());
        assert_eq!(runs.load(std::sync::atomic::Ordering::Relaxed), 2);
        assert_eq!(std::fs::read(&cached).unwrap(), b"audio");
    }
}
