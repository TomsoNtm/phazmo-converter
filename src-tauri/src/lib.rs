pub mod beam;
pub mod downloader;
pub mod models;
pub mod soundcloud;
pub mod storage;
pub mod universal;

use crate::downloader::engine::run_download_batch;
use crate::downloader::ffmpeg::{detect_ffmpeg, download_ffmpeg, process_audio};
use crate::downloader::hls::{download_hls, download_progressive};
use crate::downloader::quality::{analyze_audio_file, AudioQualityReport};
use crate::downloader::waveform::compute_waveform_peaks_ffmpeg;
use crate::models::{
    AppConfig, AudioFormat, AudioQuality, DownloadBatchRequest, FfmpegStatus, LibraryTrack,
    ResolveResult, StreamCodec, StreamProtocol, TrackInfo,
};
use crate::soundcloud::api::SoundCloudClient;
use crate::storage::config::{load_config, save_config};
use crate::storage::dedup::DuplicateArchive;
use crate::universal::daemon::WarmYtDlpDaemon;
use crate::universal::ytdlp::{
    download_with_ytdlp, is_soundcloud_url, resolve_universal, resolve_ytmatch_url,
};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::sync::RwLock;

const MAX_AUDIO_CACHE_BYTES: u64 = 150 * 1024 * 1024; // 150 MB hard LRU cap (~50-60 Opus tracks)
const MAX_LIBRARY_CACHE_ENTRIES: usize = 600;
const LIBRARY_AUDIO_EXTS: &[&str] = &["m4a", "mp3", "flac", "opus", "ogg", "wav", "aac"];
const PLAYABLE_AUDIO_EXTS: &[&str] = &["m4a", "mp3", "flac", "opus", "ogg", "wav", "aac", "webm", "mp4", "mkv"];
const IMAGE_EXTS: &[&str] = &["jpg", "jpeg", "png", "webp", "gif", "bmp"];

fn path_ext_lower(p: &std::path::Path) -> String {
    p.extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_lowercase())
        .unwrap_or_default()
}

fn is_path_within_dir(file: &std::path::Path, dir: &std::path::Path) -> bool {
    #[cfg(target_os = "windows")]
    {
        let f = file.to_string_lossy().to_lowercase();
        let mut d = dir.to_string_lossy().to_lowercase();
        if !d.ends_with('\\') {
            d.push('\\');
        }
        f.starts_with(&d)
    }
    #[cfg(not(target_os = "windows"))]
    {
        file.starts_with(dir)
    }
}

fn read_existing_musical_tags(path: &std::path::Path) -> (Option<u32>, Option<String>) {
    use lofty::prelude::*;
    use lofty::probe::Probe;
    let mut bpm = None;
    let mut initial_key = None;
    if let Ok(tf) = Probe::open(path).and_then(|pr| pr.read()) {
        if let Some(tag) = tf.primary_tag().or_else(|| tf.first_tag()) {
            if let Some(b_str) = tag.get_string(&lofty::tag::ItemKey::Bpm) {
                if let Ok(v) = b_str.trim().parse::<f32>() {
                    if (40.0..=260.0).contains(&v) {
                        bpm = Some(v.round() as u32);
                    }
                }
            }
            if let Some(k_str) = tag.get_string(&lofty::tag::ItemKey::InitialKey) {
                let kt = k_str.trim();
                if !kt.is_empty() {
                    initial_key = Some(kt.to_string());
                }
            }
        }
    }
    (bpm, initial_key)
}

pub struct AppState {
    pub sc: Arc<SoundCloudClient>,
    pub daemon: Arc<WarmYtDlpDaemon>,
    pub config: Arc<RwLock<AppConfig>>,
    pub archive: Arc<RwLock<DuplicateArchive>>,
    pub active_cancel_flags: Arc<tokio::sync::Mutex<Vec<Arc<AtomicBool>>>>,
    pub tray_notified: Arc<AtomicBool>,
    pub library_cache: Arc<RwLock<HashMap<String, (u64, u64, Arc<LibraryTrack>)>>>,
    pub beam: Arc<beam::BeamServerState>,
    pub in_flight_cache: InFlightMap,
}

