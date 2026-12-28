use crate::downloader::control::{KeepAwake, QueueControl};
use crate::downloader::ffmpeg::{detect_ffmpeg, effective_trim, process_audio};
use crate::downloader::hls::{download_hls, download_progressive};
use crate::downloader::metadata::{fetch_artwork_bytes, write_metadata};
use crate::downloader::workfiles::{publish, remove_leftovers, work_path, InUse};
use crate::models::{
    AudioFormat, DownloadBatchRequest, DownloadProgressEvent, DownloadTrackRequest, EncodingSpeed,
    StreamCodec, StreamProtocol,
};
use crate::soundcloud::api::{sanitize_filename, SoundCloudClient};
use crate::storage::dedup::DuplicateArchive;
use crate::trace;
use crate::universal::daemon::{WarmYtDlpDaemon, NEEDS_FULL_PROFILE};
use crate::universal::arch6::{AGE_RESTRICTED, TRY_LATER};
use crate::universal::matches::{self, SourceMatch};
use crate::universal::ytdlp::{download_with_ytdlp, resolve_ytmatch_url};
use serde_json::json;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Instant;
use tokio::sync::{OwnedSemaphorePermit, RwLock, Semaphore};

pub async fn run_download_batch<F>(
    sc: Arc<SoundCloudClient>,
    daemon: Arc<WarmYtDlpDaemon>,
    archive: Arc<RwLock<DuplicateArchive>>,
    control: Arc<QueueControl>,
    cancel_flags: Vec<Arc<AtomicBool>>, // one per track, in request order
    mut req: DownloadBatchRequest,
    emit: F,
) -> Result<(), String>
where
    F: Fn(DownloadProgressEvent) + Send + Sync + 'static,
{
    let ffmpeg_status = detect_ffmpeg().await;
    let ffmpeg_path = ffmpeg_status
        .path
        .ok_or_else(|| "FFmpeg is not installed. Install it from the bar at the top.".to_string())?;

    let mut target_dir = PathBuf::from(&req.output_dir);
    if req.create_playlist_subfolder {
        if let Some(ref pl_title) = req.playlist_title {
            let trimmed = pl_title.trim();
            if !trimmed.is_empty() {
                target_dir = target_dir.join(sanitize_filename(trimmed));
            }
        }
    }
    tokio::fs::create_dir_all(&target_dir)
        .await
        .map_err(|e| format!("Could not create the output folder: {}", e))?;

    let dir = target_dir.clone();
    let _ = tokio::task::spawn_blocking(move || remove_leftovers(&dir)).await;

    let concurrency = req.concurrency.clamp(1, 6);
    let logical_cpus = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(4);
    let cpu_max_permits = compute_cpu_permits(req.encoding_speed, logical_cpus);
    let tracks = std::mem::take(&mut req.tracks);
    let track_count = tracks.len();
    // Decoupled Producer-Consumer pools:
    // - dl_sem controls concurrent network I/O (releases immediately after download so network never waits for FFmpeg!)
    // - cpu_sem scales dynamically with the user's EncodingSpeed profile and physical core count
    // - raw_sem limits downloaded files that wait for FFmpeg, so a slow PC does not fill the temp folder
    let dl_sem = Arc::new(Semaphore::new(concurrency));
    let raw_sem = Arc::new(Semaphore::new(MAX_WAITING_RAW + concurrency));
    let shared = shared_sources(&tracks);
    let batch = Arc::new(Batch {
        shared,
        sc,
        daemon,
        control: control.clone(),
        ffmpeg_path,
        target_dir,
        cpu_sem: Semaphore::new(cpu_max_permits),
        cpu_max_permits,
        reserved_paths: std::sync::Mutex::new(std::collections::HashSet::new()),
        reserved_bytes: AtomicU64::new(0),
        req,
        emit,
    });
    let archive_dirty = Arc::new(AtomicBool::new(false));
    let completed_count = Arc::new(AtomicUsize::new(0));
    let _awake = KeepAwake::new(control.clone());

    let mut round: Vec<Arc<Job>> = tracks
        .into_iter()
        .enumerate()
        .map(|(idx, mut item)| {
            Arc::new(Job {
                idx,
                id: item.job_id.take().unwrap_or_else(|| uuid::Uuid::new_v4().to_string()),
                cancel: cancel_flags.get(idx).cloned().unwrap_or_default(),
                item,
                source: Default::default(),
            })
        })
        .collect();

    // Second round: tracks that failed for a passing reason get one more chance after a break
    for last_round in [track_count == 1, true] {
        let mut handles = Vec::new();
        for job in round {
            batch.report(&job, "queued", None, None);
            // Wait for a free slot, then check again: Pause may have come in the meantime
            let permits = loop {
                control.wait_ready(&job.cancel).await;
                if job.cancel.load(Ordering::Relaxed) {
                    break None;
                }
                let raw = raw_sem.clone().acquire_owned().await.unwrap();
                let dl = dl_sem.clone().acquire_owned().await.unwrap();
                let cancelled = job.cancel.load(Ordering::Relaxed);
                if cancelled || (control.is_ready() && !batch.hold_if_no_space(&job.item)) {
                    break Some((raw, dl)).filter(|_| !cancelled);
                }
            };
            let Some((raw_permit, dl_permit)) = permits else {
                batch.report(&job, "cancelled", None, None);
                continue;
            };

            let (batch, archive) = (batch.clone(), archive.clone());
            let (archive_dirty, completed_count) = (archive_dirty.clone(), completed_count.clone());
            let (raw_sem, dl_sem) = (raw_sem.clone(), dl_sem.clone());
            handles.push(tokio::spawn(async move {
                let mut permits = (raw_permit, dl_permit);
                let res = loop {
                    let started = Instant::now();
                    let _space = SpaceReservation::new(&batch, &job.item);
                    let res = trace::JOB
                        .scope(job.id.clone(), process_single_track(&batch, &job, permits.0, permits.1))
                        .await;
                    drop(_space);
                    trace::event("track", json!({
                        "job": job.id, "n": job.idx, "artist": job.item.track.artist, "title": job.item.track.title,
                        "total_ms": trace::ms(started), "error": res.as_ref().err(),
                    }));
                    let Err(err) = &res else { break res };
                    if job.cancel.load(Ordering::Relaxed) || !batch.hold_after_error(err, &job.item).await {
                        break res;
                    }
                    // Not the track's fault: wait for the connection or free space and repeat it
                    batch.report(&job, "queued", None, None);
                    batch.control.wait_ready(&job.cancel).await;
                    permits = (raw_sem.clone().acquire_owned().await.unwrap(), dl_sem.clone().acquire_owned().await.unwrap());
                };

                match res {
                    Ok(out_path) => {
                        let snapshot_to_flush = {
                            let mut guard = archive.write().await;
                            guard.record_download(job.item.track.id, &job.item.track.artist, &job.item.track.title);
                            guard.reload_if_unread();
                            archive_dirty.store(true, Ordering::Relaxed);
                            let done_n = completed_count.fetch_add(1, Ordering::Relaxed) + 1;
                            (done_n % 25 == 0).then(|| guard.clone())
                        };
                        if let Some(snap) = snapshot_to_flush {
                            let _ = tokio::task::spawn_blocking(move || {
                                let _ = snap.save();
                            })
                            .await;
                        }
                        batch.report(&job, "done", Some(out_path.to_string_lossy().to_string()), None);
                        None
                    }
                    Err(_) if job.cancel.load(Ordering::Relaxed) => {
                        batch.report(&job, "cancelled", None, None);
                        None
                    }
                    Err(err) if !last_round && is_transient(&err) => {
                        batch.report(&job, "retry", None, Some(err));
                        Some(job)
                    }
                    Err(err) => {
                        batch.report(&job, "error", None, Some(err));
                        None
                    }
                }
            }));
        }

        round = Vec::new();
        for h in handles {
            round.extend(h.await.ok().flatten());
        }
        if round.is_empty() {
            break;
        }
        let rest = Instant::now();
        while rest.elapsed().as_secs() < RETRY_BREAK_SECS && round.iter().any(|j| !j.cancel.load(Ordering::Relaxed)) {
            tokio::time::sleep(std::time::Duration::from_millis(250)).await;
        }
    }

    if !batch.shared.is_empty() {
        // A long set may be larger than the whole cache is allowed to be
        drop(batch);
        let _ = tokio::task::spawn_blocking(|| crate::prune_audio_cache_lru(&std::env::temp_dir().join("sounddrop_tmp"))).await;
    }

    let sizes = control.sizes.lock().unwrap_or_else(|e| e.into_inner()).clone();
    let archive_snap = if archive_dirty.load(Ordering::Relaxed) { Some(archive.read().await.clone()) } else { None };
    let _ = tokio::task::spawn_blocking(move || {
        sizes.save();
        if let Some(snap) = archive_snap {
            let _ = snap.save();
        }
    })
    .await;

    Ok(())
}