#[cfg(target_os = "windows")]
fn show_tray_background_notification() {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x08000000;
    const TRAY_ICON_PNG: &[u8] = include_bytes!("../icons/128x128.png");

    std::thread::spawn(|| {
        // Persist bundled Phazmo icon once so Windows Toast header shows Phazmo's own mascot & name
        let icon_path = dirs::data_local_dir()
            .unwrap_or_else(std::env::temp_dir)
            .join("Phazmo")
            .join("phazmo-toast-icon.png");
        if let Some(parent) = icon_path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        if !icon_path.exists() {
            let _ = std::fs::write(&icon_path, TRAY_ICON_PNG);
        }
        let icon_escaped = icon_path.to_string_lossy().replace('\'', "''");

        let script = format!(
            r#"
try {{
  $appId = 'com.phazmo.desktop'
  $regPath = "HKCU:\Software\Classes\AppUserModelId\$appId"
  if (-not (Test-Path $regPath)) {{ New-Item -Path $regPath -Force | Out-Null }}
  Set-ItemProperty -Path $regPath -Name 'DisplayName' -Value 'Phazmo' -Force
  Set-ItemProperty -Path $regPath -Name 'IconUri' -Value '{icon}' -Force
  Set-ItemProperty -Path $regPath -Name 'IconBackgroundColor' -Value '0' -Force

  [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
  [Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null
  $xml = New-Object Windows.Data.Xml.Dom.XmlDocument
  $xml.LoadXml('<toast><visual><binding template="ToastGeneric"><text>Running in the background</text><text>Minimized to the system tray. Right-click the tray icon to quit.</text></binding></visual></toast>')
  $toast = [Windows.UI.Notifications.ToastNotification]::new($xml)
  [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($appId).Show($toast)
}} catch {{}}
"#,
            icon = icon_escaped
        );
        let _ = std::process::Command::new("powershell")
            .args(["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", &script])
            .creation_flags(CREATE_NO_WINDOW)
            .status();
    });
}

/// Keep %TEMP%/sounddrop_tmp strictly under 150 MB via LRU eviction (oldest files deleted first),
/// and sweep orphaned `<uuid>.raw` / `preview_*.m4a` temp files older than 30 min left by killed batches.
pub fn prune_audio_cache_lru(temp_dir: &std::path::Path) {
    let Ok(rd) = std::fs::read_dir(temp_dir) else { return; };
    let mut entries: Vec<(PathBuf, u64, std::time::SystemTime)> = Vec::new();
    let mut total: u64 = 0;
    for e in rd.flatten() {
        let p = e.path();
        let Some(name) = p.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        let Ok(meta) = e.metadata() else { continue; };
        if !meta.is_file() {
            continue;
        }
        let mtime = meta.modified().unwrap_or(std::time::UNIX_EPOCH);
        if !name.starts_with("cache_v2_") {
            // Sweep orphaned download/preview temp files older than 30 minutes
            if mtime.elapsed().map(|age| age.as_secs() > 1800).unwrap_or(true) {
                let _ = std::fs::remove_file(&p);
            }
            continue;
        }
        let sz = meta.len();
        total += sz;
        entries.push((p, sz, mtime));
    }
    if total <= MAX_AUDIO_CACHE_BYTES {
        return;
    }
    // Sort oldest first and evict until under 80% of cap
    entries.sort_by_key(|(_, _, m)| *m);
    let target = (MAX_AUDIO_CACHE_BYTES * 80) / 100;
    for (p, sz, _) in entries {
        if total <= target {
            break;
        }
        if std::fs::remove_file(&p).is_ok() {
            total = total.saturating_sub(sz);
        }
    }
}

#[tauri::command]
fn detect_installed_browsers() -> Vec<crate::universal::ytdlp::BrowserCookieSource> {
    crate::universal::ytdlp::detect_installed_browsers()
}

#[tauri::command]
async fn get_config(state: State<'_, AppState>) -> Result<AppConfig, String> {
    Ok(state.config.read().await.clone())
}

#[tauri::command]
async fn update_config(state: State<'_, AppState>, config: AppConfig) -> Result<AppConfig, String> {
    let mut guard = state.config.write().await;
    let cfg_to_save = config.clone();
    tokio::task::spawn_blocking(move || save_config(&cfg_to_save))
        .await
        .map_err(|e| e.to_string())??;
    state.sc.set_oauth_token(config.oauth_token.clone()).await;
    *guard = config.clone();
    Ok(config)
}

#[tauri::command]
async fn check_ffmpeg() -> Result<FfmpegStatus, String> {
    Ok(detect_ffmpeg().await)
}

#[tauri::command]
async fn install_ffmpeg(app: AppHandle, state: State<'_, AppState>) -> Result<FfmpegStatus, String> {
    let app_clone = app.clone();
    download_ffmpeg(&state.sc.http, move |ev| {
        let _ = app_clone.emit("ffmpeg-download", ev);
    })
    .await
    .map_err(|e| e.to_string())?;
    Ok(detect_ffmpeg().await)
}

#[tauri::command]
async fn resolve_url(
    state: State<'_, AppState>,
    url: String,
    output_dir: Option<String>,
    smart_artist_split: Option<bool>,
    create_playlist_subfolder: Option<bool>,
) -> Result<ResolveResult, String> {
    let cfg = state.config.read().await.clone();
    let split = smart_artist_split.unwrap_or(cfg.smart_artist_split);
    let out_dir = output_dir.unwrap_or(cfg.output_dir.clone());
    let use_sub = create_playlist_subfolder.unwrap_or(cfg.create_playlist_subfolder);

    let mut result = if is_soundcloud_url(&url) {
        let res = state
            .sc
            .resolve(&url, split)
            .await
            .map_err(|e| e.to_string())?;

        // Persist freshly discovered client_id if changed
        if let Ok(cid) = state.sc.get_client_id().await {
            let mut cfg_w = state.config.write().await;
            if cfg_w.cached_client_id.as_deref() != Some(&cid) {
                cfg_w.cached_client_id = Some(cid);
                let cfg_snap = cfg_w.clone();
                let _ = tokio::task::spawn_blocking(move || save_config(&cfg_snap)).await;
            }
        }
        res
    } else {
        resolve_universal(&state.sc.http, &url, split).await?
    };

    // Run 3-layer duplicate detection
    let pl_sub = if result.kind != "track" && use_sub {
        Some(result.title.as_str())
    } else {
        None
    };
    let archive_r = state.archive.read().await;
    let dup_count = archive_r.annotate_tracks(&mut result.tracks, &PathBuf::from(&out_dir), pl_sub);
    result.duplicate_count = dup_count;

    Ok(result)
}

#[tauri::command]
async fn start_download(
    app: AppHandle,
    state: State<'_, AppState>,
    request: DownloadBatchRequest,
) -> Result<(), String> {
    // Each batch gets its own isolated cancel token so an old cancelling batch can NEVER
    // poison or slow down a newly started batch!
    let batch_cancel = Arc::new(AtomicBool::new(false));
    {
        let mut flags = state.active_cancel_flags.lock().await;
        flags.push(batch_cancel.clone());
    }
    let flags_cleanup = state.active_cancel_flags.clone();
    let sc = state.sc.clone();
    let daemon = state.daemon.clone();
    let archive = state.archive.clone();
    let cancel_for_batch = batch_cancel.clone();
    let app_clone = app.clone();

    tokio::spawn(async move {
        let app_emit = app_clone.clone();
        // Throttle IPC download-progress events: min 120 ms or >= 2% delta; stage changes pass immediately
        let last_emitted = Arc::new(std::sync::Mutex::new(
            HashMap::<String, (String, f32, std::time::Instant)>::new(),
        ));
        let res = run_download_batch(sc, daemon, archive, cancel_for_batch.clone(), request, move |ev| {
            let is_terminal = matches!(ev.stage.as_str(), "done" | "error" | "cancelled");
            let should_emit = {
                let mut map = last_emitted.lock().unwrap_or_else(|e| e.into_inner());
                let now = std::time::Instant::now();
                if is_terminal {
                    map.remove(&ev.job_id);
                    true
                } else if let Some((prev_stage, prev_pct, prev_time)) = map.get(&ev.job_id) {
                    let stage_changed = *prev_stage != ev.stage;
                    let pct_delta = (ev.progress - *prev_pct).abs() >= 2.0;
                    let time_elapsed = now.duration_since(*prev_time).as_millis() >= 120;
                    if stage_changed || pct_delta || time_elapsed {
                        map.insert(ev.job_id.clone(), (ev.stage.clone(), ev.progress, now));
                        true
                    } else {
                        false
                    }
                } else {
                    map.insert(ev.job_id.clone(), (ev.stage.clone(), ev.progress, now));
                    true
                }
            };
            if should_emit {
                let _ = app_emit.emit("download-progress", ev);
            }
        })
        .await;
        {
            let mut flags = flags_cleanup.lock().await;
            flags.retain(|f| !Arc::ptr_eq(f, &cancel_for_batch));
        }
        let _ = app_clone.emit("download-batch-finished", res.err());
    });

    Ok(())
}

#[tauri::command]
async fn cancel_downloads(state: State<'_, AppState>) -> Result<(), String> {
    let mut flags = state.active_cancel_flags.lock().await;
    for f in flags.drain(..) {
        f.store(true, Ordering::Relaxed);
    }
    Ok(())
}

#[tauri::command]
async fn clear_duplicate_archive(state: State<'_, AppState>) -> Result<(), String> {
    let mut guard = state.archive.write().await;
    guard.clear()
}

#[tauri::command]
async fn compute_waveform_peaks(
    path: Option<String>,
    track_id: Option<u64>,
) -> Result<Vec<u8>, String> {
    let target = if let Some(p) = path.filter(|s| !s.trim().is_empty()) {
        PathBuf::from(p)
    } else if let Some(tid) = track_id {
        std::env::temp_dir()
            .join("sounddrop_tmp")
            .join(format!("cache_v2_{}.raw", tid))
    } else {
        return Err("Missing path or track_id".into());
    };
    if !target.exists() {
        return Err("Audio file not found for waveform".into());
    }
    let ff = detect_ffmpeg()
        .await
        .path
        .ok_or_else(|| "FFmpeg not installed".to_string())?;
    compute_waveform_peaks_ffmpeg(&ff, &target, 200).await
}

#[tauri::command]
async fn fetch_waveform(state: State<'_, AppState>, url: String) -> Result<Vec<u8>, String> {
    let parsed = reqwest::Url::parse(url.trim()).map_err(|_| "Invalid waveform URL".to_string())?;
    let host = parsed.host_str().unwrap_or("").to_lowercase();
    if parsed.scheme() != "https" || !(host == "sndcdn.com" || host.ends_with(".sndcdn.com")) {
        return Err("Waveform URL must use HTTPS on a trusted SoundCloud domain (*.sndcdn.com).".into());
    }
    let resp = state
        .sc
        .http
        .get(parsed)
        .send()
        .await
        .map_err(|e| e.to_string())?
        .error_for_status()
        .map_err(|e| e.to_string())?;
    let json: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
    let samples = json["samples"]
        .as_array()
        .ok_or_else(|| "Brak próbek waveform".to_string())?;
    if samples.is_empty() {
        return Ok(vec![]);
    }

    let max_val = samples
        .iter()
        .filter_map(|v| v.as_f64())
        .fold(1.0_f64, f64::max);

    // Downsample to 140 crisp bars (0..=100)
    let target_bars = 140usize;
    let mut bars = Vec::with_capacity(target_bars);
    let len = samples.len();
    for i in 0..target_bars {
        let start = (i * len) / target_bars;
        let end = (((i + 1) * len) / target_bars).max(start + 1).min(len);
        let mut peak = 0.0_f64;
        for s in &samples[start..end] {
            if let Some(v) = s.as_f64() {
                if v > peak {
                    peak = v;
                }
            }
        }
        let norm = ((peak / max_val) * 100.0).round().clamp(0.0, 100.0) as u8;
        bars.push(norm);
    }
    Ok(bars)
}

type InFlightMap = Arc<std::sync::Mutex<HashMap<u64, tokio::sync::watch::Receiver<()>>>>;

/// Marks a preview download as running. Dropping it (success, error or panic) removes the entry
/// and wakes every waiter, so a failed download can never leave later previews hanging.
struct InFlightGuard {
    map: InFlightMap,
    id: u64,
    _done: tokio::sync::watch::Sender<()>,
}

impl InFlightGuard {
    /// Returns a guard if nobody is downloading `id`; otherwise waits for that download and returns None.
    async fn claim_or_wait(map: &InFlightMap, id: u64) -> Option<Self> {
        let mut running = {
            let mut m = map.lock().unwrap_or_else(|e| e.into_inner());
            match m.get(&id) {
                Some(rx) => rx.clone(),
                None => {
                    let (tx, rx) = tokio::sync::watch::channel(());
                    m.insert(id, rx);
                    return Some(Self { map: map.clone(), id, _done: tx });
                }
            }
        };
        // Resolves with Err once the sender is dropped, even if that happened before this call.
        let _ = running.changed().await;
        None
    }
}

impl Drop for InFlightGuard {
    fn drop(&mut self) {
        self.map
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(&self.id);
    }
}

/// Drop the cached raw audio of a track whose source changed, so preview and export use the new one.
#[tauri::command]
async fn discard_preview_cache(state: State<'_, AppState>, track_id: u64) -> Result<(), String> {
    let cached_raw = std::env::temp_dir()
        .join("sounddrop_tmp")
        .join(format!("cache_v2_{}.raw", track_id));
    // Hold the slot while deleting, so a download of the old source cannot recreate the file.
    let _slot = loop {
        if let Some(guard) = InFlightGuard::claim_or_wait(&state.in_flight_cache, track_id).await {
            break guard;
        }
    };
    match tokio::fs::remove_file(&cached_raw).await {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
        _ => Ok(()),
    }
}

#[tauri::command]
async fn load_audio_preview(
    state: State<'_, AppState>,
    track: TrackInfo,
) -> Result<tauri::ipc::Response, String> {
    let mut candidates = Vec::new();
    if let Some(ref best) = track.best_stream {
        candidates.push(best);
    }
    for s in &track.streams {
        if !candidates.iter().any(|c| c.url == s.url) {
            candidates.push(s);
        }
    }

    let temp_dir = std::env::temp_dir().join("sounddrop_tmp");
    tokio::fs::create_dir_all(&temp_dir)
        .await
        .map_err(|e| e.to_string())?;
    // Cache raw downloaded audio per track_id (v2, 2h TTL) so Download after Preview is instant!
    let cached_raw = temp_dir.join(format!("cache_v2_{}.raw", track.id));
    if let Ok(meta) = tokio::fs::metadata(&cached_raw).await {
        let stale = meta
            .modified()
            .ok()
            .and_then(|t| t.elapsed().ok())
            .map(|age| age.as_secs() >= 7200)
            .unwrap_or(true);
        if stale {
            let _ = tokio::fs::remove_file(&cached_raw).await;
        }
    }
    let cancel = Arc::new(AtomicBool::new(false));

    if let Some(first) = candidates.first() {
        if let Some(local_path) = first.url.strip_prefix("local::") {
            let p = PathBuf::from(local_path);
            let ext = path_ext_lower(&p);
            // Browser-native audio formats can be streamed directly without transcoding
            if matches!(ext.as_str(), "mp3" | "m4a" | "wav" | "ogg" | "opus" | "webm" | "flac") {
                let bytes = tokio::fs::read(&p).await.map_err(|e| e.to_string())?;
                return Ok(tauri::ipc::Response::new(bytes));
            }
            // Video containers (.mp4/.mkv): extract audio track into temporary M4A preview
            let ffmpeg_path = detect_ffmpeg()
                .await
                .path
                .ok_or_else(|| "FFmpeg is required to preview video containers.".to_string())?;
            let m4a_path = temp_dir.join(format!(
                "local_preview_{}_{}.m4a",
                track.id,
                uuid::Uuid::new_v4()
            ));
            let ff_res = process_audio(
                &ffmpeg_path,
                &p,
                &m4a_path,
                &StreamCodec::Original,
                &AudioFormat::M4a,
                &AudioQuality::Best,
                None,
                None,
                track.duration_ms as f64 / 1000.0,
                None,
                None,
                false,
                5,
                2,
            )
            .await;
            if let Err(e) = ff_res {
                let _ = tokio::fs::remove_file(&m4a_path).await;
                return Err(e.to_string());
            }
            let bytes = tokio::fs::read(&m4a_path).await.map_err(|e| e.to_string())?;
            let _ = tokio::fs::remove_file(&m4a_path).await;
            return Ok(tauri::ipc::Response::new(bytes));
        } else if first.url.starts_with("ytdlp::") || first.url.starts_with("ytmatch::") {
            // Coalesce concurrent preview downloads for the same track_id
            loop {
                if tokio::fs::metadata(&cached_raw).await.is_ok() {
                    break;
                }
                let Some(_in_flight) = InFlightGuard::claim_or_wait(&state.in_flight_cache, track.id).await else {
                    continue;
                };
                let dl_res: Result<(), String> = async {
                    let page_url = if let Some(spec) = first.url.strip_prefix("ytmatch::") {
                        resolve_ytmatch_url(&state.sc.http, spec).await?
                    } else {
                        first.url.strip_prefix("ytdlp::").unwrap_or(&track.permalink_url).to_string()
                    };
                    let part_path = temp_dir.join(format!(
                        "part_v2_{}_{}.part",
                        track.id,
                        uuid::Uuid::new_v4()
                    ));
                    if state
                        .daemon
                        .fast_download_audio(&state.sc.http, &page_url, &part_path, cancel.clone(), |_, _| {})
                        .await
                        .is_err()
                    {
                        let yt_cookies = state.config.read().await.yt_cookies_browser.clone();
                        let cookies_opt = if yt_cookies.trim().is_empty() {
                            None
                        } else {
                            Some(yt_cookies.as_str())
                        };
                        if let Err(e) = download_with_ytdlp(&state.sc.http, &page_url, &part_path, true, cookies_opt, cancel.clone(), |_, _| {}).await {
                            let _ = tokio::fs::remove_file(&part_path).await;
                            return Err(e);
                        }
                    }
                    if tokio::fs::rename(&part_path, &cached_raw).await.is_err() {
                        if tokio::fs::metadata(&cached_raw).await.is_ok() {
                            let _ = tokio::fs::remove_file(&part_path).await;
                        } else {
                            let _ = tokio::fs::copy(&part_path, &cached_raw).await;
                            let _ = tokio::fs::remove_file(&part_path).await;
                        }
                    }
                    Ok(())
                }.await;
                dl_res?;
                break;
            }
            // WebView2 Chromium natively plays M4A (AAC) and WebM (Opus) with ZERO FFmpeg transcoding!
            let bytes = tokio::fs::read(&cached_raw).await.map_err(|e| e.to_string())?;
            let td_prune = temp_dir.clone();
            tokio::task::spawn_blocking(move || prune_audio_cache_lru(&td_prune));
            return Ok(tauri::ipc::Response::new(bytes));
        } else {
            let mut resolved_stream = None;
            let mut last_err = String::from("Brak dostępnego strumienia do odsłuchu");
            for cand in candidates {
                match state.sc.resolve_media_url(&cand.url).await {
                    Ok(url) => {
                        resolved_stream = Some((cand, url));
                        break;
                    }
                    Err(e) => last_err = e.to_string(),
                }
            }
            let (stream, media_url) = resolved_stream.ok_or(last_err)?;

            if tokio::fs::metadata(&cached_raw).await.is_err() {
                let part_path = temp_dir.join(format!(
                    "part_v2_{}_{}.part",
                    track.id,
                    uuid::Uuid::new_v4()
                ));
                let dl_res = match stream.protocol {
                    StreamProtocol::Progressive => {
                        download_progressive(&state.sc.http, &media_url, &part_path, cancel, |_, _| {}).await
                    }
                    StreamProtocol::Hls => {
                        download_hls(&state.sc.http, &media_url, &part_path, cancel, |_, _| {}).await
                    }
                };
                if let Err(e) = dl_res {
                    let _ = tokio::fs::remove_file(&part_path).await;
                    return Err(e.to_string());
                }
                if tokio::fs::rename(&part_path, &cached_raw).await.is_err() {
                    let _ = tokio::fs::remove_file(&part_path).await;
                }
            }

            // SoundCloud Progressive streams (MP3/Opus/M4A) play natively in WebView2 with zero FFmpeg latency!
            if matches!(stream.protocol, StreamProtocol::Progressive) {
                let bytes = tokio::fs::read(&cached_raw).await.map_err(|e| e.to_string())?;
                let td_prune = temp_dir.clone();
                tokio::task::spawn_blocking(move || prune_audio_cache_lru(&td_prune));
                return Ok(tauri::ipc::Response::new(bytes));
            }

            let ffmpeg_path = detect_ffmpeg()
                .await
                .path
                .ok_or_else(|| "FFmpeg is required to preview HLS audio.".to_string())?;
            let m4a_path = temp_dir.join(format!(
                "preview_{}_{}.m4a",
                track.id,
                uuid::Uuid::new_v4()
            ));
            let ff_res = process_audio(
                &ffmpeg_path,
                &cached_raw,
                &m4a_path,
                &stream.codec,
                &AudioFormat::M4a,
                &AudioQuality::Best,
                None,
                None,
                track.duration_ms as f64 / 1000.0,
                None,
                None,
                false,
                5,
                2,
            )
            .await;
            if let Err(e) = ff_res {
                let _ = tokio::fs::remove_file(&m4a_path).await;
                return Err(e.to_string());
            }
            let bytes = tokio::fs::read(&m4a_path).await.map_err(|e| e.to_string())?;
            let _ = tokio::fs::remove_file(&m4a_path).await;
            return Ok(tauri::ipc::Response::new(bytes));
        }
    }

    Err("Brak dostępnego strumienia do odsłuchu".into())
}

#[tauri::command]
async fn read_clipboard() -> Result<String, String> {
    #[cfg(target_os = "windows")]
    {
        let out = tokio::process::Command::new("powershell")
            .creation_flags(0x08000000)
            .args(["-NoProfile", "-Command", "Get-Clipboard -Raw"])
            .output()
            .await
            .map_err(|e| e.to_string())?;
        return Ok(String::from_utf8_lossy(&out.stdout).trim().to_string());
    }
    #[cfg(not(target_os = "windows"))]
    {
        Ok(String::new())
    }
}

fn encode_base64(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((n >> 18) & 63) as usize] as char);
        out.push(TABLE[((n >> 12) & 63) as usize] as char);
        out.push(if chunk.len() > 1 { TABLE[((n >> 6) & 63) as usize] as char } else { '=' });
        out.push(if chunk.len() > 2 { TABLE[(n & 63) as usize] as char } else { '=' });
    }
    out
}

#[derive(serde::Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct LibraryFolder {
    path: String,
    name: String,
    track_count: usize,
    modified_ms: u64,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct LibraryBrowseResult {
    current_dir: String,
    parent_dir: Option<String>,
    folders: Vec<LibraryFolder>,
    tracks: Vec<LibraryTrack>,
    total_count: usize,
}

#[tauri::command]
async fn list_library(state: State<'_, AppState>, dir: String) -> Result<LibraryBrowseResult, String> {
    use lofty::prelude::*;
    use lofty::probe::Probe;

    let root = PathBuf::from(&dir);
    let parent_dir = root
        .parent()
        .map(|p| p.to_string_lossy().to_string())
        .filter(|s| !s.is_empty());

    if tokio::fs::metadata(&root).await.is_err() {
        return Ok(LibraryBrowseResult {
            current_dir: dir,
            parent_dir,
            folders: vec![],
            tracks: vec![],
            total_count: 0,
        });
    }

    // Snapshot lightweight Arc<LibraryTrack> cache references (no deep base64 cloning!)
    let prev_cache = state.library_cache.read().await.clone();
    let (folders, items, total_count, new_entries) = tokio::task::spawn_blocking(move || {
        let exts = ["m4a", "mp3", "flac", "opus", "wav", "ogg"];
        let mut files = Vec::new();
        let mut folders = Vec::new();
        let Ok(rd) = std::fs::read_dir(&root) else {
            return Ok((vec![], vec![], 0usize, HashMap::new()));
        };
        for entry in rd.flatten() {
            let p = entry.path();
            if p.is_file() {
                files.push(p);
            } else if p.is_dir() {
                let name = entry.file_name().to_string_lossy().to_string();
                if name.starts_with('.') {
                    continue;
                }
                let mut track_count = 0usize;
                if let Ok(sub) = std::fs::read_dir(&p) {
                    for se in sub.flatten() {
                        let sp = se.path();
                        if sp.is_file() {
                            let ext = path_ext_lower(&sp);
                            if exts.contains(&ext.as_str()) {
                                track_count += 1;
                            }
                        }
                    }
                }
                let modified_ms = entry
                    .metadata()
                    .ok()
                    .and_then(|m| m.modified().ok())
                    .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                    .map(|d| d.as_millis() as u64)
                    .unwrap_or(0);
                folders.push(LibraryFolder {
                    path: p.to_string_lossy().to_string(),
                    name,
                    track_count,
                    modified_ms,
                });
            }
        }

        folders.sort_by(|a, b| b.modified_ms.cmp(&a.modified_ms));

        let mut new_entries: HashMap<String, (u64, u64, Arc<LibraryTrack>)> = HashMap::new();
        let mut items: Vec<Arc<LibraryTrack>> = Vec::new();
        for p in files {
            let ext = path_ext_lower(&p);
            if !exts.contains(&ext.as_str()) {
                continue;
            }
            let meta = std::fs::metadata(&p).ok();
            let size_bytes = meta.as_ref().map(|m| m.len()).unwrap_or(0);
            let modified_ms = meta
                .and_then(|m| m.modified().ok())
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as u64)
                .unwrap_or(0);
            let path_str = p.to_string_lossy().to_string();

            // Instant cache hit if file mtime + size unchanged (Arc clone = zero base64 copy!)
            if let Some((c_mod, c_sz, c_track)) = prev_cache.get(&path_str) {
                if *c_mod == modified_ms && *c_sz == size_bytes {
                    items.push(Arc::clone(c_track));
                    continue;
                }
            }

            let filename = p
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("")
                .to_string();
            let stem = p
                .file_stem()
                .and_then(|n| n.to_str())
                .unwrap_or(&filename)
                .to_string();

            let mut title = stem.clone();
            let mut artist = String::new();
            let mut duration_sec = 0u64;
            let mut artwork_data_url = None;
            let mut bpm: Option<u32> = None;
            let mut initial_key: Option<String> = None;

            if let Ok(tagged) = Probe::open(&p).and_then(|pr| pr.read()) {
                duration_sec = tagged.properties().duration().as_secs();
                if let Some(tag) = tagged.primary_tag().or_else(|| tagged.first_tag()) {
                    if let Some(t) = tag.title() {
                        if !t.trim().is_empty() {
                            title = t.to_string();
                        }
                    }
                    if let Some(a) = tag.artist() {
                        artist = a.to_string();
                    }
                    if let Some(b_str) = tag.get_string(&lofty::tag::ItemKey::Bpm) {
                        if let Ok(v) = b_str.trim().parse::<f32>() {
                            if v >= 40.0 && v <= 260.0 {
                                bpm = Some(v.round() as u32);
                            }
                        }
                    }
                    if let Some(k_str) = tag.get_string(&lofty::tag::ItemKey::InitialKey) {
                        let kt = k_str.trim();
                        if !kt.is_empty() {
                            initial_key = Some(kt.to_string());
                        }
                    }
                    if let Some(pic) = tag.pictures().first() {
                        let data = pic.data();
                        if !data.is_empty() && data.len() <= 2_000_000 {
                            let mime = pic
                                .mime_type()
                                .map(|m| m.as_str())
                                .unwrap_or("image/jpeg");
                            artwork_data_url = Some(format!("data:{};base64,{}", mime, encode_base64(data)));
                        }
                    }
                }
            }

            let track = Arc::new(LibraryTrack {
                path: path_str.clone(),
                filename,
                title,
                artist,
                duration_sec,
                ext,
                size_bytes,
                modified_ms,
                artwork_data_url,
                bpm,
                initial_key,
            });
            new_entries.insert(path_str, (modified_ms, size_bytes, Arc::clone(&track)));
            items.push(track);
        }

        items.sort_by(|a, b| b.modified_ms.cmp(&a.modified_ms));
        let total_count = items.len();
        items.truncate(200);
        let owned_items: Vec<LibraryTrack> = items.into_iter().map(|t| (*t).clone()).collect();
        Ok::<_, String>((folders, owned_items, total_count, new_entries))
    })
    .await
    .map_err(|e| e.to_string())??;

    if !new_entries.is_empty() {
        let mut cache = state.library_cache.write().await;
        cache.extend(new_entries);
        // Enforce LRU cap so library_cache never grows unbounded across large collections
        if cache.len() > MAX_LIBRARY_CACHE_ENTRIES {
            let mut by_age: Vec<(String, u64)> = cache
                .iter()
                .map(|(k, (mtime, _, _))| (k.clone(), *mtime))
                .collect();
            by_age.sort_by_key(|(_, m)| *m);
            let to_remove = cache.len().saturating_sub(MAX_LIBRARY_CACHE_ENTRIES - 100);
            for (k, _) in by_age.into_iter().take(to_remove) {
                cache.remove(&k);
            }
        }
    }
    Ok(LibraryBrowseResult {
        current_dir: dir,
        parent_dir,
        folders,
        tracks: items,
        total_count,
    })
}