/// Downloaded files that may wait for FFmpeg. A normal playlist stays below 140 (measured), so this
/// only slows down PCs that cannot keep up.
const MAX_WAITING_RAW: usize = 150;
/// Break before the second round, so a service that is refusing right now is left alone.
const RETRY_BREAK_SECS: u64 = 60;

struct Job {
    idx: usize,
    id: String,
    item: DownloadTrackRequest,
    cancel: Arc<AtomicBool>,
    /// Recording chosen for a track that had to be matched.
    source: std::sync::Mutex<Option<SourceMatch>>,
}

/// One recording that several items of a batch are cut from: a DJ set or an album in one video.
/// The first item downloads it, the others wait and use the same file.
struct SharedSource {
    state: tokio::sync::Mutex<SharedState>,
    /// Keeps the file through the whole batch, whatever its size and age.
    _keep: InUse,
}

#[derive(Default)]
struct SharedState {
    is_ready: bool,
    failed: Option<(Instant, String)>,
}

impl SharedState {
    /// The others would only run into the same error again; the next round tries afresh.
    fn recent_error(&self) -> Option<String> {
        self.failed.as_ref().filter(|(at, _)| at.elapsed().as_secs() < 10).map(|(_, err)| err.clone())
    }
}

fn shared_sources(tracks: &[DownloadTrackRequest]) -> std::collections::HashMap<u64, SharedSource> {
    let mut uses = std::collections::HashMap::<u64, usize>::new();
    for t in tracks.iter().filter(|t| !t.track.best_stream.as_ref().is_some_and(|s| s.url.starts_with("local::"))) {
        *uses.entry(t.track.id).or_default() += 1;
    }
    uses.into_iter()
        .filter(|(_, n)| *n > 1)
        .map(|(id, _)| (id, SharedSource { state: Default::default(), _keep: InUse::new(&crate::preview_cache_path(id)) }))
        .collect()
}

/// Everything the tracks of one batch share.
struct Batch<F> {
    /// By track id.
    shared: std::collections::HashMap<u64, SharedSource>,
    sc: Arc<SoundCloudClient>,
    daemon: Arc<WarmYtDlpDaemon>,
    control: Arc<QueueControl>,
    ffmpeg_path: String,
    target_dir: PathBuf,
    cpu_sem: Semaphore,
    cpu_max_permits: usize,
    reserved_paths: std::sync::Mutex<std::collections::HashSet<String>>,
    /// Expected size of the files being made right now.
    reserved_bytes: AtomicU64,
    /// Settings of the batch; its track list was moved out.
    req: DownloadBatchRequest,
    emit: F,
}

impl<F: Fn(DownloadProgressEvent)> Batch<F> {
    fn report(&self, job: &Job, stage: &str, output_path: Option<String>, error: Option<String>) {
        let progress = match stage {
            "converting" => 85.0,
            "tagging" => 94.0,
            "done" => 100.0,
            _ => 0.0,
        };
        self.report_progress(job, stage, progress, 0.0, output_path, error);
    }

    fn report_progress(&self, job: &Job, stage: &str, progress: f32, speed_mbps: f32, output_path: Option<String>, error: Option<String>) {
        (self.emit)(DownloadProgressEvent {
            job_id: job.id.clone(),
            track_id: job.item.track.id,
            title: job.item.track.title.clone(),
            artist: job.item.track.artist.clone(),
            stage: stage.into(),
            progress,
            speed_mbps,
            output_path,
            error,
            source: (stage == "done").then(|| job.source.lock().unwrap_or_else(|e| e.into_inner()).clone()).flatten(),
        });
    }

    /// Size the finished file will probably have, with room for a track that is above the average.
    fn expected_bytes(&self, item: &DownloadTrackRequest) -> u64 {
        let total = item.track.duration_ms as f64 / 1000.0;
        let seconds = (item.trim_end_sec.unwrap_or(total) - item.trim_start_sec.unwrap_or(0.0)).max(0.0);
        let per_sec = self.control.sizes.lock().unwrap_or_else(|e| e.into_inner()).bytes_per_sec(
            &self.req.format,
            &self.req.quality,
            self.req.normalize_audio,
            self.req.flac_compression.unwrap_or(5),
        );
        (seconds * per_sec * 1.2) as u64
    }

    fn hold_if_no_space(&self, item: &DownloadTrackRequest) -> bool {
        let needed = self.reserved_bytes.load(Ordering::Relaxed) + self.expected_bytes(item);
        self.control.hold_if_disk_full(&self.target_dir, needed) || self.control.hold_if_disk_full(&std::env::temp_dir(), 0)
    }

    /// True when the queue now waits for the connection or free space and the track should be repeated.
    async fn hold_after_error(&self, err: &str, item: &DownloadTrackRequest) -> bool {
        if is_video_unavailable(err) {
            return false;
        }
        if is_disk_full(err) {
            // The drive said no although the numbers looked fine: ask for more room than before
            return self.hold_if_no_space(item);
        }
        self.control.hold_if_offline(&self.sc.http).await
    }
}

struct SpaceReservation<'a, F> {
    batch: &'a Batch<F>,
    bytes: u64,
}

impl<'a, F: Fn(DownloadProgressEvent)> SpaceReservation<'a, F> {
    fn new(batch: &'a Batch<F>, item: &DownloadTrackRequest) -> Self {
        let bytes = batch.expected_bytes(item);
        batch.reserved_bytes.fetch_add(bytes, Ordering::Relaxed);
        Self { batch, bytes }
    }
}

impl<F> Drop for SpaceReservation<'_, F> {
    fn drop(&mut self) {
        self.batch.reserved_bytes.fetch_sub(self.bytes, Ordering::Relaxed);
    }
}

fn is_disk_full(err: &str) -> bool {
    let err = err.to_lowercase();
    ["os error 112", "no space left", "not enough space", "disk full"].iter().any(|s| err.contains(s))
}

/// Errors that often go away on their own: a broken connection, a time limit, a refusal by the service.
fn is_transient(err: &str) -> bool {
    if is_video_unavailable(err) {
        return false;
    }
    let err = err.to_lowercase();
    [
        "timed out", "timeout", "connection", "network error", "error sending request", "error decoding", "not a bot",
        "403", "429", "500", "502", "503", "504", "forbidden", "too many requests", "unavailable", "incomplete",
        "stalled", "reset", "did not answer", TRY_LATER,
    ]
    .iter()
    .any(|s| err.contains(s))
}

/// Sniff the real container/codec from the first 12 bytes of a downloaded temp file so
/// YouTube WebM/Opus (itag 251) -> OPUS and M4A/AAC (itag 140) -> M4A hit true 0.08s
/// lossless `-c:a copy` Smart Remux instead of unnecessarily re-encoding with libopus/aac!
pub(crate) fn detect_downloaded_codec(path: &Path, fallback: StreamCodec) -> StreamCodec {
    use std::io::Read;
    let mut head = [0u8; 12];
    if let Ok(mut f) = std::fs::File::open(path) {
        if let Ok(n) = f.read(&mut head) {
            if n >= 4 {
                // WebM / Matroska (EBML header: 1A 45 DF A3) or Ogg (OggS) -> YouTube itag 251 Opus
                if head[0..4] == [0x1A, 0x45, 0xDF, 0xA3] || &head[0..4] == b"OggS" {
                    return StreamCodec::Opus;
                }
                // MP4 / M4A (ftyp box at bytes 4..8) -> YouTube itag 140 AAC
                if n >= 8 && &head[4..8] == b"ftyp" {
                    return StreamCodec::Aac;
                }
                // MP3 (ID3 tag or valid MPEG Layer III sync word — excludes ADTS AAC where layer bits == 00)
                if &head[0..3] == b"ID3"
                    || (head[0] == 0xFF
                        && (head[1] & 0xE0) == 0xE0
                        && (head[1] & 0x18) != 0x08
                        && (head[1] & 0x06) == 0x02)
                {
                    return StreamCodec::Mp3;
                }
            }
        }
    }
    fallback
}