#[tauri::command]
async fn read_local_audio(path: String) -> Result<tauri::ipc::Response, String> {
    let p = PathBuf::from(path.trim());
    let meta = tokio::fs::metadata(&p)
        .await
        .map_err(|e| format!("Nie można otworzyć pliku: {}", e))?;
    if !meta.is_file() {
        return Err("Wybrana ścieżka nie jest plikiem.".into());
    }
    let ext = path_ext_lower(&p);
    if !PLAYABLE_AUDIO_EXTS.contains(&ext.as_str()) {
        return Err(format!("Nieobsługiwany format audio (.{})", ext));
    }
    let bytes = tokio::fs::read(&p)
        .await
        .map_err(|e| format!("Nie można otworzyć pliku: {}", e))?;
    Ok(tauri::ipc::Response::new(bytes))
}

pub fn format_explorer_select_arg(path: &str) -> String {
    let win_path = path.trim().replace('/', "\\");
    format!("/select,\"{}\"", win_path)
}

#[tauri::command]
async fn reveal_in_explorer(path: String) -> Result<(), String> {
    if path.contains('"') || path.chars().any(|c| c.is_control()) {
        return Err("Invalid characters in file path.".into());
    }
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        std::process::Command::new("explorer")
            .raw_arg(format_explorer_select_arg(&path))
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[cfg(test)]
mod lib_tests {
    use super::*;

    #[tokio::test]
    async fn test_in_flight_guard_releases_waiters_on_panic() {
        let map = InFlightMap::default();
        let guard = InFlightGuard::claim_or_wait(&map, 1).await.expect("first caller claims");
        let waiter = {
            let map = map.clone();
            tokio::spawn(async move { InFlightGuard::claim_or_wait(&map, 1).await.is_none() })
        };
        tokio::task::yield_now().await;
        let crashed = tokio::spawn(async move {
            let _guard = guard;
            panic!("simulated download panic");
        });
        assert!(crashed.await.is_err());
        let released = tokio::time::timeout(std::time::Duration::from_secs(5), waiter).await;
        assert!(released.expect("waiter must not hang").unwrap());
        assert!(InFlightGuard::claim_or_wait(&map, 1).await.is_some(), "slot is free again");
    }

    #[test]
    fn test_explorer_select_keeps_flag_outside_quotes_for_spaces() {
        let arg = format_explorer_select_arg("C:/Users/tom/Music/Nie Jestes Nim.m4a");
        assert_eq!(arg, r#"/select,"C:\Users\tom\Music\Nie Jestes Nim.m4a""#);
    }

    #[test]
    fn test_mp3tag_filename_to_tags_and_reverse() {
        let m1 = parse_filename_by_template("OKI - SIRI", "{artist} - {title}");
        assert_eq!(m1.get("artist").map(String::as_str), Some("OKI"));
        assert_eq!(m1.get("title").map(String::as_str), Some("SIRI"));

        let m2 = parse_filename_by_template("03 - Don Toliver - NEW LIFE - Bonus", "%track% - %artist% - %title%");
        assert_eq!(m2.get("track").map(String::as_str), Some("03"));
        assert_eq!(m2.get("artist").map(String::as_str), Some("Don Toliver"));
        assert_eq!(m2.get("title").map(String::as_str), Some("NEW LIFE - Bonus"));

        let stem = format_stem_from_tags("{artist} - {title}", "SIRI", "OKI", "ERA47", Some(2024), Some(3));
        assert_eq!(stem, "OKI - SIRI");
    }

    #[test]
    fn test_semver_update_comparison() {
        assert!(is_newer_version("1.0.0", "v1.1.0"));
        assert!(is_newer_version("1.0.1", "1.1.0"));
        assert!(is_newer_version("1.1.0", "v1.2.0"));
        assert!(is_newer_version("1.1.0", "2.0.0"));
        assert!(!is_newer_version("1.1.0", "v1.1.0"));
        assert!(!is_newer_version("1.1.0", "1.0.1"));
    }
}

#[tauri::command]
async fn resolve_local_file(path: String) -> Result<ResolveResult, String> {
    use crate::models::{DuplicateStatus, StreamCandidate, StreamCodec, StreamKind};
    use crate::soundcloud::api::sanitize_filename;
    use lofty::prelude::*;
    use lofty::probe::Probe;

    let p = PathBuf::from(path.trim());
    if !p.exists() || !p.is_file() {
        return Err("File not found on disk.".into());
    }
    let ext = p
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_lowercase())
        .unwrap_or_default();
    let allowed = ["mp4", "mkv", "webm", "wav", "flac", "mp3", "m4a", "ogg", "opus"];
    if !allowed.contains(&ext.as_str()) {
        return Err(format!("Unsupported file format (.{})", ext));
    }

    let stem = p
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("Local Audio")
        .to_string();

    let p_clone = p.clone();
    let (mut title, mut artist, mut album, year, mut duration_ms, artwork_url) =
        tokio::task::spawn_blocking(move || {
            let mut title = String::new();
            let mut artist = String::new();
            let mut album: Option<String> = None;
            let mut year: Option<u32> = None;
            let mut duration_ms: u64 = 0;
            let mut art: Option<String> = None;

            if let Ok(tagged) = Probe::open(&p_clone).and_then(|pr| pr.read()) {
                duration_ms = tagged.properties().duration().as_millis() as u64;
                if let Some(tag) = tagged.primary_tag().or_else(|| tagged.first_tag()) {
                    if let Some(t) = tag.title() {
                        title = t.trim().to_string();
                    }
                    if let Some(a) = tag.artist() {
                        artist = a.trim().to_string();
                    }
                    if let Some(al) = tag.album() {
                        if !al.trim().is_empty() {
                            album = Some(al.trim().to_string());
                        }
                    }
                    year = tag.year();
                    if let Some(pic) = tag.pictures().first() {
                        let data = pic.data();
                        if !data.is_empty() && data.len() <= 2_000_000 {
                            let mime = pic.mime_type().map(|m| m.as_str()).unwrap_or("image/jpeg");
                            art = Some(format!("data:{};base64,{}", mime, encode_base64(data)));
                        }
                    }
                }
            }
            (title, artist, album, year, duration_ms, art)
        })
        .await
        .map_err(|e| e.to_string())?;

    // Fallback duration probe via FFmpeg for video containers (.mp4/.mkv/.webm)
    if duration_ms == 0 {
        if let Some(ff) = detect_ffmpeg().await.path {
            let mut cmd = tokio::process::Command::new(ff);
            #[cfg(target_os = "windows")]
            cmd.creation_flags(0x08000000);
            cmd.kill_on_drop(true);
            cmd.args(["-i"]).arg(&p);
            if let Ok(out) = cmd.output().await {
                let stderr = String::from_utf8_lossy(&out.stderr);
                if let Ok(re) = regex::Regex::new(r"Duration:\s*(\d+):(\d+):(\d+)\.(\d+)") {
                    if let Some(c) = re.captures(&stderr) {
                        let h: u64 = c[1].parse().unwrap_or(0);
                        let m: u64 = c[2].parse().unwrap_or(0);
                        let s: u64 = c[3].parse().unwrap_or(0);
                        let cs: u64 = c[4].parse().unwrap_or(0);
                        duration_ms = (h * 3600 + m * 60 + s) * 1000 + cs * 10;
                    }
                }
            }
        }
    }

    if title.is_empty() {
        title = stem.clone();
    }
    if artist.is_empty() {
        artist = "Local File".into();
    }
    if album.is_none() {
        album = Some(title.clone());
    }

    let codec = match ext.as_str() {
        "m4a" => StreamCodec::Aac,
        "mp3" => StreamCodec::Mp3,
        "opus" => StreamCodec::Opus,
        _ => StreamCodec::Original,
    };

    let mut id_hash: u64 = 14695981039346656037;
    for b in p.to_string_lossy().as_bytes() {
        id_hash ^= *b as u64;
        id_hash = id_hash.wrapping_mul(1099511628211);
    }

    let stream = StreamCandidate {
        kind: StreamKind::Original,
        protocol: StreamProtocol::Progressive,
        codec,
        bitrate_kbps: 0,
        url: format!("local::{}", p.to_string_lossy()),
        badge: format!("LOCAL · {}", ext.to_uppercase()),
        is_original_download: true,
    };

    let (existing_bpm, existing_key) = tokio::task::spawn_blocking({
        let pm = p.clone();
        move || read_existing_musical_tags(&pm)
    })
    .await
    .unwrap_or((None, None));
    let track = TrackInfo {
        id: id_hash,
        title: title.clone(),
        raw_title: stem,
        artist: artist.clone(),
        uploader: artist.clone(),
        album,
        genre: None,
        year,
        duration_ms: duration_ms.max(1000),
        playback_count: None,
        permalink_url: p.to_string_lossy().to_string(),
        artwork_url: artwork_url.clone(),
        artwork_url_hi_res: artwork_url.clone(),
        waveform_url: None,
        track_number: None,
        track_total: None,
        best_stream: Some(stream.clone()),
        streams: vec![stream],
        duplicate_status: DuplicateStatus::None,
        suggested_filename: sanitize_filename(&title),
        bpm: existing_bpm,
        initial_key: existing_key,
    };

    Ok(ResolveResult {
        kind: "track".into(),
        title,
        artist,
        artwork_url,
        permalink_url: p.to_string_lossy().to_string(),
        tracks: vec![track],
        duplicate_count: 0,
    })
}

#[tauri::command]
async fn delete_library_file(state: State<'_, AppState>, path: String) -> Result<(), String> {
    let raw = PathBuf::from(path.trim());
    let canonical = tokio::fs::canonicalize(&raw)
        .await
        .map_err(|_| "File does not exist.".to_string())?;
    let meta = tokio::fs::metadata(&canonical)
        .await
        .map_err(|_| "File does not exist.".to_string())?;
    if !meta.is_file() {
        return Err("Target path is not a regular file.".into());
    }
    let ext = path_ext_lower(&canonical);
    if !LIBRARY_AUDIO_EXTS.contains(&ext.as_str()) {
        return Err(format!("Refusing to delete non-audio file (.{}).", ext));
    }
    let output_dir = state.config.read().await.output_dir.clone();
    let canonical_out = tokio::fs::canonicalize(&output_dir)
        .await
        .map_err(|_| "Configured output folder does not exist.".to_string())?;
    if !is_path_within_dir(&canonical, &canonical_out) {
        return Err("Refusing to delete file outside the configured output directory.".into());
    }
    tokio::fs::remove_file(&canonical)
        .await
        .map_err(|e| format!("Failed to delete file: {}", e))?;
    state.library_cache.write().await.remove(&path);
    Ok(())
}

#[tauri::command]
async fn analyze_audio_quality(
    path: String,
    include_spectrogram: Option<bool>,
) -> Result<AudioQualityReport, String> {
    let ff = detect_ffmpeg()
        .await
        .path
        .ok_or_else(|| "FFmpeg is required for spectrum analysis.".to_string())?;
    analyze_audio_file(&ff, &PathBuf::from(path), include_spectrogram.unwrap_or(true)).await
}

#[tauri::command]
async fn read_local_image_data_url(path: String) -> Result<String, String> {
    let p = PathBuf::from(path.trim());
    let meta = tokio::fs::metadata(&p)
        .await
        .map_err(|_| "Image file not found.".to_string())?;
    if !meta.is_file() {
        return Err("Image file not found.".into());
    }
    let ext = path_ext_lower(&p);
    if !IMAGE_EXTS.contains(&ext.as_str()) {
        return Err(format!("Unsupported image format (.{}).", ext));
    }
    let bytes = tokio::fs::read(&p)
        .await
        .map_err(|e| format!("Failed to read image: {}", e))?;
    if bytes.is_empty() {
        return Err("Image file is empty.".into());
    }
    if bytes.len() > 8 * 1024 * 1024 {
        return Err("Image is larger than 8 MB.".into());
    }
    let mime = if bytes.starts_with(&[0x89, 0x50, 0x4E, 0x47]) {
        "image/png"
    } else if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        "image/webp"
    } else {
        "image/jpeg"
    };
    Ok(format!("data:{};base64,{}", mime, encode_base64(&bytes)))
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct CoreDepsInfo {
    ffmpeg_version: Option<String>,
    ytdlp_version: Option<String>,
}

#[tauri::command]
async fn get_core_dependencies() -> CoreDepsInfo {
    let (ff, yt_ver) = tokio::join!(
        detect_ffmpeg(),
        crate::universal::ytdlp::get_ytdlp_version()
    );
    let ff_ver = ff.version.map(|v| {
        v.split_whitespace()
            .nth(2)
            .unwrap_or(v.as_str())
            .to_string()
    });
    CoreDepsInfo {
        ffmpeg_version: ff_ver,
        ytdlp_version: yt_ver,
    }
}

#[tauri::command]
async fn update_ytdlp_now(state: State<'_, AppState>) -> Result<String, String> {
    crate::universal::ytdlp::force_update_ytdlp(&state.sc.http).await
}

/// Keep 24-bit (and deeper) WAV sources at 24-bit when re-encoding; 16-bit files stay 16-bit.
fn wav_pcm_codec(path: &std::path::Path) -> &'static str {
    use lofty::prelude::*;
    let depth = lofty::probe::Probe::open(path)
        .and_then(|pr| pr.read())
        .ok()
        .and_then(|tf| tf.properties().bit_depth());
    match depth {
        Some(bits) if bits <= 16 => "pcm_s16le",
        _ => "pcm_s24le",
    }
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct EditableFileTags {
    title: String,
    artist: String,
    album: String,
    year: Option<u32>,
    artwork_data_url: Option<String>,
}

#[tauri::command]
async fn read_file_tags(path: String) -> Result<EditableFileTags, String> {
    let p = PathBuf::from(&path);
    if !p.exists() || !p.is_file() {
        return Err("Audio file not found.".into());
    }
    let stem = p
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("Untitled")
        .to_string();
    tokio::task::spawn_blocking(move || {
        use lofty::prelude::*;
        use lofty::probe::Probe;
        let mut title = stem;
        let mut artist = String::new();
        let mut album = String::new();
        let mut year = None;
        let mut artwork_data_url = None;
        if let Ok(tagged) = Probe::open(&p).and_then(|pr| pr.read()) {
            if let Some(tag) = tagged.primary_tag().or_else(|| tagged.first_tag()) {
                if let Some(t) = tag.title() {
                    if !t.trim().is_empty() {
                        title = t.into_owned();
                    }
                }
                if let Some(a) = tag.artist() {
                    artist = a.into_owned();
                }
                if let Some(al) = tag.album() {
                    album = al.into_owned();
                }
                year = tag.year();
                if let Some(pic) = tag.pictures().first() {
                    let data = pic.data();
                    if !data.is_empty() && data.len() <= 8 * 1024 * 1024 {
                        let mime = match pic.mime_type() {
                            Some(lofty::picture::MimeType::Png) => "image/png",
                            Some(lofty::picture::MimeType::Unknown(s)) if s.contains("webp") => "image/webp",
                            _ => "image/jpeg",
                        };
                        artwork_data_url =
                            Some(format!("data:{};base64,{}", mime, encode_base64(data)));
                    }
                }
            }
        }
        Ok(EditableFileTags {
            title,
            artist,
            album,
            year,
            artwork_data_url,
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn save_file_tags(
    state: State<'_, AppState>,
    path: String,
    title: String,
    artist: String,
    album: Option<String>,
    year: Option<u32>,
    custom_cover_path: Option<String>,
    new_filename: Option<String>,
) -> Result<String, String> {
    let p = PathBuf::from(&path);
    if !p.exists() || !p.is_file() {
        return Err("Audio file not found.".into());
    }
    let ext = p
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_lowercase();
    let format = match ext.as_str() {
        "mp3" => crate::models::AudioFormat::Mp3,
        "flac" => crate::models::AudioFormat::Flac,
        "opus" | "ogg" => crate::models::AudioFormat::Opus,
        "m4a" | "mp4" | "aac" => crate::models::AudioFormat::M4a,
        other => {
            return Err(format!(
                "Lossless tag editing is not supported for .{} files.",
                other
            ));
        }
    };

    let p_clone = p.clone();
    tokio::task::spawn_blocking(move || -> Result<(), String> {
        use lofty::prelude::*;
        use lofty::probe::Probe;

        // Read existing tags to preserve genre, track_number, track_total & cover art
        let mut existing_genre: Option<String> = None;
        let mut existing_track_num: Option<u32> = None;
        let mut existing_track_total: Option<u32> = None;
        let mut existing_art: Option<Vec<u8>> = None;
        if let Ok(tf) = Probe::open(&p_clone).and_then(|pr| pr.read()) {
            if let Some(t) = tf.primary_tag().or_else(|| tf.first_tag()) {
                existing_genre = t.genre().map(|s| s.into_owned());
                existing_track_num = t.track();
                existing_track_total = t.track_total();
                existing_art = t.pictures().first().map(|pic| pic.data().to_vec());
            }
        }

        let artwork_bytes: Option<Vec<u8>> = if let Some(ref cpath) = custom_cover_path {
            let cp = PathBuf::from(cpath);
            let bytes = std::fs::read(&cp).map_err(|e| format!("Failed reading cover: {}", e))?;
            if bytes.is_empty() || bytes.len() > 8 * 1024 * 1024 {
                return Err("Cover image must be under 8 MB.".into());
            }
            Some(bytes)
        } else {
            existing_art
        };

        let track = TrackInfo {
            id: 0,
            title: title.trim().to_string(),
            raw_title: title.trim().to_string(),
            artist: artist.trim().to_string(),
            uploader: artist.trim().to_string(),
            album: album.and_then(|a| {
                let s = a.trim().to_string();
                if s.is_empty() { None } else { Some(s) }
            }),
            genre: existing_genre,
            year,
            duration_ms: 0,
            playback_count: None,
            permalink_url: String::new(),
            artwork_url: None,
            artwork_url_hi_res: None,
            waveform_url: None,
            track_number: existing_track_num,
            track_total: existing_track_total,
            best_stream: None,
            streams: vec![],
            duplicate_status: crate::models::DuplicateStatus::None,
            suggested_filename: String::new(),
            bpm: read_existing_musical_tags(&p_clone).0,
            initial_key: read_existing_musical_tags(&p_clone).1,
        };

        crate::downloader::metadata::update_metadata(
            &p_clone,
            &format,
            &track,
            artwork_bytes.as_deref(),
        )
        .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())??;

    // Optional in-place file rename (handles Windows NTFS case-only renames without false collision!)
    let mut final_path = p.clone();
    if let Some(raw_name) = new_filename {
        let trimmed = raw_name.trim();
        let cleaned = crate::soundcloud::api::sanitize_filename(trimmed);
        let cur_stem = p.file_stem().and_then(|s| s.to_str()).unwrap_or("");
        if !cleaned.is_empty() && cleaned != cur_stem {
            if let Some(parent) = p.parent() {
                let mut candidate = if ext.is_empty() {
                    parent.join(&cleaned)
                } else {
                    parent.join(format!("{}.{}", cleaned, ext))
                };
                let is_case_only_rename = candidate
                    .to_string_lossy()
                    .eq_ignore_ascii_case(&p.to_string_lossy());
                if !is_case_only_rename && candidate != p && candidate.exists() {
                    let mut n = 2u32;
                    while candidate.exists() {
                        candidate = if ext.is_empty() {
                            parent.join(format!("{} ({})", cleaned, n))
                        } else {
                            parent.join(format!("{} ({}).{}", cleaned, n, ext))
                        };
                        n += 1;
                    }
                }
                if candidate != p {
                    tokio::fs::rename(&p, &candidate)
                        .await
                        .map_err(|e| format!("Tags saved, but rename failed (stop playback first): {}", e))?;
                    final_path = candidate;
                }
            }
        }
    }

    let final_str = final_path.to_string_lossy().to_string();
    // Invalidate library cache entry so Library reloads updated tags/artwork/filename immediately
    let mut cache = state.library_cache.write().await;
    cache.remove(&path);
    cache.remove(&final_str);
    Ok(final_str)
}

#[tauri::command]
async fn trim_local_file(
    state: State<'_, AppState>,
    path: String,
    start_sec: f64,
    end_sec: f64,
    fade_in_sec: Option<f64>,
    fade_out_sec: Option<f64>,
    overwrite: bool,
) -> Result<String, String> {
    let src = PathBuf::from(&path);
    if !src.exists() || !src.is_file() {
        return Err("Audio file not found.".into());
    }
    if end_sec <= start_sec + 0.1 {
        return Err("Trim range is too short.".into());
    }
    let ff = detect_ffmpeg()
        .await
        .path
        .ok_or_else(|| "FFmpeg is required to trim audio.".to_string())?;

    let ext = path_ext_lower(&src);
    let is_wav = ext == "wav";
    let is_ogg = ext == "ogg";
    let format = match ext.as_str() {
        "mp3" => crate::models::AudioFormat::Mp3,
        "flac" => crate::models::AudioFormat::Flac,
        "opus" | "ogg" => crate::models::AudioFormat::Opus,
        _ => crate::models::AudioFormat::M4a,
    };

    // Snapshot existing tags, cover art, and duration before trimming
    let src_probe = src.clone();
    let (total_dur, existing_track, existing_art) = tokio::task::spawn_blocking(move || {
        use lofty::prelude::*;
        use lofty::probe::Probe;
        let stem = src_probe
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("Untitled")
            .to_string();
        let mut dur = end_sec;
        let mut title = stem.clone();
        let mut artist = String::new();
        let mut album = None;
        let mut genre = None;
        let mut year = None;
        let mut track_number = None;
        let mut track_total = None;
        let mut art: Option<Vec<u8>> = None;
        if let Ok(tf) = Probe::open(&src_probe).and_then(|pr| pr.read()) {
            let d = tf.properties().duration().as_secs_f64();
            if d > 0.0 {
                dur = d;
            }
            if let Some(tag) = tf.primary_tag().or_else(|| tf.first_tag()) {
                if let Some(t) = tag.title() {
                    if !t.trim().is_empty() {
                        title = t.into_owned();
                    }
                }
                if let Some(a) = tag.artist() {
                    artist = a.into_owned();
                }
                album = tag.album().map(|s| s.into_owned());
                genre = tag.genre().map(|s| s.into_owned());
                year = tag.year();
                track_number = tag.track();
                track_total = tag.track_total();
                if let Some(pic) = tag.pictures().first() {
                    if !pic.data().is_empty() {
                        art = Some(pic.data().to_vec());
                    }
                }
            }
        }
        let tr = TrackInfo {
            id: 0,
            title: title.clone(),
            raw_title: stem,
            artist: artist.clone(),
            uploader: artist,
            album,
            genre,
            year,
            duration_ms: ((end_sec - start_sec) * 1000.0) as u64,
            playback_count: None,
            permalink_url: String::new(),
            artwork_url: None,
            artwork_url_hi_res: None,
            waveform_url: None,
            track_number,
            track_total,
            best_stream: None,
            streams: vec![],
            duplicate_status: crate::models::DuplicateStatus::None,
            suggested_filename: title,
            bpm: read_existing_musical_tags(&src_probe).0,
            initial_key: read_existing_musical_tags(&src_probe).1,
        };
        (dur, tr, art)
    })
    .await
    .map_err(|e| e.to_string())?;

    let parent = src.parent().unwrap_or_else(|| std::path::Path::new("."));
    let stem = src
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("track");
    let out_ext = if is_wav {
        "wav"
    } else if is_ogg {
        "ogg"
    } else {
        format.extension()
    };
    let tmp_out = parent.join(format!(".sounddrop_trim_{}.{}", uuid::Uuid::new_v4(), out_ext));

    let flac_lvl = {
        let cfg = state.config.read().await;
        cfg.flac_compression
    };
    let quality = if format == crate::models::AudioFormat::Mp3 {
        crate::models::AudioQuality::Kbps320
    } else {
        crate::models::AudioQuality::Best
    };

    if is_wav || is_ogg {
        let mut cmd = tokio::process::Command::new(&ff);
        #[cfg(target_os = "windows")]
        cmd.creation_flags(0x08000000 | 0x00004000);
        cmd.kill_on_drop(true);
        cmd.args([
            "-y",
            "-nostdin",
            "-hide_banner",
            "-loglevel",
            "error",
            "-threads",
            "2",
        ]);
        if start_sec > 0.05 {
            cmd.arg("-ss").arg(format!("{:.3}", start_sec));
        }
        cmd.arg("-to").arg(format!("{:.3}", end_sec));
        cmd.arg("-i")
            .arg(&src)
            .args(["-vn", "-sn", "-dn", "-map", "0:a:0"]);
        if let Some(af) = crate::downloader::ffmpeg::build_audio_filters(
            if start_sec > 0.05 { Some(start_sec) } else { None },
            Some(end_sec),
            total_dur,
            fade_in_sec,
            fade_out_sec,
            false,
        ) {
            cmd.arg("-af").arg(af);
        }
        if is_wav {
            cmd.args(["-c:a", wav_pcm_codec(&src)]);
        } else {
            cmd.args(["-c:a", "libopus", "-b:a", "192k"]);
        }
        cmd.arg(&tmp_out);
        let out = cmd.output().await.map_err(|e| {
            let _ = std::fs::remove_file(&tmp_out);
            e.to_string()
        })?;
        if !out.status.success() {
            let _ = tokio::fs::remove_file(&tmp_out).await;
            let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
            return Err(if stderr.is_empty() {
                format!("FFmpeg trim failed (exit {:?})", out.status.code())
            } else {
                stderr
            });
        }
    } else if let Err(e) = crate::downloader::ffmpeg::process_audio(
        &ff,
        &src,
        &tmp_out,
        &crate::models::StreamCodec::Original,
        &format,
        &quality,
        Some(start_sec),
        Some(end_sec),
        total_dur,
        fade_in_sec,
        fade_out_sec,
        false,
        flac_lvl,
        2,
    )
    .await
    {
        let _ = tokio::fs::remove_file(&tmp_out).await;
        return Err(e.to_string());
    }

    // Re-apply preserved metadata & cover art onto the trimmed output and propagate any tag error
    let tmp_tag = tmp_out.clone();
    let fmt_tag = format.clone();
    let tag_res = tokio::task::spawn_blocking(move || {
        crate::downloader::metadata::update_metadata(
            &tmp_tag,
            &fmt_tag,
            &existing_track,
            existing_art.as_deref(),
        )
    })
    .await
    .map_err(|e| e.to_string());

    match tag_res {
        Ok(Ok(())) => {}
        Ok(Err(e)) => {
            let _ = tokio::fs::remove_file(&tmp_out).await;
            return Err(format!("Failed writing metadata to trimmed file: {}", e));
        }
        Err(e) => {
            let _ = tokio::fs::remove_file(&tmp_out).await;
            return Err(e);
        }
    }

    let final_path = if overwrite {
        if let Err(e) = tokio::fs::rename(&tmp_out, &src).await {
            let _ = tokio::fs::remove_file(&tmp_out).await;
            return Err(format!(
                "Could not overwrite file (stop playback first): {}",
                e
            ));
        }
        src.clone()
    } else {
        let mut candidate = parent.join(format!("{} (trimmed).{}", stem, out_ext));
        let mut n = 2u32;
        while tokio::fs::metadata(&candidate).await.is_ok() {
            candidate = parent.join(format!("{} (trimmed {}).{}", stem, n, out_ext));
            n += 1;
        }
        if let Err(e) = tokio::fs::rename(&tmp_out, &candidate).await {
            let _ = tokio::fs::remove_file(&tmp_out).await;
            return Err(format!("Failed saving trimmed copy: {}", e));
        }
        candidate
    };

    let final_str = final_path.to_string_lossy().to_string();
    let mut cache = state.library_cache.write().await;
    cache.remove(&path);
    cache.remove(&final_str);
    Ok(final_str)
}

/// Post-download EBU R128 loudness normalization (-14 LUFS) on any existing Library audio file,
/// preserving original format, metadata tags, and Hi-Res cover art.
#[tauri::command]
async fn normalize_local_file(
    state: State<'_, AppState>,
    path: String,
    overwrite: bool,
) -> Result<String, String> {
    let src = PathBuf::from(path.trim());
    let meta = tokio::fs::metadata(&src)
        .await
        .map_err(|_| "Audio file not found.".to_string())?;
    if !meta.is_file() {
        return Err("Audio file not found.".into());
    }
    let ff = detect_ffmpeg()
        .await
        .path
        .ok_or_else(|| "FFmpeg is required to normalize audio.".to_string())?;

    let ext = path_ext_lower(&src);
    if !matches!(ext.as_str(), "mp3" | "m4a" | "flac" | "opus" | "ogg" | "wav") {
        return Err(format!("Normalizing .{} files is not supported.", ext));
    }

    let format = match ext.as_str() {
        "mp3" => crate::models::AudioFormat::Mp3,
        "flac" => crate::models::AudioFormat::Flac,
        "opus" | "ogg" => crate::models::AudioFormat::Opus,
        _ => crate::models::AudioFormat::M4a,
    };

    // Preserve existing tags & cover art before re-encoding
    let src_probe = src.clone();
    let (total_dur, existing_track, existing_art) = tokio::task::spawn_blocking(move || {
        use lofty::prelude::*;
        use lofty::probe::Probe;
        let mut title = src_probe
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("track")
            .to_string();
        let mut artist = String::new();
        let mut album = None;
        let mut genre = None;
        let mut year = None;
        let mut track_number = None;
        let mut track_total = None;
        let mut art: Option<Vec<u8>> = None;
        let mut dur = 0.0_f64;

        if let Ok(tf) = Probe::open(&src_probe).and_then(|pr| Ok(pr.guess_file_type()?)).and_then(|pr| pr.read()) {
            dur = tf.properties().duration().as_secs_f64();
            if let Some(tag) = tf.primary_tag().or_else(|| tf.first_tag()) {
                if let Some(t) = tag.title() {
                    if !t.trim().is_empty() {
                        title = t.into_owned();
                    }
                }
                if let Some(a) = tag.artist() {
                    artist = a.into_owned();
                }
                album = tag.album().map(|s| s.into_owned());
                genre = tag.genre().map(|s| s.into_owned());
                year = tag.year();
                track_number = tag.track();
                track_total = tag.track_total();
                if let Some(pic) = tag.pictures().first() {
                    if !pic.data().is_empty() {
                        art = Some(pic.data().to_vec());
                    }
                }
            }
        }
        let tr = TrackInfo {
            id: 0,
            title: title.clone(),
            raw_title: title.clone(),
            artist: artist.clone(),
            uploader: artist,
            album,
            genre,
            year,
            duration_ms: (dur * 1000.0) as u64,
            playback_count: None,
            permalink_url: String::new(),
            artwork_url: None,
            artwork_url_hi_res: None,
            waveform_url: None,
            track_number,
            track_total,
            best_stream: None,
            streams: vec![],
            duplicate_status: crate::models::DuplicateStatus::None,
            suggested_filename: title,
            bpm: read_existing_musical_tags(&src_probe).0,
            initial_key: read_existing_musical_tags(&src_probe).1,
        };
        (dur, tr, art)
    })
    .await
    .map_err(|e| e.to_string())?;

    let parent = src.parent().unwrap_or_else(|| std::path::Path::new("."));
    let stem = src.file_stem().and_then(|s| s.to_str()).unwrap_or("track");
    let out_ext = if ext == "wav" || ext == "ogg" { ext.as_str() } else { format.extension() };
    let tmp_out = parent.join(format!(".sounddrop_norm_{}.{}", uuid::Uuid::new_v4(), out_ext));

    if ext == "wav" {
        let wav_codec = wav_pcm_codec(&src);
        let mut cmd = tokio::process::Command::new(&ff);
        #[cfg(target_os = "windows")]
        cmd.creation_flags(0x08000000 | 0x00004000);
        cmd.kill_on_drop(true);
        cmd.args(["-y", "-nostdin", "-hide_banner", "-loglevel", "error", "-threads", "2", "-i"])
            .arg(&src)
            .args(["-vn", "-sn", "-dn", "-map", "0:a:0", "-af", "loudnorm=I=-14:TP=-1.5:LRA=11", "-ar", "48000", "-c:a", wav_codec])
            .arg(&tmp_out);
        let out = cmd.output().await.map_err(|e| e.to_string())?;
        if !out.status.success() {
            let _ = tokio::fs::remove_file(&tmp_out).await;
            return Err("FFmpeg WAV normalization failed.".into());
        }
    } else {
        let flac_lvl = state.config.read().await.flac_compression;
        let quality = if format == crate::models::AudioFormat::Mp3 {
            crate::models::AudioQuality::Kbps320
        } else {
            crate::models::AudioQuality::Best
        };
        if let Err(e) = crate::downloader::ffmpeg::process_audio(
            &ff,
            &src,
            &tmp_out,
            &crate::models::StreamCodec::Original,
            &format,
            &quality,
            None,
            None,
            total_dur,
            None,
            None,
            true,
            flac_lvl,
            2,
        )
        .await
        {
            let _ = tokio::fs::remove_file(&tmp_out).await;
            return Err(e.to_string());
        }
    }

    // Re-apply preserved metadata & cover art
    let tmp_tag = tmp_out.clone();
    let fmt_tag = format.clone();
    let tag_res = tokio::task::spawn_blocking(move || {
        crate::downloader::metadata::update_metadata(
            &tmp_tag,
            &fmt_tag,
            &existing_track,
            existing_art.as_deref(),
        )
    })
    .await
    .map_err(|e| e.to_string());
    if let Ok(Err(e)) = tag_res {
        let _ = tokio::fs::remove_file(&tmp_out).await;
        return Err(format!("Failed writing metadata to normalized file: {}", e));
    }

    let final_path = if overwrite {
        if let Err(e) = tokio::fs::rename(&tmp_out, &src).await {
            let _ = tokio::fs::remove_file(&tmp_out).await;
            return Err(format!("Could not overwrite file (stop playback first): {}", e));
        }
        src.clone()
    } else {
        let mut candidate = parent.join(format!("{} (-14 LUFS).{}", stem, out_ext));
        let mut n = 2u32;
        while tokio::fs::metadata(&candidate).await.is_ok() {
            candidate = parent.join(format!("{} (-14 LUFS {}).{}", stem, n, out_ext));
            n += 1;
        }
        if let Err(e) = tokio::fs::rename(&tmp_out, &candidate).await {
            let _ = tokio::fs::remove_file(&tmp_out).await;
            return Err(format!("Failed saving normalized copy: {}", e));
        }
        candidate
    };

    let final_str = final_path.to_string_lossy().to_string();
    let mut cache = state.library_cache.write().await;
    cache.remove(&path);
    cache.remove(&final_str);
    Ok(final_str)
}

#[tauri::command]
async fn start_file_drag(window: tauri::WebviewWindow, path: String) -> Result<(), String> {
    let p = PathBuf::from(&path);
    if !p.exists() || !p.is_file() {
        return Err("File not found.".into());
    }
    let fallback_icon: Vec<u8> = include_bytes!("../icons/32x32.png").to_vec();
    let (tx, rx) = tokio::sync::oneshot::channel::<Result<(), String>>();
    let win_for_drag = window.clone();
    window
        .run_on_main_thread(move || {
            let item = drag::DragItem::Files(vec![p]);
            let icon = drag::Image::Raw(fallback_icon);
            let res = drag::start_drag(
                &win_for_drag,
                item,
                icon,
                |_result, _pos| {},
                drag::Options::default(),
            )
            .map_err(|e| format!("Drag failed: {:?}", e));
            let _ = tx.send(res);
        })
        .map_err(|e| e.to_string())?;
    rx.await.map_err(|e| e.to_string())?
}

/// Parse a filename stem using a template like `{artist} - {title}` or `%artist% - %title%`.
pub fn parse_filename_by_template(stem: &str, template: &str) -> HashMap<String, String> {
    let mut out = HashMap::new();
    let norm_tpl = template
        .replace("%artist%", "{artist}")
        .replace("%title%", "{title}")
        .replace("%album%", "{album}")
        .replace("%year%", "{year}")
        .replace("%track%", "{track}");

    let token_re = match regex::Regex::new(r"\{(artist|title|album|year|track)\}") {
        Ok(r) => r,
        Err(_) => return out,
    };

    let mut pattern = String::from("^");
    let mut last = 0usize;
    let mut fields: Vec<String> = Vec::new();
    for cap in token_re.captures_iter(&norm_tpl) {
        let m = cap.get(0).unwrap();
        pattern.push_str(&regex::escape(&norm_tpl[last..m.start()]));
        let field = cap.get(1).unwrap().as_str().to_string();
        fields.push(field);
        pattern.push_str("(.+?)");
        last = m.end();
    }
    if fields.is_empty() {
        return out;
    }
    pattern.push_str(&regex::escape(&norm_tpl[last..]));
    pattern.push('$');

    // Make the final capture greedy so titles with dashes still match cleanly
    if let Some(pos) = pattern.rfind("(.+?)") {
        pattern.replace_range(pos..pos + 5, "(.+)");
    }

    if let Ok(re) = regex::Regex::new(&pattern) {
        if let Some(caps) = re.captures(stem.trim()) {
            for (i, field) in fields.iter().enumerate() {
                if let Some(val) = caps.get(i + 1) {
                    let cleaned = val.as_str().trim().to_string();
                    if !cleaned.is_empty() {
                        out.insert(field.clone(), cleaned);
                    }
                }
            }
        }
    }
    out
}

fn format_stem_from_tags(
    template: &str,
    title: &str,
    artist: &str,
    album: &str,
    year: Option<u32>,
    track_num: Option<u32>,
) -> String {
    let mut s = template
        .replace("%artist%", "{artist}")
        .replace("%title%", "{title}")
        .replace("%album%", "{album}")
        .replace("%year%", "{year}")
        .replace("%track%", "{track}");
    s = s
        .replace("{title}", title)
        .replace("{artist}", artist)
        .replace("{album}", album)
        .replace("{year}", &year.map(|y| y.to_string()).unwrap_or_default())
        .replace(
            "{track}",
            &track_num.map(|n| format!("{:02}", n)).unwrap_or_default(),
        );
    let cleaned = s.trim().trim_matches('-').trim();
    crate::soundcloud::api::sanitize_filename(cleaned)
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct BatchTagsResult {
    updated: usize,
    skipped: usize,
}

#[tauri::command]
async fn batch_tags_from_filename(
    state: State<'_, AppState>,
    paths: Vec<String>,
    template: String,
) -> Result<BatchTagsResult, String> {
    let paths_clone = paths.clone();
    let res = tokio::task::spawn_blocking(move || -> Result<BatchTagsResult, String> {
        use lofty::prelude::*;
        use lofty::probe::Probe;
        let mut count = 0usize;
        let mut skipped = 0usize;
        for path_str in paths_clone {
            let p = PathBuf::from(&path_str);
            if !p.exists() || !p.is_file() {
                skipped += 1;
                continue;
            }
            let stem = p.file_stem().and_then(|s| s.to_str()).unwrap_or("");
            let parsed = parse_filename_by_template(stem, &template);
            if parsed.is_empty() {
                skipped += 1;
                continue;
            }
            let ext = path_ext_lower(&p);
            let format = match ext.as_str() {
                "mp3" => crate::models::AudioFormat::Mp3,
                "flac" => crate::models::AudioFormat::Flac,
                "opus" | "ogg" => crate::models::AudioFormat::Opus,
                "m4a" | "mp4" | "aac" => crate::models::AudioFormat::M4a,
                "wav" => crate::models::AudioFormat::Wav,
                _ => {
                    skipped += 1;
                    continue;
                }
            };

            let mut title = stem.to_string();
            let mut artist = String::new();
            let mut album = None;
            let mut genre = None;
            let mut year = None;
            let mut track_number = None;
            let mut track_total = None;
            let mut artwork_bytes: Option<Vec<u8>> = None;

            if let Ok(tf) = Probe::open(&p).and_then(|pr| pr.read()) {
                if let Some(tag) = tf.primary_tag().or_else(|| tf.first_tag()) {
                    if let Some(t) = tag.title() {
                        if !t.trim().is_empty() {
                            title = t.into_owned();
                        }
                    }
                    if let Some(a) = tag.artist() {
                        artist = a.into_owned();
                    }
                    album = tag.album().map(|s| s.into_owned());
                    genre = tag.genre().map(|s| s.into_owned());
                    year = tag.year();
                    track_number = tag.track();
                    track_total = tag.track_total();
                    if let Some(pic) = tag.pictures().first() {
                        if !pic.data().is_empty() {
                            artwork_bytes = Some(pic.data().to_vec());
                        }
                    }
                }
            }

            if let Some(v) = parsed.get("title") {
                title = v.clone();
            }
            if let Some(v) = parsed.get("artist") {
                artist = v.clone();
            }
            if let Some(v) = parsed.get("album") {
                album = Some(v.clone());
            }
            if let Some(v) = parsed.get("year").and_then(|s| s.parse::<u32>().ok()) {
                year = Some(v);
            }
            if let Some(v) = parsed.get("track").and_then(|s| s.parse::<u32>().ok()) {
                track_number = Some(v);
            }

            let tr = TrackInfo {
                id: 0,
                title: title.clone(),
                raw_title: stem.to_string(),
                artist: artist.clone(),
                uploader: artist,
                album,
                genre,
                year,
                duration_ms: 0,
                playback_count: None,
                permalink_url: String::new(),
                artwork_url: None,
                artwork_url_hi_res: None,
                waveform_url: None,
                track_number,
                track_total,
                best_stream: None,
                streams: vec![],
                duplicate_status: crate::models::DuplicateStatus::None,
                suggested_filename: title,
                bpm: read_existing_musical_tags(&p).0,
                initial_key: read_existing_musical_tags(&p).1,
            };

            crate::downloader::metadata::update_metadata(
                &p,
                &format,
                &tr,
                artwork_bytes.as_deref(),
            )
            .map_err(|e| format!("Failed writing tags for {}: {}", stem, e))?;
            count += 1;
        }
        Ok(BatchTagsResult {
            updated: count,
            skipped,
        })
    })
    .await
    .map_err(|e| e.to_string())??;

    let mut cache = state.library_cache.write().await;
    for p in paths {
        cache.remove(&p);
    }
    Ok(res)
}

#[tauri::command]
async fn batch_rename_from_tags(
    state: State<'_, AppState>,
    paths: Vec<String>,
    template: String,
) -> Result<usize, String> {
    let paths_clone = paths.clone();
    let renamed = tokio::task::spawn_blocking(move || -> Result<usize, String> {
        use lofty::prelude::*;
        use lofty::probe::Probe;
        let mut count = 0usize;
        for path_str in paths_clone {
            let p = PathBuf::from(&path_str);
            if !p.exists() || !p.is_file() {
                continue;
            }
            let Some(parent) = p.parent() else { continue };
            let ext = p.extension().and_then(|e| e.to_str()).unwrap_or("");
            let stem = p.file_stem().and_then(|s| s.to_str()).unwrap_or("Untitled");

            let mut title = stem.to_string();
            let mut artist = String::new();
            let mut album = String::new();
            let mut year = None;
            let mut track_num = None;

            if let Ok(tf) = Probe::open(&p).and_then(|pr| pr.read()) {
                if let Some(tag) = tf.primary_tag().or_else(|| tf.first_tag()) {
                    if let Some(t) = tag.title() {
                        if !t.trim().is_empty() {
                            title = t.into_owned();
                        }
                    }
                    if let Some(a) = tag.artist() {
                        artist = a.into_owned();
                    }
                    if let Some(al) = tag.album() {
                        album = al.into_owned();
                    }
                    year = tag.year();
                    track_num = tag.track();
                }
            }

            let new_stem = format_stem_from_tags(&template, &title, &artist, &album, year, track_num);
            if new_stem.is_empty() || new_stem == stem {
                continue;
            }
            let mut dest = parent.join(if ext.is_empty() {
                new_stem.clone()
            } else {
                format!("{}.{}", new_stem, ext)
            });
            let is_case_only = new_stem.to_lowercase() == stem.to_lowercase();
            if is_case_only {
                // Two-step rename for Windows NTFS case-only changes
                let tmp = parent.join(format!(".phazmo_case_{}.tmp", uuid::Uuid::new_v4()));
                if std::fs::rename(&p, &tmp).is_ok() {
                    if std::fs::rename(&tmp, &dest).is_ok() {
                        count += 1;
                    } else {
                        let _ = std::fs::rename(&tmp, &p);
                    }
                }
                continue;
            }
            if dest.exists() && dest != p {
                let mut n = 2u32;
                while dest.exists() {
                    dest = parent.join(if ext.is_empty() {
                        format!("{} ({})", new_stem, n)
                    } else {
                        format!("{} ({}).{}", new_stem, n, ext)
                    });
                    n += 1;
                }
            }
            if std::fs::rename(&p, &dest).is_ok() {
                count += 1;
            }
        }
        Ok(count)
    })
    .await
    .map_err(|e| e.to_string())??;

    let mut cache = state.library_cache.write().await;
    for p in paths {
        cache.remove(&p);
    }
    Ok(renamed)
}

#[tauri::command]
async fn batch_set_common_tags(
    state: State<'_, AppState>,
    paths: Vec<String>,
    artist: Option<String>,
    album: Option<String>,
    year: Option<u32>,
) -> Result<usize, String> {
    let paths_clone = paths.clone();
    let updated = tokio::task::spawn_blocking(move || -> Result<usize, String> {
        use lofty::prelude::*;
        use lofty::probe::Probe;
        let mut count = 0usize;
        for path_str in paths_clone {
            let p = PathBuf::from(&path_str);
            if !p.exists() || !p.is_file() {
                continue;
            }
            let stem = p.file_stem().and_then(|s| s.to_str()).unwrap_or("Untitled");
            let ext = path_ext_lower(&p);
            let format = match ext.as_str() {
                "mp3" => crate::models::AudioFormat::Mp3,
                "flac" => crate::models::AudioFormat::Flac,
                "opus" | "ogg" => crate::models::AudioFormat::Opus,
                "m4a" | "mp4" | "aac" => crate::models::AudioFormat::M4a,
                "wav" => crate::models::AudioFormat::Wav,
                _ => continue,
            };

            let mut cur_title = stem.to_string();
            let mut cur_artist = String::new();
            let mut cur_album = None;
            let mut cur_genre = None;
            let mut cur_year = None;
            let mut cur_track = None;
            let mut cur_track_total = None;
            let mut artwork_bytes: Option<Vec<u8>> = None;

            if let Ok(tf) = Probe::open(&p).and_then(|pr| pr.read()) {
                if let Some(tag) = tf.primary_tag().or_else(|| tf.first_tag()) {
                    if let Some(t) = tag.title() {
                        if !t.trim().is_empty() {
                            cur_title = t.into_owned();
                        }
                    }
                    if let Some(a) = tag.artist() {
                        cur_artist = a.into_owned();
                    }
                    cur_album = tag.album().map(|s| s.into_owned());
                    cur_genre = tag.genre().map(|s| s.into_owned());
                    cur_year = tag.year();
                    cur_track = tag.track();
                    cur_track_total = tag.track_total();
                    if let Some(pic) = tag.pictures().first() {
                        if !pic.data().is_empty() {
                            artwork_bytes = Some(pic.data().to_vec());
                        }
                    }
                }
            }

            if let Some(ref a) = artist {
                if !a.trim().is_empty() {
                    cur_artist = a.trim().to_string();
                }
            }
            if let Some(ref al) = album {
                if !al.trim().is_empty() {
                    cur_album = Some(al.trim().to_string());
                }
            }
            if let Some(y) = year {
                cur_year = Some(y);
            }

            let tr = TrackInfo {
                id: 0,
                title: cur_title.clone(),
                raw_title: stem.to_string(),
                artist: cur_artist.clone(),
                uploader: cur_artist,
                album: cur_album,
                genre: cur_genre,
                year: cur_year,
                duration_ms: 0,
                playback_count: None,
                permalink_url: String::new(),
                artwork_url: None,
                artwork_url_hi_res: None,
                waveform_url: None,
                track_number: cur_track,
                track_total: cur_track_total,
                best_stream: None,
                streams: vec![],
                duplicate_status: crate::models::DuplicateStatus::None,
                suggested_filename: cur_title,
                bpm: read_existing_musical_tags(&p).0,
                initial_key: read_existing_musical_tags(&p).1,
            };

            crate::downloader::metadata::update_metadata(
                &p,
                &format,
                &tr,
                artwork_bytes.as_deref(),
            )
            .map_err(|e| format!("Failed writing tags for {}: {}", stem, e))?;
            count += 1;
        }
        Ok(count)
    })
    .await
    .map_err(|e| e.to_string())??;

    let mut cache = state.library_cache.write().await;
    for p in paths {
        cache.remove(&p);
    }
    Ok(updated)
}

pub fn clean_music_title(raw: &str) -> String {
    static JUNK_RE: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    let re = JUNK_RE.get_or_init(|| {
        regex::Regex::new(
            r"(?i)\s*[\(\[]\s*(official\s+(music\s+)?video|official\s+audio|official\s+lyric\s+video|official\s+visualizer|music\s+video|lyric\s+video|lyrics|visualizer|full\s+audio|audio|video|hd|hq|4k|8k|1080p|explicit|clean\s+version|original\s+mix)\s*[\)\]]"
        ).unwrap()
    });
    let mut s = re.replace_all(raw, "").to_string();
    while s.contains("  ") {
        s = s.replace("  ", " ");
    }
    s.trim().trim_end_matches(['-', '|', '·']).trim().to_string()
}

#[tauri::command]
async fn batch_clean_titles(
    state: State<'_, AppState>,
    paths: Vec<String>,
    rename_files: bool,
) -> Result<usize, String> {
    let paths_clone = paths.clone();
    let updated = tokio::task::spawn_blocking(move || -> Result<usize, String> {
        use lofty::prelude::*;
        use lofty::probe::Probe;
        let mut count = 0usize;
        for raw_path in &paths_clone {
            let p = PathBuf::from(raw_path);
            if !p.exists() || !p.is_file() {
                continue;
            }
            let ext = path_ext_lower(&p);
            let format = match ext.as_str() {
                "m4a" | "mp4" | "aac" => crate::models::AudioFormat::M4a,
                "mp3" => crate::models::AudioFormat::Mp3,
                "flac" => crate::models::AudioFormat::Flac,
                "opus" | "ogg" => crate::models::AudioFormat::Opus,
                _ => continue,
            };
            let stem = p.file_stem().and_then(|s| s.to_str()).unwrap_or("").to_string();
            let mut cur_title = stem.clone();
            let mut cur_artist = String::new();
            let mut cur_album = None;
            let mut cur_year = None;
            let mut cur_genre = None;
            let mut cur_track = None;
            let mut cur_track_total = None;
            let mut artwork_bytes: Option<Vec<u8>> = None;

            if let Ok(tagged) = Probe::open(&p).and_then(|pr| pr.read()) {
                if let Some(tag) = tagged.primary_tag().or_else(|| tagged.first_tag()) {
                    if let Some(t) = tag.title() {
                        if !t.trim().is_empty() {
                            cur_title = t.to_string();
                        }
                    }
                    if let Some(a) = tag.artist() {
                        cur_artist = a.to_string();
                    }
                    cur_album = tag.album().map(|s| s.to_string());
                    cur_year = tag.year();
                    cur_genre = tag.genre().map(|s| s.to_string());
                    cur_track = tag.track();
                    cur_track_total = tag.track_total();
                    artwork_bytes = tag.pictures().first().map(|pic| pic.data().to_vec());
                }
            }

            let cleaned_title = clean_music_title(&cur_title);
            let cleaned_stem = clean_music_title(&stem);
            let title_changed = !cleaned_title.is_empty() && cleaned_title != cur_title;
            let stem_changed = rename_files && !cleaned_stem.is_empty() && cleaned_stem != stem;

            if !title_changed && !stem_changed {
                continue;
            }

            let final_title = if title_changed { cleaned_title } else { cur_title };
            if title_changed {
                let tr = TrackInfo {
                    id: 0,
                    title: final_title.clone(),
                    raw_title: stem.clone(),
                    artist: cur_artist.clone(),
                    uploader: cur_artist,
                    album: cur_album,
                    genre: cur_genre,
                    year: cur_year,
                    duration_ms: 0,
                    playback_count: None,
                    permalink_url: String::new(),
                    artwork_url: None,
                    artwork_url_hi_res: None,
                    waveform_url: None,
                    track_number: cur_track,
                    track_total: cur_track_total,
                    best_stream: None,
                    streams: vec![],
                    duplicate_status: crate::models::DuplicateStatus::None,
                    suggested_filename: final_title,
                    bpm: read_existing_musical_tags(&p).0,
                    initial_key: read_existing_musical_tags(&p).1,
                };
                crate::downloader::metadata::update_metadata(
                    &p,
                    &format,
                    &tr,
                    artwork_bytes.as_deref(),
                )
                .map_err(|e| format!("Failed cleaning tags for {}: {}", stem, e))?;
            }

            if stem_changed {
                let safe_stem = crate::soundcloud::api::sanitize_filename(&cleaned_stem);
                if let Some(parent) = p.parent() {
                    let target = parent.join(format!("{}.{}", safe_stem, ext));
                    if !target.exists() {
                        let _ = std::fs::rename(&p, &target);
                    }
                }
            }
            count += 1;
        }
        Ok(count)
    })
    .await
    .map_err(|e| e.to_string())??;

    let mut cache = state.library_cache.write().await;
    for p in paths {
        cache.remove(&p);
    }
    Ok(updated)
}

#[tauri::command]
async fn analyze_bpm_key(
    state: State<'_, AppState>,
    path: Option<String>,
    track_id: Option<u64>,
    write_tags: bool,
) -> Result<crate::downloader::analysis::TrackMusicalAnalysis, String> {
    let p = if let Some(raw) = path.filter(|s| !s.trim().is_empty()) {
        PathBuf::from(raw)
    } else if let Some(tid) = track_id {
        std::env::temp_dir()
            .join("sounddrop_tmp")
            .join(format!("cache_v2_{}.raw", tid))
    } else {
        return Err("Missing path or trackId.".into());
    };
    if !p.exists() || !p.is_file() {
        return Err("Audio file not found.".into());
    }
    let ff = detect_ffmpeg()
        .await
        .path
        .ok_or_else(|| "FFmpeg not installed.".to_string())?;
    let res = crate::downloader::analysis::analyze_track_musical(&ff, &p).await?;
    if write_tags {
        let p_c = p.clone();
        let bpm_val = res.bpm.round() as u32;
        let key_str = format!("{} ({})", res.camelot, res.key);
        let ext = path_ext_lower(&p_c);
        let _ = tokio::task::spawn_blocking(move || {
            use lofty::config::WriteOptions;
            use lofty::prelude::*;
            use lofty::probe::Probe;
            use lofty::tag::ItemKey;
            if ext == "mp3" {
                if let Ok(tf) = Probe::open(&p_c).and_then(|pr| pr.read()) {
                    let tag_ref = tf.primary_tag().or_else(|| tf.first_tag());
                    let title = tag_ref.and_then(|t| t.title().map(|s| s.to_string())).unwrap_or_else(|| {
                        p_c.file_stem().and_then(|s| s.to_str()).unwrap_or("Track").to_string()
                    });
                    let artist = tag_ref.and_then(|t| t.artist().map(|s| s.to_string())).unwrap_or_default();
                    let album = tag_ref.and_then(|t| t.album().map(|s| s.to_string()));
                    let genre = tag_ref.and_then(|t| t.genre().map(|s| s.to_string()));
                    let year = tag_ref.and_then(|t| t.year());
                    let track_number = tag_ref.and_then(|t| t.track());
                    let track_total = tag_ref.and_then(|t| t.track_total());
                    let art = tag_ref.and_then(|t| t.pictures().first().map(|pic| pic.data().to_vec()));
                    let tr = TrackInfo {
                        id: 0,
                        title: title.clone(),
                        raw_title: title,
                        artist: artist.clone(),
                        uploader: artist,
                        album,
                        genre,
                        year,
                        duration_ms: 0,
                        playback_count: None,
                        permalink_url: String::new(),
                        artwork_url: None,
                        artwork_url_hi_res: None,
                        waveform_url: None,
                        track_number,
                        track_total,
                        best_stream: None,
                        streams: vec![],
                        duplicate_status: crate::models::DuplicateStatus::None,
                        suggested_filename: String::new(),
                        bpm: Some(bpm_val),
                        initial_key: Some(key_str),
                    };
                    let _ = crate::downloader::metadata::update_metadata(
                        &p_c,
                        &AudioFormat::Mp3,
                        &tr,
                        art.as_deref(),
                    );
                }
            } else if let Ok(mut tagged) = Probe::open(&p_c).and_then(|pr| pr.read()) {
                if tagged.first_tag().is_none() {
                    let tag_type = tagged.primary_tag_type();
                    tagged.insert_tag(lofty::tag::Tag::new(tag_type));
                }
                let tag_opt = if tagged.primary_tag().is_some() {
                    tagged.primary_tag_mut()
                } else {
                    tagged.first_tag_mut()
                };
                if let Some(tag) = tag_opt {
                    tag.insert_text(ItemKey::Bpm, bpm_val.to_string());
                    tag.insert_text(ItemKey::InitialKey, key_str);
                    let _ = tagged.save_to_path(&p_c, WriteOptions::default());
                }
            }
        })
        .await;
        let path_key = p.to_string_lossy().to_string();
        state.library_cache.write().await.remove(&path_key);
    }
    Ok(res)
}

#[tauri::command]
async fn export_drag_slice(
    track_id: u64,
    title: String,
    local_source_path: Option<String>,
    trim_start_sec: Option<f64>,
    trim_end_sec: Option<f64>,
    total_duration_sec: f64,
    fade_in_sec: Option<f64>,
    fade_out_sec: Option<f64>,
) -> Result<String, String> {
    let ff = detect_ffmpeg()
        .await
        .path
        .ok_or_else(|| "FFmpeg not installed.".to_string())?;
    let temp_dir = std::env::temp_dir().join("sounddrop_tmp");
    tokio::fs::create_dir_all(&temp_dir)
        .await
        .map_err(|e| e.to_string())?;

    let src = if let Some(lp) = local_source_path.filter(|s| !s.trim().is_empty()) {
        PathBuf::from(lp)
    } else {
        temp_dir.join(format!("cache_v2_{}.raw", track_id))
    };
    if !src.exists() {
        return Err("Play or preload the preview first so the slice is ready to drag.".into());
    }
    let safe: String = crate::soundcloud::api::sanitize_filename(&title).chars().take(60).collect();
    let out_wav = temp_dir.join(format!("slice_{}_{}.wav", safe, uuid::Uuid::new_v4().simple()));
    if let Err(e) = process_audio(
        &ff,
        &src,
        &out_wav,
        &StreamCodec::Original,
        &AudioFormat::Wav,
        &AudioQuality::Best,
        trim_start_sec,
        trim_end_sec,
        total_duration_sec,
        fade_in_sec,
        fade_out_sec,
        false,
        5,
        2,
    )
    .await
    {
        let _ = tokio::fs::remove_file(&out_wav).await;
        return Err(e.to_string());
    }
    Ok(out_wav.to_string_lossy().to_string())
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct ChapterItem {
    title: String,
    start_sec: f64,
    end_sec: f64,
}

#[tauri::command]
async fn detect_track_chapters(
    state: State<'_, AppState>,
    url: String,
) -> Result<Vec<ChapterItem>, String> {
    let ytdlp = crate::universal::ytdlp::ensure_ytdlp(&state.sc.http).await?;
    let mut cmd = tokio::process::Command::new(&ytdlp);
    #[cfg(target_os = "windows")]
    cmd.creation_flags(0x08000000);
    cmd.kill_on_drop(true);
    cmd.args(["--dump-single-json", "--no-playlist", "--no-warnings", "--skip-download", &url]);
    let out = cmd.output().await.map_err(|e| e.to_string())?;
    if !out.status.success() {
        return Ok(vec![]);
    }
    let json: serde_json::Value = serde_json::from_slice(&out.stdout).unwrap_or_default();
    let mut chapters = Vec::new();
    if let Some(arr) = json["chapters"].as_array() {
        for ch in arr {
            let title = ch["title"].as_str().unwrap_or("Chapter").trim().to_string();
            let s = ch["start_time"].as_f64().unwrap_or(0.0);
            let e = ch["end_time"].as_f64().unwrap_or(0.0);
            if e > s + 1.0 {
                chapters.push(ChapterItem { title, start_sec: s, end_sec: e });
            }
        }
    }
    Ok(chapters)
}

#[tauri::command]
async fn start_beam_server(
    state: State<'_, AppState>,
    paths: Vec<String>,
) -> Result<beam::BeamSessionInfo, String> {
    state.beam.start(paths).await
}

#[tauri::command]
async fn stop_beam_server(state: State<'_, AppState>) -> Result<(), String> {
    state.beam.stop().await;
    Ok(())
}

#[tauri::command]
async fn find_local_file_in_library(
    state: State<'_, AppState>,
    filename: String,
    size_bytes: u64,
) -> Result<Option<String>, String> {
    let dir = state.config.read().await.output_dir.clone();
    let target_name = filename.trim().to_lowercase();
    if target_name.is_empty() {
        return Ok(None);
    }
    tokio::task::spawn_blocking(move || {
        let root = PathBuf::from(&dir);
        let mut stack = vec![(root, 0usize)];
        while let Some((cur, depth)) = stack.pop() {
            let Ok(rd) = std::fs::read_dir(&cur) else { continue };
            for e in rd.flatten() {
                let p = e.path();
                if p.is_file() {
                    let name = e.file_name().to_string_lossy().to_lowercase();
                    if name == target_name {
                        let sz = e.metadata().map(|m| m.len()).unwrap_or(0);
                        if size_bytes == 0 || sz == size_bytes {
                            return Some(p.to_string_lossy().to_string());
                        }
                    }
                } else if p.is_dir() && depth < 3 {
                    stack.push((p, depth + 1));
                }
            }
        }
        None
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
async fn stage_dropped_local_file(request: tauri::ipc::Request<'_>) -> Result<String, String> {
    let raw_name = request
        .headers()
        .get("x-filename")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("dropped_audio.mp3");
    let decoded = url::form_urlencoded::parse(format!("n={}", raw_name.replace('+', "%2B")).as_bytes())
        .find(|(k, _)| k == "n")
        .map(|(_, v)| v.into_owned())
        .unwrap_or_else(|| raw_name.to_string());
    let path_obj = PathBuf::from(&decoded);
    let ext = path_obj
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("mp3")
        .to_ascii_lowercase();
    if !PLAYABLE_AUDIO_EXTS.contains(&ext.as_str()) {
        return Err(format!("Unsupported file type: .{}", ext));
    }
    let stem = path_obj
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("dropped_audio");
    let safe_stem: String = crate::soundcloud::api::sanitize_filename(stem).chars().take(60).collect();
    let bytes = match request.body() {
        tauri::ipc::InvokeBody::Raw(b) => b.as_slice(),
        _ => return Err("Expected raw file bytes".into()),
    };
    if bytes.is_empty() {
        return Err("Dropped file is empty".into());
    }
    if bytes.len() > 300 * 1024 * 1024 {
        return Err("File is over 300 MB — use 'Browse Local File…' for huge videos.".into());
    }
    let temp_dir = std::env::temp_dir().join("sounddrop_tmp");
    tokio::fs::create_dir_all(&temp_dir)
        .await
        .map_err(|e| e.to_string())?;
    let dest = temp_dir.join(format!("drop_{}_{}.{}", uuid::Uuid::new_v4().simple(), safe_stem, ext));
    tokio::fs::write(&dest, bytes)
        .await
        .map_err(|e| format!("Failed staging dropped file: {}", e))?;
    Ok(dest.to_string_lossy().to_string())
}

#[tauri::command]
async fn search_yt_sources(
    state: State<'_, AppState>,
    query: String,
) -> Result<Vec<crate::universal::ytdlp::YtMatchCandidate>, String> {
    Ok(crate::universal::ytdlp::search_ytmatch_candidates(&state.sc.http, &query).await)
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCheckResult {
    pub current_version: String,
    pub latest_version: String,
    pub update_available: bool,
    pub release_url: String,
    pub installer_url: Option<String>,
    pub release_notes: String,
}

pub fn parse_semver_tuple(v: &str) -> Option<(u32, u32, u32)> {
    let clean = v.trim().trim_start_matches(['v', 'V']);
    let core = clean.split(['-', '+']).next()?;
    let parts: Vec<&str> = core.split('.').collect();
    if parts.len() < 2 {
        return None;
    }
    let major = parts[0].parse::<u32>().ok()?;
    let minor = parts[1].parse::<u32>().ok()?;
    let patch = parts.get(2).and_then(|s| s.parse::<u32>().ok()).unwrap_or(0);
    Some((major, minor, patch))
}

pub fn is_newer_version(current: &str, latest: &str) -> bool {
    match (parse_semver_tuple(current), parse_semver_tuple(latest)) {
        (Some(c), Some(l)) => l > c,
        _ => false,
    }
}

#[tauri::command]
async fn check_app_update(state: State<'_, AppState>) -> Result<UpdateCheckResult, String> {
    let current = env!("CARGO_PKG_VERSION").to_string();
    let resp = state
        .sc
        .http
        .get("https://api.github.com/repos/TomsoNtm/phazmo-converter/releases/latest")
        .header("User-Agent", format!("Phazmo/{}", current))
        .header("Accept", "application/vnd.github+json")
        .timeout(std::time::Duration::from_secs(7))
        .send()
        .await
        .map_err(|e| format!("Update check failed: {}", e))?;

    if !resp.status().is_success() {
        return Err(format!("GitHub API returned HTTP {}", resp.status().as_u16()));
    }
    let json: serde_json::Value = resp
        .json()
        .await
        .map_err(|e| format!("Invalid GitHub release JSON: {}", e))?;

    let tag = json["tag_name"].as_str().unwrap_or("").trim().to_string();
    let latest_clean = tag.trim_start_matches(['v', 'V']).to_string();
    let release_url = json["html_url"]
        .as_str()
        .unwrap_or("https://github.com/TomsoNtm/phazmo-converter/releases/latest")
        .to_string();
    let installer_url = json["assets"].as_array().and_then(|arr| {
        arr.iter()
            .find(|a| {
                a["name"]
                    .as_str()
                    .map(|n| n.to_lowercase().ends_with("-setup.exe"))
                    .unwrap_or(false)
            })
            .and_then(|a| a["browser_download_url"].as_str().map(|s| s.to_string()))
    });

    let release_notes = json["body"].as_str().unwrap_or("").trim().to_string();

    Ok(UpdateCheckResult {
        update_available: is_newer_version(&current, &latest_clean),
        current_version: current,
        latest_version: if latest_clean.is_empty() { tag } else { latest_clean },
        release_url,
        installer_url,
        release_notes,
    })
}

#[tauri::command]
async fn open_external_url(app: tauri::AppHandle, url: String) -> Result<(), String> {
    if !url.starts_with("https://") && !url.starts_with("http://") {
        return Err("Invalid URL".into());
    }
    use tauri_plugin_opener::OpenerExt;
    app.opener()
        .open_url(&url, None::<&str>)
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn set_window_glass(window: tauri::WebviewWindow, enabled: bool) -> Result<bool, String> {
    #[cfg(target_os = "windows")]
    {
        if enabled {
            // Mica only works on Windows 11 (build >= 22000). On Windows 10, `apply_mica`
            // returns Err -> we return Ok(false) so the frontend switches to crisp solid mode!
            match window_vibrancy::apply_mica(&window, Some(true)) {
                Ok(_) => return Ok(true),
                Err(_) => {
                    let _ = window_vibrancy::clear_mica(&window);
                    return Ok(false);
                }
            }
        } else {
            let _ = window_vibrancy::clear_mica(&window);
            return Ok(false);
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (window, enabled);
        Ok(false)
    }
}

#[tauri::command]
async fn open_folder(path: String) -> Result<(), String> {
    let trimmed = path.trim();
    if trimmed.is_empty()
        || trimmed.contains('"')
        || trimmed.chars().any(|c| c.is_control())
    {
        return Err("Invalid folder path.".into());
    }
    let p = PathBuf::from(trimmed);
    if p.components()
        .any(|c| matches!(c, std::path::Component::ParentDir))
    {
        return Err("Parent directory traversal is not allowed.".into());
    }
    tokio::fs::create_dir_all(&p)
        .await
        .map_err(|e| e.to_string())?;
    let canonical = tokio::fs::canonicalize(&p)
        .await
        .map_err(|e| e.to_string())?;
    let meta = tokio::fs::metadata(&canonical)
        .await
        .map_err(|e| e.to_string())?;
    if !meta.is_dir() {
        return Err("Target path is not a directory.".into());
    }
    #[cfg(target_os = "windows")]
    {
        let raw_win = canonical.to_string_lossy();
        let win_arg = if let Some(unc) = raw_win.strip_prefix(r"\\?\UNC\") {
            format!(r"\\{}", unc)
        } else {
            raw_win.strip_prefix(r"\\?\").unwrap_or(&raw_win).to_string()
        };
        std::process::Command::new("explorer")
            .arg(&win_arg)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(not(target_os = "windows"))]
    {
        std::process::Command::new("xdg-open")
            .arg(&canonical)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct IdentifiedTrack {
    title: String,
    artist: String,
    album: Option<String>,
    year: Option<u32>,
    artwork_url: Option<String>,
    source: String,
}

#[tauri::command]
async fn export_library_playlist(
    dest_path: String,
    format: String,
    tracks: Vec<LibraryTrack>,
) -> Result<usize, String> {
    if tracks.is_empty() {
        return Err("No tracks to export.".into());
    }
    let out = PathBuf::from(dest_path.trim());
    let fmt = format.trim().to_lowercase();
    let count = tracks.len();

    let content = if fmt == "rekordbox" || out.extension().and_then(|e| e.to_str()).map(|e| e.eq_ignore_ascii_case("xml")).unwrap_or(false) {
        let esc_xml = |s: &str| {
            s.replace('&', "&amp;")
                .replace('"', "&quot;")
                .replace('<', "&lt;")
                .replace('>', "&gt;")
        };
        let mut xml = String::from("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n");
        xml.push_str("<DJ_PLAYLISTS Version=\"1.0.0\">\n");
        xml.push_str("  <PRODUCT Name=\"Phazmo\" Version=\"0.6.0\" Company=\"Phazmo\"/>\n");
        xml.push_str(&format!("  <COLLECTION Entries=\"{}\">\n", count));
        for (idx, tr) in tracks.iter().enumerate() {
            let tid = idx + 1;
            let norm_path = tr.path.replace('\\', "/");
            let encoded = url::Url::from_file_path(&tr.path)
                .map(|u| u.to_string().replace("file:///", "file://localhost/"))
                .unwrap_or_else(|_| format!("file://localhost/{}", norm_path));
            let bpm_attr = tr.bpm.map(|b| format!(" AverageBpm=\"{:.2}\"", b as f32)).unwrap_or_default();
            let key_attr = tr.initial_key.as_deref()
                .map(|k| k.split_whitespace().next().unwrap_or(k))
                .filter(|k| !k.is_empty())
                .map(|k| format!(" Tonality=\"{}\"", esc_xml(k)))
                .unwrap_or_default();
            xml.push_str(&format!(
                "    <TRACK TrackID=\"{}\" Name=\"{}\" Artist=\"{}\" TotalTime=\"{}\" Size=\"{}\"{}{} Location=\"{}\"/>\n",
                tid,
                esc_xml(&tr.title),
                esc_xml(&tr.artist),
                tr.duration_sec,
                tr.size_bytes,
                bpm_attr,
                key_attr,
                esc_xml(&encoded),
            ));
        }
        xml.push_str("  </COLLECTION>\n  <PLAYLISTS>\n    <NODE Type=\"0\" Name=\"ROOT\" Count=\"1\">\n");
        xml.push_str(&format!("      <NODE Name=\"Phazmo Crate\" Type=\"1\" KeyType=\"0\" Entries=\"{}\">\n", count));
        for idx in 0..count {
            xml.push_str(&format!("        <TRACK Key=\"{}\"/>\n", idx + 1));
        }
        xml.push_str("      </NODE>\n    </NODE>\n  </PLAYLISTS>\n</DJ_PLAYLISTS>\n");
        xml
    } else {
        let mut m3u = String::from("#EXTM3U\n");
        for tr in &tracks {
            let disp = if tr.artist.trim().is_empty() {
                tr.title.clone()
            } else {
                format!("{} - {}", tr.artist.trim(), tr.title.trim())
            };
            m3u.push_str(&format!("#EXTINF:{},{}\n{}\n", tr.duration_sec, disp, tr.path));
        }
        m3u
    };

    tokio::fs::write(&out, content.as_bytes())
        .await
        .map_err(|e| format!("Failed to write playlist: {}", e))?;
    Ok(count)
}

#[tauri::command]
async fn identify_audio_track(
    state: State<'_, AppState>,
    path: String,
) -> Result<IdentifiedTrack, String> {
    let p = PathBuf::from(&path);
    if !p.exists() || !p.is_file() {
        return Err("Audio file not found.".into());
    }
    let http = state.sc.http.clone();

    let p_meta = p.clone();
    let (dur_sec, raw_query) = tokio::task::spawn_blocking(move || {
        use lofty::prelude::*;
        use lofty::probe::Probe;
        let stem = p_meta.file_stem().and_then(|s| s.to_str()).unwrap_or("").to_string();
        let mut dur = 0u64;
        let mut q = stem.clone();
        if let Ok(tf) = Probe::open(&p_meta).and_then(|pr| pr.read()) {
            dur = tf.properties().duration().as_secs();
            if let Some(tag) = tf.primary_tag().or_else(|| tf.first_tag()) {
                let t = tag.title().map(|s| s.to_string()).unwrap_or_default();
                let a = tag.artist().map(|s| s.to_string()).unwrap_or_default();
                if !t.trim().is_empty() && !a.trim().is_empty() {
                    q = format!("{} {}", a.trim(), t.trim());
                } else if !t.trim().is_empty() {
                    q = t.trim().to_string();
                }
            }
        }
        (dur, q)
    })
    .await
    .map_err(|e| e.to_string())?;

    // Stage 1: Pure-Rust Chromaprint acoustic fingerprint -> AcoustID lookup
    if let Some(ff) = detect_ffmpeg().await.path {
        let p_fp = p.clone();
        let fp_res = tokio::task::spawn_blocking(move || -> Option<String> {
            use std::process::Command;
            #[cfg(target_os = "windows")]
            use std::os::windows::process::CommandExt;
            let mut cmd = Command::new(&ff);
            cmd.args([
                "-hide_banner", "-loglevel", "error", "-t", "60",
                "-i", &p_fp.to_string_lossy(),
                "-ac", "1", "-ar", "11025", "-f", "s16le", "pipe:1",
            ]);
            #[cfg(target_os = "windows")]
            cmd.creation_flags(0x08000000);
            let out = cmd.output().ok()?;
            if !out.status.success() || out.stdout.len() < 4096 {
                return None;
            }
            let samples: Vec<i16> = out
                .stdout
                .chunks_exact(2)
                .map(|c| i16::from_le_bytes([c[0], c[1]]))
                .collect();
            let cfg = rusty_chromaprint::Configuration::preset_test2();
            let mut printer = rusty_chromaprint::Fingerprinter::new(&cfg);
            printer.start(11025, 1).ok()?;
            printer.consume(&samples);
            printer.finish();
            let raw_fp = printer.fingerprint();
            if raw_fp.is_empty() {
                return None;
            }
            let compressed = rusty_chromaprint::FingerprintCompressor::from(&cfg).compress(raw_fp);
            let b64 = encode_base64(&compressed)
                .replace('+', "-")
                .replace('/', "_")
                .trim_end_matches('=')
                .to_string();
            Some(b64)
        })
        .await
        .ok()
        .flatten();

        if let Some(fp) = fp_res {
            let api_dur = dur_sec.max(30);
            let form = [
                ("client", "cSpUJKpD"),
                ("duration", &api_dur.to_string()),
                ("fingerprint", fp.as_str()),
                ("meta", "recordings releasegroups"),
            ];
            if let Ok(resp) = http
                .post("https://api.acoustid.org/v2/lookup")
                .form(&form)
                .timeout(std::time::Duration::from_secs(6))
                .send()
                .await
            {
                if let Ok(v) = resp.json::<serde_json::Value>().await {
                    if let Some(rec) = v["results"]
                        .as_array()
                        .and_then(|arr| {
                            arr.iter()
                                .filter(|r| {
                                    r["score"].as_f64().unwrap_or(0.0) >= 0.5
                                        && r["recordings"].as_array().is_some_and(|a| !a.is_empty())
                                })
                                .max_by(|a, b| {
                                    let score = |r: &serde_json::Value| r["score"].as_f64().unwrap_or(0.0);
                                    score(a).total_cmp(&score(b))
                                })
                        })
                        .and_then(|r| r["recordings"].as_array())
                        .and_then(|recs| recs.first())
                    {
                        let title = rec["title"].as_str().unwrap_or("").trim().to_string();
                        let artist = rec["artists"]
                            .as_array()
                            .map(|a| {
                                a.iter()
                                    .filter_map(|x| x["name"].as_str())
                                    .collect::<Vec<_>>()
                                    .join(", ")
                            })
                            .unwrap_or_default();
                        let rg = rec["releasegroups"].as_array().and_then(|a| a.first());
                        let album = rg.and_then(|g| g["title"].as_str()).map(|s| s.to_string());
                        let rg_id = rg.and_then(|g| g["id"].as_str());
                        let artwork_url = rg_id.map(|id| {
                            format!("https://coverartarchive.org/release-group/{}/front-500", id)
                        });
                        if !title.is_empty() && !artist.is_empty() {
                            return Ok(IdentifiedTrack {
                                title,
                                artist,
                                album,
                                year: None,
                                artwork_url,
                                source: "AcoustID Fingerprint".into(),
                            });
                        }
                    }
                }
            }
        }
    }

    // Stage 2: Clean metadata & duration-verified iTunes Search fallback (zero-key, Hi-Res 600px artwork)
    let clean_q = raw_query
        .replace('_', " ")
        .replace('-', " ")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    if clean_q.len() < 2 {
        return Err("Could not identify track acoustically or from filename.".into());
    }
    let resp = http
        .get("https://itunes.apple.com/search")
        .query(&[("term", clean_q.as_str()), ("media", "music"), ("entity", "song"), ("limit", "6")])
        .timeout(std::time::Duration::from_secs(7))
        .send()
        .await
        .map_err(|e| format!("Auto-ID lookup failed: {}", e))?;
    let json: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
    let results = json["results"].as_array().ok_or("No matches found.")?;
    // A text search always returns something, so reject songs whose length clearly differs.
    let duration_diff = |r: &serde_json::Value| {
        let r_dur = r["trackTimeMillis"].as_u64().unwrap_or(0) / 1000;
        if dur_sec > 0 && r_dur > 0 { r_dur.abs_diff(dur_sec) } else { 0 }
    };
    let best = results
        .iter()
        .filter(|r| duration_diff(r) <= 10)
        .min_by_key(|r| duration_diff(r))
        .ok_or("No matching track found.")?;

    let title = best["trackName"].as_str().unwrap_or("").trim().to_string();
    let artist = best["artistName"].as_str().unwrap_or("").trim().to_string();
    if title.is_empty() {
        return Err("No matching track found.".into());
    }
    let album = best["collectionName"].as_str().map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
    let year = best["releaseDate"]
        .as_str()
        .and_then(|d| d.get(0..4))
        .and_then(|y| y.parse::<u32>().ok());
    let artwork_url = best["artworkUrl100"]
        .as_str()
        .map(|u| u.replace("100x100bb", "600x600bb"));

    Ok(IdentifiedTrack {
        title,
        artist,
        album,
        year,
        artwork_url,
        source: "Smart Catalog Match".into(),
    })
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let cfg = load_config();
    let sc = Arc::new(SoundCloudClient::new(
        cfg.cached_client_id.clone(),
        cfg.oauth_token.clone(),
    ));
    let archive = Arc::new(RwLock::new(DuplicateArchive::load()));
    let daemon = Arc::new(WarmYtDlpDaemon::new());
    let daemon_prewarm = daemon.clone();
    let http_prewarm = sc.http.clone();
    let state = AppState {
        sc,
        daemon,
        config: Arc::new(RwLock::new(cfg)),
        archive,
        active_cancel_flags: Arc::new(tokio::sync::Mutex::new(Vec::new())),
        tray_notified: Arc::new(AtomicBool::new(false)),
        library_cache: Arc::new(RwLock::new(HashMap::new())),
        beam: Arc::new(beam::BeamServerState::new()),
        in_flight_cache: InFlightMap::default(),
    };

    // Log any unexpected Rust panic to %APPDATA%\SoundDrop\crash.log instead of dying silently
    std::panic::set_hook(Box::new(|info| {
        if let Some(dir) = dirs::config_dir() {
            let log_dir = dir.join("SoundDrop");
            let _ = std::fs::create_dir_all(&log_dir);
            let msg = format!("[Phazmo Panic] {}\n", info);
            let _ = std::fs::OpenOptions::new()
                .create(true)
                .append(true)
                .open(log_dir.join("crash.log"))
                .and_then(|mut f| std::io::Write::write_all(&mut f, msg.as_bytes()));
        }
    }));

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            // Prune temp audio cache off the main thread so window startup is instant
            tauri::async_runtime::spawn_blocking(|| {
                prune_audio_cache_lru(&std::env::temp_dir().join("sounddrop_tmp"));
            });
            // Use native Windows 11 Mica backdrop only when enabled in config (auto-falls back
            // cleanly on Windows 10 where Mica is unsupported).
            #[cfg(target_os = "windows")]
            if let Some(window) = app.get_webview_window("main") {
                let glass_on = app
                    .state::<AppState>()
                    .config
                    .try_read()
                    .map(|c| c.window_glass)
                    .unwrap_or(true);
                if glass_on {
                    let _ = window_vibrancy::apply_mica(&window, Some(true));
                }
            }

            // Native System Tray icon: Close (×) hides to tray so downloads keep running;
            // left-click restores window, right-click menu offers Open / Quit Phazmo.
            {
                use tauri::menu::{Menu, MenuItem};
                use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
                let open_item = MenuItem::with_id(app, "tray_open", "Open Phazmo", true, None::<&str>)?;
                let quit_item = MenuItem::with_id(app, "tray_quit", "Quit Phazmo", true, None::<&str>)?;
                let tray_menu = Menu::with_items(app, &[&open_item, &quit_item])?;

                let mut tray_builder = TrayIconBuilder::with_id("phazmo-tray")
                    .tooltip("Phazmo")
                    .menu(&tray_menu)
                    .show_menu_on_left_click(false)
                    .on_menu_event(|app, event| match event.id.as_ref() {
                        "tray_open" => {
                            if let Some(w) = app.get_webview_window("main") {
                                let _ = w.unminimize();
                                let _ = w.show();
                                let _ = w.set_focus();
                            }
                        }
                        "tray_quit" => {
                            let app_c = app.clone();
                            tauri::async_runtime::spawn(async move {
                                let st = app_c.state::<AppState>();
                                {
                                    let mut flags = st.active_cancel_flags.lock().await;
                                    for f in flags.drain(..) {
                                        f.store(true, Ordering::Relaxed);
                                    }
                                }
                                st.daemon.shutdown().await;
                                app_c.exit(0);
                            });
                        }
                        _ => {}
                    })
                    .on_tray_icon_event(|tray, event| {
                        if let TrayIconEvent::Click {
                            button: MouseButton::Left,
                            button_state: MouseButtonState::Up,
                            ..
                        } = event
                        {
                            let app = tray.app_handle();
                            if let Some(w) = app.get_webview_window("main") {
                                let _ = w.unminimize();
                                let _ = w.show();
                                let _ = w.set_focus();
                            }
                        }
                    });
                if let Some(icon) = app.default_window_icon().cloned() {
                    tray_builder = tray_builder.icon(icon);
                }
                let _ = tray_builder.build(app)?;
            }

            // Pre-warm Arch 5 yt_dlp daemon silently in background (auto-bootstraps embedded Python once if needed)
            tauri::async_runtime::spawn(async move {
                daemon_prewarm.ensure_ready_background(http_prewarm).await;
            });

            // Lightweight background folder watcher: runs directory scan in spawn_blocking
            // and pauses completely while the window is hidden in System Tray (0% CPU/I/O).
            let handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                let mut last_sig: Vec<(String, u64, u64)> = Vec::new();
                let mut first = true;
                loop {
                    tokio::time::sleep(std::time::Duration::from_millis(1500)).await;
                    let is_visible = handle
                        .get_webview_window("main")
                        .and_then(|w| w.is_visible().ok())
                        .unwrap_or(false);
                    if !is_visible {
                        continue;
                    }
                    let dir = {
                        let st = handle.state::<AppState>();
                        let guard = st.config.read().await;
                        guard.output_dir.clone()
                    };
                    let sig = tokio::task::spawn_blocking(move || {
                        let mut sig = Vec::new();
                        if let Ok(entries) = std::fs::read_dir(&dir) {
                            for entry in entries.flatten() {
                                let p = entry.path();
                                let ext = path_ext_lower(&p);
                                if !matches!(ext.as_str(), "m4a" | "mp3" | "flac" | "opus" | "wav" | "ogg") {
                                    continue;
                                }
                                if let Ok(meta) = entry.metadata() {
                                    let mtime = meta
                                        .modified()
                                        .ok()
                                        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                                        .map(|d| d.as_secs())
                                        .unwrap_or(0);
                                    sig.push((
                                        entry.file_name().to_string_lossy().to_string(),
                                        meta.len(),
                                        mtime,
                                    ));
                                }
                            }
                        }
                        sig.sort();
                        sig
                    })
                    .await
                    .unwrap_or_default();
                    if !first && sig != last_sig {
                        let _ = handle.emit("library-changed", ());
                    }
                    last_sig = sig;
                    first = false;
                }
            });
            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                let st = window.app_handle().state::<AppState>();
                let minimize_to_tray = st
                    .config
                    .try_read()
                    .map(|c| c.minimize_to_tray)
                    .unwrap_or(true);
                if minimize_to_tray {
                    api.prevent_close();
                    let _ = window.hide();
                    #[cfg(target_os = "windows")]
                    if !st.tray_notified.swap(true, Ordering::Relaxed) {
                        show_tray_background_notification();
                    }
                } else {
                    let daemon = st.daemon.clone();
                    tauri::async_runtime::spawn(async move {
                        daemon.shutdown().await;
                    });
                }
            }
        })
        .manage(state)
        .invoke_handler(tauri::generate_handler![
            detect_installed_browsers,
            get_config,
            update_config,
            check_ffmpeg,
            install_ffmpeg,
            resolve_url,
            start_download,
            cancel_downloads,
            clear_duplicate_archive,
            fetch_waveform,
            compute_waveform_peaks,
            load_audio_preview,
            discard_preview_cache,
            read_clipboard,
            list_library,
            read_local_audio,
            reveal_in_explorer,
            resolve_local_file,
            delete_library_file,
            analyze_audio_quality,
            read_local_image_data_url,
            get_core_dependencies,
            update_ytdlp_now,
            set_window_glass,
            read_file_tags,
            save_file_tags,
            trim_local_file,
            normalize_local_file,
            start_file_drag,
            batch_tags_from_filename,
            batch_rename_from_tags,
            batch_set_common_tags,
            batch_clean_titles,
            search_yt_sources,
            analyze_bpm_key,
            export_library_playlist,
            identify_audio_track,
            export_drag_slice,
            detect_track_chapters,
            start_beam_server,
            stop_beam_server,
            stage_dropped_local_file,
            find_local_file_in_library,
            check_app_update,
            open_external_url,
            open_folder,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Phazmo");
}