/// Fetch synced `.lrc` lyrics (falling back to plain lyrics) from the free public LRCLIB API.
/// Runs concurrently with audio download/conversion so it adds ~0 ms latency and fails silently.
async fn fetch_lrclib_lyrics(
    http: &reqwest::Client,
    artist: &str,
    title: &str,
    duration_sec: u64,
) -> Option<String> {
    let a = artist.trim();
    let t = title.trim();
    if a.is_empty() || t.is_empty() || a.eq_ignore_ascii_case("unknown artist") || a.eq_ignore_ascii_case("local file") {
        return None;
    }
    let mut query: Vec<(&str, String)> = vec![
        ("artist_name", a.to_string()),
        ("track_name", t.to_string()),
    ];
    if duration_sec > 5 {
        query.push(("duration", duration_sec.to_string()));
    }
    let resp = http
        .get("https://lrclib.net/api/get")
        .query(&query)
        .header("User-Agent", concat!("Phazmo/", env!("CARGO_PKG_VERSION"), " (https://github.com/TomsoNtm/phazmo-converter)"))
        .timeout(std::time::Duration::from_secs(5))
        .send()
        .await
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let json: serde_json::Value = resp.json().await.ok()?;
    json["syncedLyrics"]
        .as_str()
        .or_else(|| json["plainLyrics"].as_str())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

/// Query SponsorBlock public API for `music_offtopic` segments (YouTube talking intros/outros).
/// Runs concurrently with audio download (~0 ms extra latency) and fails silently on 404/network errors.
async fn fetch_sponsorblock_trim(
    http: &reqwest::Client,
    video_id: &str,
    duration_sec: f64,
) -> (Option<f64>, Option<f64>) {
    let url = format!(
        "https://sponsor.ajay.app/api/skipSegments?videoID={}&category=music_offtopic",
        video_id
    );
    let resp = match http
        .get(&url)
        .header("User-Agent", concat!("Phazmo/", env!("CARGO_PKG_VERSION"), " (https://github.com/TomsoNtm/phazmo-converter)"))
        .timeout(std::time::Duration::from_millis(2500))
        .send()
        .await
    {
        Ok(r) if r.status().is_success() => r,
        _ => return (None, None),
    };
    let Ok(arr) = resp.json::<Vec<serde_json::Value>>().await else {
        return (None, None);
    };
    let mut trim_start: Option<f64> = None;
    let mut trim_end: Option<f64> = None;
    for item in arr {
        let Some(seg) = item["segment"].as_array() else { continue };
        let (Some(s), Some(e)) = (seg.first().and_then(|v| v.as_f64()), seg.get(1).and_then(|v| v.as_f64())) else {
            continue;
        };
        if e <= s + 1.0 {
            continue;
        }
        // Intro segment starting near 0s
        if s <= 2.5 && (duration_sec <= 0.0 || e < duration_sec * 0.45) {
            trim_start = Some(trim_start.map_or(e, |cur| cur.max(e)));
        }
        // Outro segment ending near track end
        if duration_sec > 20.0 && e >= duration_sec - 3.5 && s > duration_sec * 0.55 {
            trim_end = Some(trim_end.map_or(s, |cur| cur.min(s)));
        }
    }
    (trim_start, trim_end)
}

async fn process_single_track<F>(
    batch: &Arc<Batch<F>>,
    job: &Arc<Job>,
    raw_permit: OwnedSemaphorePermit,
    dl_permit: OwnedSemaphorePermit,
) -> Result<PathBuf, String>
where
    F: Fn(DownloadProgressEvent) + Send + Sync + 'static,
{
    let Job { item, cancel, .. } = &**job;
    let Batch { sc, daemon, req, .. } = &**batch;
    let track = &item.track;
    let mut candidates = Vec::new();
    if let Some(ref best) = track.best_stream {
        candidates.push(best);
    }
    for s in &track.streams {
        if !candidates.iter().any(|c| c.url == s.url) {
            candidates.push(s);
        }
    }
    if candidates.is_empty() {
        return Err("No audio stream available for this track".to_string());
    }

    // Start fetching cover artwork in parallel with audio download!
    let art_future = async {
        if req.embed_artwork {
            fetch_artwork_bytes(&sc.http, track).await
        } else {
            None
        }
    };

    let local_source_path = candidates
        .first()
        .and_then(|c| c.url.strip_prefix("local::"))
        .map(PathBuf::from);
    let is_local = local_source_path.is_some();

    let temp_dir = std::env::temp_dir().join("sounddrop_tmp");
    tokio::fs::create_dir_all(&temp_dir)
        .await
        .map_err(|e| e.to_string())?;
    let cached_raw = crate::preview_cache_path(track.id);
    let mut shared = match batch.shared.get(&track.id) {
        Some(source) => Some(source.state.lock().await),
        None => None,
    };
    if cancel.load(Ordering::Relaxed) {
        return Err("Cancelled".into());
    }
    if let Some(err) = shared.as_ref().and_then(|s| s.recent_error()) {
        return Err(err);
    }
    let cache_fresh = cached_raw.exists()
        && (shared.as_ref().is_some_and(|s| s.is_ready) || std::fs::metadata(&cached_raw)
            .and_then(|m| m.modified())
            .ok()
            .and_then(|t| t.elapsed().ok())
            .map(|age| age.as_secs() < 7200)
            .unwrap_or(false));
    // A song without a known length has to be marked for checking, which needs its match
    let is_match_forgotten = candidates[0]
        .url
        .strip_prefix("ytmatch::")
        .is_some_and(|spec| spec.ends_with("|||") && matches::lookup(spec).is_none());
    let mut using_cache = !is_local && cache_fresh && !is_match_forgotten;
    if using_cache {
        // Nothing to download, so the parts can be cut side by side
        if let Some(mut s) = shared.take() {
            s.is_ready = true;
        }
    }
    let mut temp_input = if let Some(ref lp) = local_source_path {
        lp.clone()
    } else if using_cache {
        cached_raw.clone()
    } else {
        temp_dir.join(format!("{}.raw", uuid::Uuid::new_v4()))
    };

    // The temp folder is cleaned after 30 minutes; a file waiting for FFmpeg must survive that
    let mut _raw_in_use = InUse::new(&temp_input);

    let is_ytdlp = !is_local
        && candidates
            .first()
            .map(|c| c.url.starts_with("ytdlp::") || c.url.starts_with("ytmatch::"))
            .unwrap_or(false);

    // Optional synced lyrics (.lrc via LRCLIB) fetched concurrently so it adds ~0 ms latency
    let lyrics_handle = if req.download_lyrics && !is_local {
        let http_lrc = sc.http.clone();
        let lrc_artist = track.artist.clone();
        let lrc_title = track.title.clone();
        let lrc_dur = (track.duration_ms as f64 / 1000.0).round() as u64;
        Some(tokio::spawn(async move {
            fetch_lrclib_lyrics(&http_lrc, &lrc_artist, &lrc_title, lrc_dur).await
        }))
    } else {
        None
    };

    let mut sb_trim: (Option<f64>, Option<f64>) = (None, None);
    let user_has_manual_trim = effective_trim(item.trim_start_sec, item.trim_end_sec) != (None, None);

    let (dl_res, artwork_bytes, source_codec): (Result<(), String>, Option<Vec<u8>>, StreamCodec) =
        if let Some(ref lp) = local_source_path {
            let lp_clone = lp.clone();
            let local_art = if req.embed_artwork {
                tokio::task::spawn_blocking(move || {
                    use lofty::prelude::*;
                    use lofty::probe::Probe;
                    Probe::open(&lp_clone)
                        .ok()
                        .and_then(|p| p.read().ok())
                        .and_then(|t| {
                            t.primary_tag()
                                .or_else(|| t.first_tag())
                                .and_then(|tag| tag.pictures().first())
                                .map(|pic| pic.data().to_vec())
                        })
                })
                .await
                .ok()
                .flatten()
            } else {
                None
            };
            let codec = candidates
                .first()
                .map(|c| c.codec.clone())
                .unwrap_or(StreamCodec::Original);
            (Ok(()), local_art, codec)
        } else if using_cache {
            if let Some(spec) = candidates.first().and_then(|c| c.url.strip_prefix("ytmatch::")) {
                *job.source.lock().unwrap_or_else(|e| e.into_inner()) = matches::lookup(spec);
            }
            let art = art_future.await;
            let fallback_codec = candidates
                .first()
                .map(|c| c.codec.clone())
                .unwrap_or(StreamCodec::Original);
            let detected = detect_downloaded_codec(&temp_input, fallback_codec);
            (Ok(()), art, detected)
        } else if is_ytdlp {
            let page_url = if let Some(spec) = candidates[0].url.strip_prefix("ytmatch::") {
                let t = Instant::now();
                let found = resolve_ytmatch_url(&sc.http, Some(daemon), spec, &[]).await;
                trace::event("match", json!({ "ms": trace::ms(t), "url": found.as_ref().ok().map(|m| &m.url), "error": found.as_ref().err() }));
                let found = found?;
                let url = found.url.clone();
                *job.source.lock().unwrap_or_else(|e| e.into_inner()) = Some(found);
                url
            } else {
                candidates[0]
                    .url
                    .strip_prefix("ytdlp::")
                    .unwrap_or(&track.permalink_url)
                    .to_string()
            };
            let dl_start = Instant::now();
            let switched_source = AtomicBool::new(false);
            let progress = || {
                let (batch, job) = (batch.clone(), job.clone());
                move |pct: f32, mbps: f32| batch.report_progress(&job, "downloading", pct * 0.8, mbps, None, None)
            };
            let dl_fut = async {
                let mut url = page_url.clone();
                let mut refused: Vec<String> = Vec::new();
                loop {
                    // Arch 6 / 5 / 4 Hyper-Engine (pure Rust, then the warm in-RAM daemon)
                    let fast = daemon.fast_download_audio(&sc.http, &url, &temp_input, cancel.clone(), progress()).await;
                    let Err(fast_err) = fast else { return Ok(()) };
                    if cancel.load(Ordering::Relaxed) {
                        return Err("Cancelled".into());
                    }
                    // Final safety-net fallback to yt-dlp.exe CLI
                    let cookies_opt = Some(req.yt_cookies_browser.as_str()).filter(|c| !c.trim().is_empty());
                    let res = if cookies_opt.is_none() && fast_err.contains(AGE_RESTRICTED) {
                        Err("This video is age-restricted (Sign in to confirm your age).".to_string())
                    } else {
                        download_with_ytdlp(&sc.http, &url, &temp_input, fast_err != NEEDS_FULL_PROFILE, cookies_opt, cancel.clone(), progress())
                            .await
                    };
                    let Err(err) = res else { return Ok(()) };

                    // An age-restricted or removed video: the same song usually has another upload
                    let Some(spec) = candidates[0].url.strip_prefix("ytmatch::") else { return Err(err) };
                    if refused.len() >= 5 || !is_video_unavailable(&err) || cancel.load(Ordering::Relaxed) {
                        return Err(err);
                    }
                    matches::forget(spec, &url);
                    refused.push(crate::universal::arch6::extract_youtube_video_id(&url).unwrap_or_else(|| url.clone()));
                    let other = resolve_ytmatch_url(&sc.http, Some(daemon), spec, &refused).await;
                    trace::event("other_source", json!({ "url": other.as_ref().ok().map(|m| &m.url), "error": other.as_ref().err() }));
                    let Ok(other) = other else { return Err(err) };
                    switched_source.store(true, Ordering::Relaxed);
                    url = other.url.clone();
                    *job.source.lock().unwrap_or_else(|e| e.into_inner()) = Some(other);
                }
            };
            let sb_fut = async {
                if req.sponsorblock_enabled && !user_has_manual_trim {
                    if let Some(vid) = crate::universal::arch6::extract_youtube_video_id(&page_url) {
                        return fetch_sponsorblock_trim(&sc.http, &vid, track.duration_ms as f64 / 1000.0).await;
                    }
                }
                (None, None)
            };
            let dl_fut = async {
                let res: Result<(), String> = dl_fut.await;
                trace::event("download", json!({ "ms": trace::ms(dl_start), "error": res.as_ref().err() }));
                res
            };
            let (dl, art, sb) = tokio::join!(dl_fut, art_future, sb_fut);
            trace::event("slot", json!({ "ms": trace::ms(dl_start) })); // download + cover + SponsorBlock
            // SponsorBlock times belong to the first video only
            if !switched_source.load(Ordering::Relaxed) {
                sb_trim = sb;
            }
            let detected = if dl.is_ok() {
                detect_downloaded_codec(&temp_input, StreamCodec::Original)
            } else {
                StreamCodec::Original
            };
            (dl, art, detected)
        } else {
            // Resolve signed CDN media URL, falling back through ranked streams if one returns 404/403
            let mut resolved_stream: Option<(&crate::models::StreamCandidate, String)> = None;
            let mut last_resolve_err = String::from("No audio stream available");
            for cand in &candidates {
                match sc.resolve_media_url(&cand.url).await {
                    Ok(url) => {
                        resolved_stream = Some((cand, url));
                        break;
                    }
                    Err(e) => {
                        last_resolve_err = e.to_string();
                    }
                }
            }
            let (stream, media_url) = resolved_stream.ok_or(last_resolve_err)?;
            let codec = stream.codec.clone();

            let progress = |pct: f32, mbps: f32| batch.report_progress(job, "downloading", pct * 0.8, mbps, None, None);
            let download_future = async {
                match stream.protocol {
                    StreamProtocol::Progressive => download_progressive(&sc.http, &media_url, &temp_input, cancel.clone(), progress).await,
                    StreamProtocol::Hls => download_hls(&sc.http, &media_url, &temp_input, cancel.clone(), progress).await,
                }
                .map_err(|e| e.to_string())
            };
            let (dl, art) = tokio::join!(download_future, art_future);
            (dl, art, codec)
        };
    // Release network download slot IMMEDIATELY so the next playlist track starts downloading
    // while this track enters the weighted FFmpeg / CPU pool!
    drop(dl_permit);

    if let Err(e) = dl_res {
        if !using_cache && !is_local {
            let _ = tokio::fs::remove_file(&temp_input).await;
        }
        if let Some(s) = shared.as_mut().filter(|_| !cancel.load(Ordering::Relaxed)) {
            s.failed = Some((Instant::now(), e.clone()));
        }
        return Err(e);
    }

    if let Some(mut s) = shared.take() {
        publish(&temp_input, &cached_raw).await.map_err(|e| format!("Could not keep the downloaded set: {}", e))?;
        s.is_ready = true;
        using_cache = true;
        _raw_in_use = InUse::new(&cached_raw);
        temp_input = cached_raw;
    }

    if cancel.load(Ordering::Relaxed) {
        if !using_cache && !is_local {
            let _ = tokio::fs::remove_file(&temp_input).await;
        }
        return Err("Cancelled".into());
    }

    // Build unique output filename atomically across concurrent tasks in the batch
    let base_name = item
        .custom_filename
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .map(sanitize_filename)
        .unwrap_or_else(|| sanitize_filename(&track.suggested_filename));

    let ext = req.format.extension();
    let output_path = unique_path(&batch.target_dir, &base_name, ext, &batch.reserved_paths);
    // The file gets its final name only when it is complete, tags included
    let work_file = work_path(&batch.target_dir, ext);
    let _work_in_use = InUse::new(&work_file);

    // Stage 2: Remux / Convert via FFmpeg (weighted CPU permit: 1 for lossless remux, 2 for transcode)
    let eff_trim_start = item.trim_start_sec.or(sb_trim.0);
    let eff_trim_end = item.trim_end_sec.or(sb_trim.1);
    let is_trimmed = effective_trim(eff_trim_start, eff_trim_end) != (None, None);
    let has_filters = req.normalize_audio
        || item.fade_in_sec.map(|f| f > 0.05).unwrap_or(false)
        || item.fade_out_sec.map(|f| f > 0.05).unwrap_or(false);
    let is_remux = !is_trimmed
        && !has_filters
        && crate::downloader::ffmpeg::can_lossless_remux(&source_codec, &req.format, &req.quality);
    let (weight, ff_threads) =
        compute_job_cpu_budget(req.encoding_speed, batch.cpu_max_permits, is_remux, &req.format, req.normalize_audio);
    let cpu_wait = Instant::now();
    let _cpu_permit = batch
        .cpu_sem
        .acquire_many(weight)
        .await
        .map_err(|_| "CPU pool closed".to_string())?;
    drop(raw_permit);

    if cancel.load(Ordering::Relaxed) {
        if !using_cache && !is_local {
            let _ = tokio::fs::remove_file(&temp_input).await;
        }
        return Err("Cancelled".into());
    }

    batch.report(job, "converting", None, None);

    let cpu_wait_ms = trace::ms(cpu_wait);
    let encode_start = Instant::now();
    let ff_res = process_audio(
        &batch.ffmpeg_path,
        &temp_input,
        &work_file,
        &source_codec,
        &req.format,
        &req.quality,
        eff_trim_start,
        eff_trim_end,
        track.duration_ms as f64 / 1000.0,
        item.fade_in_sec,
        item.fade_out_sec,
        req.normalize_audio,
        req.flac_compression.unwrap_or(5),
        ff_threads,
    )
    .await;
    if !using_cache && !is_local {
        let _ = tokio::fs::remove_file(&temp_input).await;
    }
    if let Err(e) = ff_res {
        let _ = tokio::fs::remove_file(&work_file).await;
        return Err(e.to_string());
    }

    if cancel.load(Ordering::Relaxed) {
        let _ = tokio::fs::remove_file(&work_file).await;
        return Err("Cancelled".into());
    }

    let encode_ms = trace::ms(encode_start);
    let tag_start = Instant::now();

    // Stage 3: Embed Spotify-compatible metadata + Hi-Res Cover Art
    batch.report(job, "tagging", None, None);

    let out_clone = work_file.clone();
    let fmt_clone = req.format.clone();
    let (embed_metadata, embed_artwork) = (req.embed_metadata, req.embed_artwork);
    let mut track_clone = track.clone();
    track_clone.source_url = job
        .source
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .as_ref()
        .map(|m| m.url.clone())
        .or_else(|| candidates.first().and_then(|c| c.url.strip_prefix("ytdlp::")).map(str::to_string));
    let tag_res = tokio::task::spawn_blocking(move || {
        write_metadata(
            &out_clone,
            &fmt_clone,
            &track_clone,
            embed_metadata,
            embed_artwork,
            artwork_bytes.as_deref(),
        )
    })
    .await
    .map_err(|e| e.to_string())?;
    if let Err(e) = tag_res {
        let _ = tokio::fs::remove_file(&work_file).await;
        return Err(e.to_string());
    }

    trace::event("convert", json!({
        "cpu_wait_ms": cpu_wait_ms, "encode_ms": encode_ms, "tag_ms": trace::ms(tag_start),
        "audio_ms": track.duration_ms, "remux": is_remux,
    }));

    // Optional 3.4: Embed Premiere Pro / Audition RIFF cue beat markers into WAV 24-bit exports
    if req.format == AudioFormat::Wav && req.embed_wav_markers {
        if let Ok(analysis) = crate::downloader::analysis::analyze_track_musical(&batch.ffmpeg_path, &work_file).await {
            let p_wav = work_file.clone();
            let _ = tokio::task::spawn_blocking(move || {
                let mut beats = analysis.beat_times_sec;
                let total_sec = crate::downloader::metadata::read_existing_tags(&p_wav).duration_sec;
                crate::downloader::analysis::extend_beat_grid(&mut beats, analysis.bpm, total_sec);
                let _ = crate::downloader::analysis::append_wav_beat_markers(&p_wav, &beats, 48000);
            })
            .await;
        }
    }

    let size = tokio::fs::metadata(&work_file).await.map(|m| m.len()).unwrap_or(0);
    if !is_trimmed {
        batch.control.sizes.lock().unwrap_or_else(|e| e.into_inner()).learn(
            &req.format,
            &req.quality,
            req.normalize_audio,
            req.flac_compression.unwrap_or(5),
            track.duration_ms as f64 / 1000.0,
            size,
        );
    }

    // Something else may have taken the name while this track was being converted
    let output_path = if output_path.exists() {
        unique_path(&batch.target_dir, &base_name, ext, &batch.reserved_paths)
    } else {
        output_path
    };
    if let Err(e) = publish(&work_file, &output_path).await {
        let _ = tokio::fs::remove_file(&work_file).await;
        return Err(format!("Could not save the finished file: {}", e));
    }

    if let Some(lh) = lyrics_handle {
        if let Ok(Some(lrc_text)) = lh.await {
            let lrc_path = output_path.with_extension("lrc");
            let _ = tokio::fs::write(&lrc_path, lrc_text).await;
        }
    }

    Ok(output_path)
}

fn compute_cpu_permits(speed: EncodingSpeed, logical_cpus: usize) -> usize {
    let phys_est = (logical_cpus / 2).max(2);
    match speed {
        EncodingSpeed::Eco => 4, // 2 heavy workers (weight=2) or 4 remux workers (weight=1), matches v1.2.0
        EncodingSpeed::Balanced if phys_est == 4 => 3, // 2 would be no faster than Eco
        EncodingSpeed::Balanced => phys_est.saturating_sub(2).clamp(2, 6),
        EncodingSpeed::Turbo => phys_est.clamp(2, 8),
    }
}

fn compute_job_cpu_budget(
    speed: EncodingSpeed,
    cpu_max_permits: usize,
    is_remux: bool,
    format: &AudioFormat,
    _normalize_audio: bool,
) -> (u32, u8) {
    if is_remux {
        return (1, 1);
    }
    match speed {
        EncodingSpeed::Eco => (2u32.min(cpu_max_permits as u32), 2),
        EncodingSpeed::Balanced | EncodingSpeed::Turbo => {
            // Only FLAC benefits from multi-threaded FFmpeg encoding (-threads 2, 2 permits).
            // Single-threaded encoders (libmp3lame, native aac, libopus) AND loudnorm (-14 LUFS)
            // scale linearly with 1 permit + `-threads 1`, keeping all 6/8 workers busy!
            // With 3 permits, 2 per FLAC would leave a single conversion running.
            if matches!(format, AudioFormat::Flac) && cpu_max_permits != 3 {
                (2u32.min(cpu_max_permits as u32), 2)
            } else {
                (1, 1)
            }
        }
    }
}

fn unique_path(
    dir: &Path,
    stem: &str,
    ext: &str,
    reserved: &std::sync::Mutex<std::collections::HashSet<String>>,
) -> PathBuf {
    let mut guard = reserved.lock().unwrap_or_else(|e| e.into_inner());
    let candidate = dir.join(format!("{}.{}", stem, ext));
    let cand_key = candidate.to_string_lossy().to_lowercase();
    if !candidate.exists() && !guard.contains(&cand_key) {
        guard.insert(cand_key);
        return candidate;
    }
    for i in 2..999 {
        let next = dir.join(format!("{} ({}).{}", stem, i, ext));
        let next_key = next.to_string_lossy().to_lowercase();
        if !next.exists() && !guard.contains(&next_key) {
            guard.insert(next_key);
            return next;
        }
    }
    let fallback = dir.join(format!("{}_{}.{}", stem, uuid::Uuid::new_v4(), ext));
    guard.insert(fallback.to_string_lossy().to_lowercase());
    fallback
}

/// yt-dlp errors that no retry or other client can fix, because the video itself is not served to guests.
fn is_video_unavailable(err: &str) -> bool {
    let err = err.to_lowercase();
    // "This content isn't available, try again later" is about the connection, not the video
    if err.contains(TRY_LATER) {
        return false;
    }
    // Whole phrases: "503 Service Unavailable" or "Requested format is not available" must not count
    [
        AGE_RESTRICTED,
        "video unavailable",
        "video is unavailable",
        "video is not available",
        "video is no longer available",
        "content isn't available",
        "not made this video available",
        "private video",
        "video is private",
        "has been removed",
        "drm protected",
    ]
    .iter()
    .any(|s| err.contains(s))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_only_a_missing_video_switches_the_source() {
        assert!(is_video_unavailable("ERROR: [youtube] x: Sign in to confirm your age. This video may be inappropriate"));
        assert!(is_video_unavailable("ERROR: [youtube] x: Video unavailable. This video is not available"));
        assert!(is_video_unavailable("[soundcloud] 1: This video is DRM protected"));
        assert!(!is_video_unavailable("HTTP Error 503: Service Unavailable"));
        assert!(!is_video_unavailable("Requested format is not available"));
        assert!(!is_video_unavailable("Sign in to confirm you're not a bot"));
        assert!(!is_video_unavailable("ERROR: [youtube] x: This content isn't available, try again later."));
    }

    #[test]
    fn test_which_errors_get_a_second_round() {
        assert!(is_transient("Network error while downloading: error sending request"));
        assert!(is_transient("HTTP Error 403: Forbidden"));
        assert!(is_transient("Sign in to confirm you're not a bot"));
        assert!(is_transient("HTTP Error 503: Service Unavailable"));
        assert!(is_transient("This content isn't available, try again later."));
        assert!(!is_transient("No match for \"A — B\" on YouTube Music or SoundCloud."));
        assert!(!is_transient("ERROR: [youtube] x: Video unavailable"));
        assert!(!is_transient("This video is age-restricted (Sign in to confirm your age)."));
        assert!(is_disk_full("Could not write the file: There is not enough space on the disk. (os error 112)"));
    }

    #[test]
    fn test_unique_path_case_insensitive_collision() {
        let dir = tempfile::tempdir().expect("tempdir");
        let reserved = std::sync::Mutex::new(std::collections::HashSet::<String>::new());

        let p1 = unique_path(dir.path(), "Intro", "m4a", &reserved);
        let p2 = unique_path(dir.path(), "intro", "m4a", &reserved);
        let p3 = unique_path(dir.path(), "INTRO", "m4a", &reserved);

        assert_eq!(p1.file_name().unwrap().to_str().unwrap(), "Intro.m4a");
        assert_eq!(p2.file_name().unwrap().to_str().unwrap(), "intro (2).m4a");
        assert_eq!(p3.file_name().unwrap().to_str().unwrap(), "INTRO (3).m4a");
    }

    #[test]
    fn test_detect_downloaded_codec_sniffing() {
        let dir = tempfile::tempdir().expect("tempdir");

        let webm = dir.path().join("a.raw");
        std::fs::write(&webm, [0x1A, 0x45, 0xDF, 0xA3, 0, 0, 0, 0, 0, 0, 0, 0]).unwrap();
        assert_eq!(detect_downloaded_codec(&webm, StreamCodec::Original), StreamCodec::Opus);

        let ogg = dir.path().join("b.raw");
        std::fs::write(&ogg, b"OggS\x00\x02\x00\x00\x00\x00\x00\x00").unwrap();
        assert_eq!(detect_downloaded_codec(&ogg, StreamCodec::Original), StreamCodec::Opus);

        let m4a = dir.path().join("c.raw");
        std::fs::write(&m4a, b"\x00\x00\x00\x20ftypM4A ").unwrap();
        assert_eq!(detect_downloaded_codec(&m4a, StreamCodec::Original), StreamCodec::Aac);

        let mp3 = dir.path().join("d.raw");
        std::fs::write(&mp3, b"ID3\x03\x00\x00\x00\x00\x00\x00\x00\x00").unwrap();
        assert_eq!(detect_downloaded_codec(&mp3, StreamCodec::Original), StreamCodec::Mp3);

        let unknown = dir.path().join("e.raw");
        std::fs::write(&unknown, b"RIFF\x00\x00\x00\x00WAVE").unwrap();
        assert_eq!(detect_downloaded_codec(&unknown, StreamCodec::Original), StreamCodec::Original);
    }

    #[test]
    fn test_encoding_speed_worker_scaling() {
        // 16-thread (8-core) CPU
        assert_eq!(compute_cpu_permits(EncodingSpeed::Eco, 16), 4);
        assert_eq!(compute_cpu_permits(EncodingSpeed::Balanced, 16), 6);
        assert_eq!(compute_cpu_permits(EncodingSpeed::Turbo, 16), 8);
        // 8-thread (4-core) laptop
        assert_eq!(compute_cpu_permits(EncodingSpeed::Balanced, 8), 3);
        for format in [AudioFormat::Mp3, AudioFormat::Flac] {
            assert_eq!(compute_job_cpu_budget(EncodingSpeed::Balanced, 3, false, &format, false), (1, 1));
        }
        // Other PCs keep their old values
        for (threads, permits) in [(4, 2), (6, 2), (12, 4), (24, 6)] {
            assert_eq!(compute_cpu_permits(EncodingSpeed::Balanced, threads), permits);
        }
        assert_eq!(compute_cpu_permits(EncodingSpeed::Turbo, 8), 4);
        // Single-threaded MP3 in Balanced/Turbo gets 1 permit & -threads 1
        assert_eq!(
            compute_job_cpu_budget(EncodingSpeed::Balanced, 6, false, &AudioFormat::Mp3, false),
            (1, 1)
        );
        // FLAC in Turbo gets 2 permits & -threads 2 (4 concurrent FLAC workers on 8-core)
        assert_eq!(
            compute_job_cpu_budget(EncodingSpeed::Turbo, 8, false, &AudioFormat::Flac, false),
            (2, 2)
        );
        // Eco keeps v1.2.0 baseline (2 permits out of 4 = 2 heavy workers, -threads 2)
        assert_eq!(
            compute_job_cpu_budget(EncodingSpeed::Eco, 4, false, &AudioFormat::Mp3, false),
            (2, 2)
        );
    }
}
