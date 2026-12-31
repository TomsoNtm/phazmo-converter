use crate::downloader::control::{KeepAwake, QueueControl};
use crate::downloader::analysis::{analyze_track_musical, append_wav_beat_markers, extend_beat_grid};
use crate::downloader::ffmpeg::{can_lossless_remux, detect_ffmpeg, effective_trim, process_audio};
use crate::downloader::hls::{download_hls, download_progressive};
use crate::downloader::metadata::{fetch_artwork_bytes, read_existing_tags, write_metadata};
use crate::downloader::workfiles::{publish, remove_leftovers, work_path, InUse};
use crate::lyrics_store::LyricsStore;
use crate::models::{
    AudioFormat, AudioQuality, DownloadBatchRequest, DownloadProgressEvent, DownloadTrackRequest, EncodingSpeed,
    StreamCandidate, StreamCodec, StreamProtocol, TrackInfo,
};
use crate::soundcloud::api::{sanitize_filename, SoundCloudClient};
use crate::storage::dedup::DuplicateArchive;
use crate::temp_files::{temp_dir, TempFile};
use crate::trace;
use crate::universal::daemon::WarmYtDlpDaemon;
use crate::universal::arch6::{AGE_RESTRICTED, TRY_LATER};
use crate::universal::cancelled;
use crate::universal::matches::{self, SourceMatch};
use crate::universal::catalog::album_of;
use crate::universal::recording_check;
use crate::universal::ytdlp::{download_with_ytdlp, resolve_ytmatch_on_album};
use serde_json::json;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::{Instant, SystemTime};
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

    if let Some(url) = req.playlist_cover.take().filter(|_| target_dir != Path::new(&req.output_dir)) {
        tokio::spawn(crate::pictures::save_source_cover(sc.http.clone(), target_dir.clone(), url));
    }

    let dir = target_dir.clone();
    let _ = tokio::task::spawn_blocking(move || remove_leftovers(&dir)).await;

    let concurrency = req.concurrency.clamp(1, 6);
    let logical_cpus = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(4);
    let cpu_max_permits = compute_cpu_permits(req.encoding_speed, logical_cpus);
    let tracks = std::mem::take(&mut req.tracks);
    let track_count = tracks.len();
    let batch = Arc::new(Batch {
        shared: shared_sources(&tracks),
        sc,
        daemon,
        archive,
        control: control.clone(),
        ffmpeg_path,
        target_dir,
        dl_sem: Arc::new(Semaphore::new(concurrency)),
        raw_sem: Arc::new(Semaphore::new(MAX_WAITING_RAW + concurrency)),
        cpu_sem: Semaphore::new(cpu_max_permits),
        cpu_max_permits,
        reserved_paths: Default::default(),
        reserved_bytes: Default::default(),
        completed: AtomicUsize::new(0),
        covers: Default::default(),
        req,
        emit,
    });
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
        let mut running = Vec::new();
        for job in round {
            batch.report(&job, "queued", None, None);
            // Wait for a free slot, then check again: Pause may have come in the meantime
            let slots = loop {
                control.wait_ready(&job.cancel).await;
                if job.cancel.load(Ordering::Relaxed) {
                    break None;
                }
                let slots = batch.free_slots().await;
                let cancelled = job.cancel.load(Ordering::Relaxed);
                if cancelled || (control.is_ready() && !batch.hold_if_no_space(&job.item).await) {
                    break (!cancelled).then_some(slots);
                }
            };
            match slots {
                Some(slots) => running.push((job.clone(), tokio::spawn(run_job(batch.clone(), job, slots, last_round)))),
                None => batch.report(&job, "cancelled", None, None),
            }
        }

        round = Vec::new();
        for (job, task) in running {
            match task.await {
                Ok(true) => round.push(job),
                Ok(false) => {}
                // The details are in crash.log; without a report the track would stay unfinished forever
                Err(_) => batch.report(&job, "error", None, Some("Something went wrong inside Phazmo with this track.".into())),
            }
        }
        if round.is_empty() {
            break;
        }
        let rest = Instant::now();
        while rest.elapsed().as_secs() < RETRY_BREAK_SECS && round.iter().any(|j| !j.cancel.load(Ordering::Relaxed)) {
            tokio::time::sleep(std::time::Duration::from_millis(250)).await;
        }
    }

    let archive = if batch.completed.load(Ordering::Relaxed) > 0 { Some(batch.archive.read().await.clone()) } else { None };
    let has_shared = !batch.shared.is_empty();
    drop(batch); // the shared files are free now
    let _ = tokio::task::spawn_blocking(move || {
        if has_shared {
            // A long set may be larger than the whole cache is allowed to be
            crate::prune_audio_cache_lru(&temp_dir());
        }
        let sizes = control.sizes.lock().unwrap_or_else(|e| e.into_inner()).clone();
        sizes.save();
        if let Some(archive) = archive {
            let _ = archive.save();
        }
    })
    .await;

    Ok(())
}

/// Permits of one track: to be on disk before FFmpeg takes it, and to download.
type Slots = (OwnedSemaphorePermit, OwnedSemaphorePermit);

/// Brings one track to its end and reports it. True when it should get another chance in the second round.
async fn run_job<F>(batch: Arc<Batch<F>>, job: Arc<Job>, mut slots: Slots, last_round: bool) -> bool
where
    F: Fn(DownloadProgressEvent) + Send + Sync + 'static,
{
    let is_cancelled = || job.cancel.load(Ordering::Relaxed);
    let res = loop {
        let started = Instant::now();
        let space = SpaceReservation::new(&batch, &job.item);
        let res = trace::JOB.scope(job.id.clone(), process_single_track(&batch, &job, slots)).await;
        drop(space);
        trace::event("track", json!({
            "job": job.id, "n": job.idx, "artist": job.item.track.artist, "title": job.item.track.title,
            "total_ms": trace::ms(started), "error": res.as_ref().err(),
        }));
        let Err(err) = &res else { break res };
        if is_cancelled() || !batch.hold_after_error(err, &job.item).await {
            break res;
        }
        // Not the track's fault: wait for the connection or free space and repeat it
        batch.report(&job, "queued", None, None);
        batch.control.wait_ready(&job.cancel).await;
        slots = batch.free_slots().await;
    };

    match res {
        Ok(path) => {
            batch.remember(&job.item).await;
            batch.report(&job, "done", Some(path.to_string_lossy().to_string()), None);
        }
        Err(_) if is_cancelled() => batch.report(&job, "cancelled", None, None),
        Err(err) if !last_round && is_transient(&err) => {
            batch.report(&job, "retry", None, Some(err));
            return true;
        }
        Err(err) => batch.report(&job, "error", None, Some(err)),
    }
    false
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

impl Job {
    fn source(&self) -> std::sync::MutexGuard<'_, Option<SourceMatch>> {
        self.source.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn check_cancelled(&self) -> Result<(), String> {
        if self.cancel.load(Ordering::Relaxed) { Err(CANCELLED.into()) } else { Ok(()) }
    }

    /// The result of `work`, which is dropped as soon as the track is cancelled.
    async fn unless_cancelled<T>(&self, work: impl std::future::Future<Output = T>) -> Result<T, String> {
        tokio::select! {
            res = work => Ok(res),
            _ = cancelled(&self.cancel) => Err(CANCELLED.into()),
        }
    }
}

const CANCELLED: &str = "Cancelled";

/// One recording that several items of a batch are cut from: a DJ set or an album in one video.
/// The first item downloads it, the others wait and use the same file.
struct SharedSource {
    state: tokio::sync::Mutex<SharedState>,
    /// Keeps the file through the whole batch, whatever its size and age.
    _keep: InUse,
    /// Held by every part while it uses the file, so a cut-off one is deleted only when nobody reads it.
    readers: tokio::sync::RwLock<()>,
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
        .map(|(id, _)| {
            let keep = InUse::new(&crate::preview_cache_path(id));
            (id, SharedSource { state: Default::default(), _keep: keep, readers: Default::default() })
        })
        .collect()
}

/// Everything the tracks of one batch share.
struct Batch<F> {
    /// By track id.
    shared: std::collections::HashMap<u64, SharedSource>,
    sc: Arc<SoundCloudClient>,
    daemon: Arc<WarmYtDlpDaemon>,
    archive: Arc<RwLock<DuplicateArchive>>,
    control: Arc<QueueControl>,
    ffmpeg_path: String,
    target_dir: PathBuf,
    /// Downloads at the same time. Free again right after the download, so the network never waits for FFmpeg.
    dl_sem: Arc<Semaphore>,
    /// Downloaded files that wait for FFmpeg, so that a slow PC does not fill the temp folder.
    raw_sem: Arc<Semaphore>,
    /// Conversions at the same time; depends on the encoding speed and the processor.
    cpu_sem: Semaphore,
    cpu_max_permits: usize,
    reserved_paths: ReservedPaths,
    /// Expected size of the files being made right now.
    reserved_bytes: Arc<AtomicU64>,
    completed: AtomicUsize,
    covers: Covers,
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
            source: (stage == "done").then(|| job.source().clone()).flatten(),
        });
    }

    async fn free_slots(&self) -> Slots {
        let raw = self.raw_sem.clone().acquire_owned().await.expect("never closed");
        (raw, self.dl_sem.clone().acquire_owned().await.expect("never closed"))
    }

    /// Adds a finished track to the archive, which is saved now and then in case of a crash.
    async fn remember(&self, item: &DownloadTrackRequest) {
        let to_save = {
            let mut archive = self.archive.write().await;
            archive.record_download(item.track.id, &item.track.artist, &item.track.title);
            archive.reload_if_unread();
            let done = self.completed.fetch_add(1, Ordering::Relaxed) + 1;
            done.is_multiple_of(25).then(|| archive.clone())
        };
        if let Some(archive) = to_save {
            let _ = tokio::task::spawn_blocking(move || archive.save()).await;
        }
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

    async fn hold_if_no_space(&self, item: &DownloadTrackRequest) -> bool {
        let (reserved, own) = (self.reserved_bytes.clone(), self.expected_bytes(item));
        let needed = move || reserved.load(Ordering::Relaxed) + own;
        self.control.hold_if_disk_full(&self.target_dir, needed).await
            || self.control.hold_if_disk_full(&std::env::temp_dir(), || 0).await
    }

    /// True when the queue now waits for the connection or free space and the track should be repeated.
    async fn hold_after_error(&self, err: &str, item: &DownloadTrackRequest) -> bool {
        if is_video_unavailable(err) {
            return false;
        }
        if is_disk_full(err) {
            // The drive said no although the numbers looked fine: ask for more room than before
            return self.hold_if_no_space(item).await;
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

/// Fetch synced lyrics (falling back to plain lyrics) from the free public LRCLIB API.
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
    crate::library::lrclib_lyrics(&json).map(|(_, text)| text)
}

type Trim = (Option<f64>, Option<f64>);

/// Query SponsorBlock public API for `music_offtopic` segments (YouTube talking intros/outros).
/// Runs concurrently with audio download (~0 ms extra latency) and fails silently on 404/network errors.
/// `wanted_sec`: length of the song in its catalog; None for a link the user pasted.
async fn fetch_sponsorblock_trim(http: &reqwest::Client, video_id: &str, video_sec: Option<f64>, wanted_sec: Option<f64>) -> Trim {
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
    let segments = resp.json::<Vec<serde_json::Value>>().await.unwrap_or_default();
    sponsorblock_trim(&segments, video_sec, wanted_sec)
}

fn sponsorblock_trim(segments: &[serde_json::Value], video_sec: Option<f64>, wanted_sec: Option<f64>) -> Trim {
    let measured = segments.iter().filter_map(|s| s["videoDuration"].as_f64()).find(|d| *d > 0.0);
    let video_sec = measured.or(video_sec).unwrap_or(0.0);
    let mut trim_start: Option<f64> = None;
    let mut trim_end: Option<f64> = None;
    for item in segments {
        let (Some(s), Some(e)) = (item["segment"][0].as_f64(), item["segment"][1].as_f64()) else { continue };
        if e <= s + 1.0 {
            continue;
        }
        // Intro segment starting near 0s
        if s <= 2.5 && (video_sec <= 0.0 || e < video_sec * 0.45) {
            trim_start = Some(trim_start.map_or(e, |cur| cur.max(e)));
        }
        // Outro segment ending near track end
        if video_sec > 20.0 && e >= video_sec - 3.5 && s > video_sec * 0.55 {
            trim_end = Some(trim_end.map_or(s, |cur| cur.min(s)));
        }
    }
    let Some(wanted) = wanted_sec else { return (trim_start, trim_end) };
    if video_sec <= 0.0 {
        return (None, None);
    }
    // The album version may have the same intro or ending, so only a cut that brings its length closer is made
    let off = |(start, end): &Trim| (end.unwrap_or(video_sec) - start.unwrap_or(0.0) - wanted).abs();
    let choices = [(None, None), (trim_start, None), (None, trim_end), (trim_start, trim_end)];
    choices.into_iter().min_by(|a, b| off(a).total_cmp(&off(b))).unwrap_or_default()
}

/// The audio of a track as it came from the service.
enum SourceFile {
    /// Downloaded for this track only, deleted after use.
    Own(TempFile),
    /// A file of the user, or one in the cache that others may use too.
    Kept(InUse),
}

impl SourceFile {
    fn path(&self) -> &Path {
        match self {
            Self::Own(file) => file.path(),
            Self::Kept(file) => file.path(),
        }
    }
}

struct Source {
    file: SourceFile,
    codec: StreamCodec,
    artwork: Option<Arc<Vec<u8>>>,
    /// Start and end of the music according to SponsorBlock.
    music: Trim,
}

/// The streams of a track, best one first.
fn stream_candidates(track: &TrackInfo) -> Vec<&StreamCandidate> {
    let mut candidates: Vec<_> = track.best_stream.iter().collect();
    for s in &track.streams {
        if !candidates.iter().any(|c| c.url == s.url) {
            candidates.push(s);
        }
    }
    candidates
}

/// Files of the user are read in place, everything else is downloaded or taken from the cache.
async fn get_source<F>(batch: &Arc<Batch<F>>, job: &Arc<Job>, candidates: &[&StreamCandidate]) -> Result<Source, String>
where
    F: Fn(DownloadProgressEvent) + Send + Sync + 'static,
{
    let req = &batch.req;
    let track = &job.item.track;
    let first = candidates[0];
    if let Some(path) = first.url.strip_prefix("local::").map(PathBuf::from) {
        let artwork = if req.embed_artwork { embedded_cover(path.clone()).await.map(Arc::new) } else { None };
        return Ok(Source { file: SourceFile::Kept(InUse::new(&path)), codec: first.codec.clone(), artwork, music: (None, None) });
    }

    tokio::fs::create_dir_all(temp_dir()).await.map_err(|e| e.to_string())?;
    let cached = crate::preview_cache_path(track.id);
    let mut shared = match batch.shared.get(&track.id) {
        Some(source) => Some(job.unless_cancelled(source.state.lock()).await?),
        None => None,
    };
    job.check_cancelled()?;
    if let Some(err) = shared.as_ref().and_then(|s| s.recent_error()) {
        return Err(err);
    }
    let match_spec = first.url.strip_prefix("ytmatch::");
    // Only doubtful matches are forgotten after a restart, and those have to be checked again
    let is_match_forgotten = match_spec.is_some_and(|spec| matches::lookup(spec).is_none());
    let is_ready = shared.as_ref().is_some_and(|s| s.is_ready);
    let is_usable = {
        let cached = cached.clone();
        move || {
            let Ok(meta) = std::fs::metadata(&cached) else { return false };
            is_ready || meta.modified().ok().and_then(|t| t.elapsed().ok()).is_some_and(|age| age.as_secs() < 7200)
        }
    };
    if !is_match_forgotten && tokio::task::spawn_blocking(is_usable).await.unwrap_or(false) {
        // The temp folder is cleaned after 30 minutes; a file waiting for FFmpeg must survive that
        let file = InUse::new(&cached);
        // Nothing to download, so the parts can be cut side by side
        if let Some(mut s) = shared.take() {
            s.is_ready = true;
        }
        if let Some(spec) = match_spec {
            *job.source() = matches::lookup(spec);
        }
        let checked = async {
            let (Some(spec), Some(doubtful)) = (match_spec, doubtful_match(job)) else { return Ok(None) };
            let sample = recording_check::fetch_sample(&batch.sc.http, &batch.ffmpeg_path, &doubtful).await;
            let Some(sample) = sample else { return Ok(None) };
            check_recording(batch, job, spec, &sample, &cached).await
        };
        let matched_page = job.source().as_ref().map(|m| m.url.clone());
        let page_url = matched_page.or_else(|| first.url.strip_prefix("ytdlp::").map(str::to_string)).unwrap_or_default();
        let (artwork, music, better) = tokio::join!(cover(batch, track), music_part(batch, job, &page_url), checked);
        // SponsorBlock times belong to the first video only
        let (file, music) = better?.map_or((SourceFile::Kept(file), music), |other| (SourceFile::Own(other), (None, None)));
        let (path, fallback) = (file.path().to_path_buf(), first.codec.clone());
        let codec = tokio::task::spawn_blocking(move || detect_downloaded_codec(&path, fallback)).await.map_err(|e| e.to_string())?;
        return Ok(Source { file, codec, artwork, music });
    }

    let raw = TempFile::new(temp_dir().join(format!("{}.raw", uuid::Uuid::new_v4())));
    let downloaded = if match_spec.is_some() || first.url.starts_with("ytdlp::") {
        download_page(batch, job, &first.url, raw).await
    } else {
        download_stream(batch, job, candidates, raw).await
    };
    let Some(mut shared) = shared else { return downloaded };
    let mut source = match downloaded {
        Ok(source) => source,
        Err(e) => {
            if !job.cancel.load(Ordering::Relaxed) {
                shared.failed = Some((Instant::now(), e.clone()));
            }
            return Err(e);
        }
    };
    let kept = InUse::new(&cached);
    publish(source.file.path(), &cached).await.map_err(|e| format!("Could not keep the downloaded set: {}", e))?;
    source.file = SourceFile::Kept(kept);
    shared.is_ready = true;
    Ok(source)
}

/// Cover inside a file of the user.
async fn embedded_cover(path: PathBuf) -> Option<Vec<u8>> {
    tokio::task::spawn_blocking(move || {
        use lofty::prelude::*;
        let file = lofty::probe::Probe::open(&path).ok()?.read().ok()?;
        let tag = file.primary_tag().or_else(|| file.first_tag())?;
        tag.pictures().first().map(|pic| pic.data().to_vec())
    })
    .await
    .ok()
    .flatten()
}

async fn cover<F>(batch: &Batch<F>, track: &TrackInfo) -> Option<Arc<Vec<u8>>> {
    if batch.req.embed_artwork { batch.covers.get(&batch.sc.http, track).await } else { None }
}

/// Covers of a batch by address, so an album does not download the same picture for every song.
#[derive(Default)]
struct Covers(std::sync::Mutex<std::collections::VecDeque<(String, Arc<Cover>)>>);

type Cover = tokio::sync::OnceCell<Arc<Vec<u8>>>;

impl Covers {
    /// A playlist with another cover for every song must not fill the memory.
    const MAX: usize = 32;

    async fn get(&self, http: &reqwest::Client, track: &TrackInfo) -> Option<Arc<Vec<u8>>> {
        let address = |url: &Option<String>| url.as_deref().unwrap_or("").trim().to_string();
        let key = format!("{}\n{}", address(&track.artwork_url_hi_res), address(&track.artwork_url));
        let cover = {
            let mut covers = self.0.lock().unwrap_or_else(|e| e.into_inner());
            let known = covers.iter().position(|(k, _)| *k == key).and_then(|i| covers.remove(i));
            let entry = known.unwrap_or_else(|| (key, Default::default()));
            let cover = entry.1.clone();
            covers.push_back(entry);
            if covers.len() > Self::MAX {
                covers.pop_front();
            }
            cover
        };
        // Songs that start together wait for the first one; when it fails, the next one tries itself
        cover.get_or_try_init(|| async { fetch_artwork_bytes(http, track).await.map(Arc::new).ok_or(()) }).await.ok().cloned()
    }
}

/// Audio of a YouTube video or another page: the given one (`ytdlp::`), or one found for a song of a
/// catalog (`ytmatch::`). The cover and SponsorBlock are asked at the same time.
async fn download_page<F>(batch: &Arc<Batch<F>>, job: &Arc<Job>, stream_url: &str, raw: TempFile) -> Result<Source, String>
where
    F: Fn(DownloadProgressEvent) + Send + Sync + 'static,
{
    let Batch { sc, daemon, .. } = &**batch;
    let (cancel, track) = (&job.cancel, &job.item.track);
    let match_spec = stream_url.strip_prefix("ytmatch::");
    let page_url = if let Some(spec) = match_spec {
        let t = Instant::now();
        let found = job.unless_cancelled(resolve_ytmatch_on_album(&sc.http, Some(daemon), spec, album_of(track), &[])).await?;
        trace::event("match", json!({ "ms": trace::ms(t), "url": found.as_ref().ok().map(|m| &m.url), "error": found.as_ref().err() }));
        let found = found?;
        let url = found.url.clone();
        *job.source() = Some(found);
        url
    } else {
        stream_url.strip_prefix("ytdlp::").unwrap_or(&track.permalink_url).to_string()
    };

    let started = Instant::now();
    let switched_source = AtomicBool::new(false);
    let doubtful = doubtful_match(job);
    let download = async {
        let mut url = page_url.clone();
        let mut refused: Vec<String> = Vec::new();
        loop {
            let Err(err) = download_page_audio(batch, job, &url, raw.path()).await else { return Ok(()) };

            // An age-restricted or removed video: the same song usually has another upload
            let Some(spec) = match_spec else { return Err(err) };
            if refused.len() >= 5 || !is_video_unavailable(&err) || cancel.load(Ordering::Relaxed) {
                return Err(err);
            }
            matches::forget(spec, &url);
            refused.push(page_id(&url));
            let other = job.unless_cancelled(resolve_ytmatch_on_album(&sc.http, Some(daemon), spec, album_of(track), &refused)).await?;
            trace::event("other_source", json!({ "url": other.as_ref().ok().map(|m| &m.url), "error": other.as_ref().err() }));
            let Ok(other) = other else { return Err(err) };
            switched_source.store(true, Ordering::Relaxed);
            url = other.url.clone();
            *job.source() = Some(other);
        }
    };
    let download = async {
        let res: Result<(), String> = download.await;
        trace::event("download", json!({ "ms": trace::ms(started), "error": res.as_ref().err() }));
        res
    };
    let sample = async {
        recording_check::fetch_sample(&sc.http, &batch.ffmpeg_path, &doubtful?).await
    };
    let (downloaded, artwork, music, sample) = tokio::join!(download, cover(batch, track), music_part(batch, job, &page_url), sample);
    trace::event("slot", json!({ "ms": trace::ms(started) })); // download + cover + SponsorBlock
    downloaded?;
    let mut raw = raw;
    if let Some((spec, sample)) = match_spec.zip(sample) {
        if let Some(better) = check_recording(batch, job, spec, &sample, raw.path()).await? {
            raw = better;
            switched_source.store(true, Ordering::Relaxed);
        }
    }
    Ok(Source {
        codec: detect_downloaded_codec(raw.path(), StreamCodec::Original),
        file: SourceFile::Own(raw),
        artwork,
        // SponsorBlock times belong to the first video only
        music: if switched_source.load(Ordering::Relaxed) { (None, None) } else { music },
    })
}

/// Start and end of the music in a video, if the user wants SponsorBlock and did not cut the track.
async fn music_part<F>(batch: &Batch<F>, job: &Job, page_url: &str) -> Trim {
    let has_manual_trim = effective_trim(job.item.trim_start_sec, job.item.trim_end_sec) != (None, None);
    let Some(video_id) = crate::universal::arch6::extract_youtube_video_id(page_url) else { return (None, None) };
    if !batch.req.sponsorblock_enabled || has_manual_trim {
        return (None, None);
    }
    let seconds = job.item.track.duration_ms as f64 / 1000.0;
    // Only a matched song has a source, and its length comes from the catalog
    let matched = job.source().as_ref().map(|m| m.duration_sec);
    let (video_sec, wanted_sec) = match matched {
        Some(video_sec) => (video_sec, Some(seconds).filter(|s| *s > 0.0)),
        None => (Some(seconds), None),
    };
    fetch_sponsorblock_trim(&batch.sc.http, &video_id, video_sec, wanted_sec).await
}

/// YouTube's AAC (itag 140) goes into an M4A as it is. A track that is encoded anyway is better made from Opus;
/// SponsorBlock may cut it too.
fn prefers_aac(req: &DownloadBatchRequest, item: &DownloadTrackRequest) -> bool {
    req.format == AudioFormat::M4a
        && req.quality == AudioQuality::Best
        && !req.normalize_audio
        && !req.sponsorblock_enabled
        && [item.trim_start_sec, item.trim_end_sec, item.fade_in_sec, item.fade_out_sec].iter().all(Option::is_none)
}

/// One page with every download method, the fastest first.
async fn download_page_audio<F>(batch: &Arc<Batch<F>>, job: &Arc<Job>, url: &str, to: &Path) -> Result<(), String>
where
    F: Fn(DownloadProgressEvent) + Send + Sync + 'static,
{
    let Batch { sc, daemon, req, .. } = &**batch;
    let progress = || {
        let (batch, job) = (batch.clone(), job.clone());
        move |pct: f32, mbps: f32| batch.report_progress(&job, "downloading", pct * 0.8, mbps, None, None)
    };
    // The parts of one set share its download, and most of them are encoded again
    let prefer_aac = prefers_aac(req, &job.item) && !batch.shared.contains_key(&job.item.track.id);
    // Arch 6 / 5 / 4 Hyper-Engine (pure Rust, then the warm in-RAM daemon)
    let fast = daemon.fast_download_audio(&sc.http, url, to, prefer_aac, job.cancel.clone(), progress()).await;
    let Err(fast_err) = fast else { return Ok(()) };
    job.check_cancelled()?;
    // Final safety-net fallback to yt-dlp.exe CLI
    let cookies = Some(req.yt_cookies_browser.as_str()).filter(|c| !c.trim().is_empty());
    if cookies.is_none() && fast_err.contains(AGE_RESTRICTED) {
        return Err("This video is age-restricted (Sign in to confirm your age).".to_string());
    }
    download_with_ytdlp(&sc.http, url, to, true, cookies, job.cancel.clone(), progress()).await
}

/// The wanted song, when its automatic match has something questionable about it. A track the user already
/// cut or faded stays with the recording they heard.
fn doubtful_match(job: &Job) -> Option<recording_check::Wanted> {
    let item = &job.item;
    let is_edited = [item.trim_start_sec, item.trim_end_sec, item.fade_in_sec, item.fade_out_sec].iter().any(Option::is_some);
    let is_doubtful = job.source().as_ref().is_some_and(|m| !m.reasons.is_empty() && !m.confirmed);
    (is_doubtful && !is_edited).then(|| recording_check::Wanted {
        permalink: item.track.permalink_url.clone(),
        artist: item.track.artist.clone(),
        title: item.track.title.clone(),
        seconds: item.track.duration_ms as f64 / 1000.0,
    })
}

/// Compares a doubtful download with the sample of the wanted song. When it is another song, up to two other
/// uploads are tried. One is returned only if it sounds right; otherwise the first stays, marked for checking.
async fn check_recording<F>(batch: &Arc<Batch<F>>, job: &Arc<Job>, spec: &str, sample: &[u32], file: &Path) -> Result<Option<TempFile>, String>
where
    F: Fn(DownloadProgressEvent) + Send + Sync + 'static,
{
    let Some(mut first) = job.source().clone() else { return Ok(None) };
    let is_right = |path: PathBuf| async move {
        job.unless_cancelled(recording_check::is_same_recording(&batch.ffmpeg_path, &path, sample)).await
    };
    let accept = |mut found: SourceMatch| {
        recording_check::approve(&mut found);
        matches::remember(spec, &found, found.reasons.is_empty() && found.duration_sec.is_some());
        *job.source() = Some(found);
    };
    match is_right(file.to_path_buf()).await? {
        None => return Ok(None),
        Some(true) => {
            accept(first);
            return Ok(None);
        }
        Some(false) => {}
    }

    let mut wrong = vec![page_id(&first.url)];
    for _ in 0..2 {
        let search = resolve_ytmatch_on_album(&batch.sc.http, Some(&batch.daemon), spec, album_of(&job.item.track), &wrong);
        let other = job.unless_cancelled(search).await?;
        trace::event("other_recording", json!({ "url": other.as_ref().ok().map(|m| &m.url), "error": other.as_ref().err() }));
        let Ok(other) = other else { break };
        wrong.push(page_id(&other.url));
        let raw = TempFile::new(temp_dir().join(format!("{}.raw", uuid::Uuid::new_v4())));
        let downloaded = download_page_audio(batch, job, &other.url, raw.path()).await;
        job.check_cancelled()?;
        if downloaded.is_ok() && is_right(raw.path().to_path_buf()).await? == Some(true) {
            accept(other);
            return Ok(Some(raw));
        }
    }
    recording_check::mark_wrong(&mut first);
    matches::remember(spec, &first, false);
    *job.source() = Some(first);
    Ok(None)
}

/// How a page is named in the list of uploads that must not be picked again.
fn page_id(url: &str) -> String {
    crate::universal::arch6::extract_youtube_video_id(url).unwrap_or_else(|| url.to_string())
}

/// SoundCloud: the best stream that can still be downloaded.
async fn download_stream<F>(batch: &Batch<F>, job: &Job, candidates: &[&StreamCandidate], raw: TempFile) -> Result<Source, String>
where
    F: Fn(DownloadProgressEvent) + Send + Sync + 'static,
{
    let http = &batch.sc.http;
    let progress = |pct: f32, mbps: f32| batch.report_progress(job, "downloading", pct * 0.8, mbps, None, None);
    let download = async {
        let mut raw = raw;
        let mut last_err = String::from("No audio stream available");
        for stream in candidates {
            let media_url = match job.unless_cancelled(batch.sc.resolve_media_url(&stream.url)).await? {
                Ok(url) => url,
                Err(e) => {
                    last_err = e.to_string();
                    continue;
                }
            };
            let cancel = job.cancel.clone();
            let done = match stream.protocol {
                StreamProtocol::Progressive => download_progressive(http, &media_url, raw.path(), cancel, progress).await,
                StreamProtocol::Hls => download_hls(http, &media_url, raw.path(), cancel, progress).await,
            };
            let Err(e) = done else { return Ok((*stream, raw)) };
            last_err = e.to_string();
            if e.is_final() {
                break;
            }
            // A new file, because the last write to the old one may still be on its way
            raw = TempFile::new(temp_dir().join(format!("{}.raw", uuid::Uuid::new_v4())));
        }
        Err(last_err)
    };
    let (downloaded, artwork) = tokio::join!(download, cover(batch, &job.item.track));
    let (stream, raw) = downloaded?;
    Ok(Source { file: SourceFile::Own(raw), codec: stream.codec.clone(), artwork, music: (None, None) })
}

/// Download, convert, tag and save one track. Unfinished files are deleted on every way out.
async fn process_single_track<F>(batch: &Arc<Batch<F>>, job: &Arc<Job>, (raw_permit, dl_permit): Slots) -> Result<PathBuf, String>
where
    F: Fn(DownloadProgressEvent) + Send + Sync + 'static,
{
    let req = &batch.req;
    let item = &job.item;
    let track = &item.track;
    let total_sec = track.duration_ms as f64 / 1000.0;
    let candidates = stream_candidates(track);
    let Some(first) = candidates.first() else {
        return Err("No audio stream available for this track".to_string());
    };

    // Optional synced lyrics (.lrc via LRCLIB) fetched concurrently so it adds ~0 ms latency
    let lyrics = (req.download_lyrics && !first.url.starts_with("local::")).then(|| {
        let (http, artist, title) = (batch.sc.http.clone(), track.artist.clone(), track.title.clone());
        tokio::spawn(async move { fetch_lrclib_lyrics(&http, &artist, &title, total_sec.round() as u64).await })
    });

    let shared = batch.shared.get(&track.id);
    let reading = match shared {
        Some(shared) => Some(job.unless_cancelled(shared.readers.read()).await?),
        None => None,
    };
    let source = get_source(batch, job, &candidates).await;
    // The next track of the list starts downloading while this one waits for FFmpeg
    drop(dl_permit);
    let source = source?;
    job.check_cancelled()?;

    let base_name = match item.custom_filename.as_deref().filter(|s| !s.trim().is_empty()) {
        Some(name) => sanitize_filename(name),
        None => sanitize_filename(&track.suggested_filename),
    };
    let ext = req.format.extension();
    let mut output = unique_path(&batch.target_dir, &base_name, ext, &batch.reserved_paths);
    // The file gets its final name only when it is complete, tags included
    let work_file = TempFile::new(work_path(&batch.target_dir, ext));

    let trim_start = item.trim_start_sec.or(source.music.0);
    let trim_end = item.trim_end_sec.or(source.music.1);
    let is_trimmed = effective_trim(trim_start, trim_end) != (None, None);
    let has_filters = req.normalize_audio || [item.fade_in_sec, item.fade_out_sec].iter().flatten().any(|f| *f > 0.05);
    let is_remux = !is_trimmed && !has_filters && can_lossless_remux(&source.codec, &req.format, &req.quality);
    let (weight, ff_threads) = compute_job_cpu_budget(req.encoding_speed, batch.cpu_max_permits, is_remux);
    let cpu_wait = Instant::now();
    let cpu_permit = job.unless_cancelled(batch.cpu_sem.acquire_many(weight)).await?.map_err(|_| "CPU pool closed".to_string())?;
    drop(raw_permit);
    job.check_cancelled()?;
    let cpu_wait_ms = trace::ms(cpu_wait);

    batch.report(job, "converting", None, None);
    let encode_start = Instant::now();
    let source_written = written_at(source.file.path());
    let conversion = process_audio(
        &batch.ffmpeg_path,
        source.file.path(),
        work_file.path(),
        &source.codec,
        &req.format,
        &req.quality,
        trim_start,
        trim_end,
        total_sec,
        item.fade_in_sec,
        item.fade_out_sec,
        req.normalize_audio,
        req.flac_compression.unwrap_or(5),
        ff_threads,
    );
    if let Err(err) = job.unless_cancelled(conversion).await? {
        let err = err.to_string();
        let cached = crate::preview_cache_path(track.id);
        // The next try, also one within the next hours, must download again instead of taking the same file
        if err.contains("incomplete") && source.file.path() == cached {
            drop((cpu_permit, source, reading));
            let _alone = match shared {
                Some(shared) => Some(job.unless_cancelled(shared.readers.write()).await?),
                None => None,
            };
            remove_cut_off(&cached, source_written).await;
        }
        return Err(err);
    }
    // Writing tags only waits for the disk, so the next track may use the processor now
    drop(cpu_permit);
    job.check_cancelled()?;
    let encode_ms = trace::ms(encode_start);
    let Source { file, artwork, .. } = source;
    drop((file, reading));

    // Spotify-compatible tags and cover
    let tag_start = Instant::now();
    batch.report(job, "tagging", None, None);
    let mut tagged = track.clone();
    let matched_url = job.source().as_ref().map(|m| m.url.clone());
    // A file of the user keeps the link it had
    tagged.source_url = matched_url.or_else(|| first.url.strip_prefix("ytdlp::").map(str::to_string)).or(tagged.source_url);
    let (path, format) = (work_file.path().to_path_buf(), req.format.clone());
    let (embed_metadata, embed_artwork) = (req.embed_metadata, req.embed_artwork);
    tokio::task::spawn_blocking(move || {
        write_metadata(&path, &format, &tagged, embed_metadata, embed_artwork, artwork.as_deref().map(Vec::as_slice))
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| e.to_string())?;

    trace::event("convert", json!({
        "cpu_wait_ms": cpu_wait_ms, "encode_ms": encode_ms, "tag_ms": trace::ms(tag_start),
        "audio_ms": track.duration_ms, "remux": is_remux,
    }));

    if req.format == AudioFormat::Wav && req.embed_wav_markers {
        // Measuring the beat is work for the processor again; without a permit a playlist would start dozens at once
        let _cpu_permit = job.unless_cancelled(batch.cpu_sem.acquire()).await?.map_err(|_| "CPU pool closed".to_string())?;
        embed_beat_markers(&batch.ffmpeg_path, work_file.path()).await;
    }

    if !is_trimmed {
        let size = tokio::fs::metadata(work_file.path()).await.map(|m| m.len()).unwrap_or(0);
        batch.control.sizes.lock().unwrap_or_else(|e| e.into_inner()).learn(
            &req.format,
            &req.quality,
            req.normalize_audio,
            req.flac_compression.unwrap_or(5),
            total_sec,
            size,
        );
    }

    // Something else may have taken the name while this track was being converted
    if output.path.exists() {
        output = unique_path(&batch.target_dir, &base_name, ext, &batch.reserved_paths);
    }
    publish(work_file.path(), &output.path).await.map_err(|e| format!("Could not save the finished file: {}", e))?;

    if let Some(lyrics) = lyrics {
        if let Ok(Some(text)) = lyrics.await {
            let song = output.path.clone();
            let _ = tokio::task::spawn_blocking(move || LyricsStore::app().save(&song, &text)).await;
        }
    }
    Ok(output.path.clone())
}

/// When a file was written: tells a download from the one that took its place.
fn written_at(path: &Path) -> Option<SystemTime> {
    std::fs::metadata(path).and_then(|m| m.modified()).ok()
}

/// Deletes a cut-off download from the cache, unless a new one is there by now.
async fn remove_cut_off(cached: &Path, written: Option<SystemTime>) {
    const ERROR_SHARING_VIOLATION: i32 = 32;
    // The waveform or BPM of the deck may still read it
    for _ in 0..50 {
        if written_at(cached) != written {
            return;
        }
        match tokio::fs::remove_file(cached).await {
            Err(e) if e.raw_os_error() == Some(ERROR_SHARING_VIOLATION) => {
                tokio::time::sleep(std::time::Duration::from_millis(200)).await;
            }
            _ => return,
        }
    }
}

/// Beat markers (RIFF cue points) for Premiere Pro, Audition and others. The file is fine without them.
async fn embed_beat_markers(ffmpeg: &str, wav: &Path) {
    let Ok(analysis) = analyze_track_musical(ffmpeg, wav).await else { return };
    let wav = wav.to_path_buf();
    let _ = tokio::task::spawn_blocking(move || {
        let mut beats = analysis.beat_times_sec;
        extend_beat_grid(&mut beats, analysis.bpm, read_existing_tags(&wav).duration_sec);
        append_wav_beat_markers(&wav, &beats, 48000)
    })
    .await;
}

fn compute_cpu_permits(speed: EncodingSpeed, logical_cpus: usize) -> usize {
    let phys_est = (logical_cpus / 2).max(2);
    match speed {
        EncodingSpeed::Eco => 4, // 2 heavy workers (weight=2) or 4 remux workers (weight=1), matches v1.2.0
        EncodingSpeed::Balanced if phys_est == 4 => 3, // 2 would be no faster than Eco
        EncodingSpeed::Balanced => phys_est.saturating_sub(2).clamp(2, 6),
        // One conversion keeps 1.3 threads busy, so this fills the processor. Low priority keeps the PC usable.
        EncodingSpeed::Turbo => (logical_cpus * 3 / 4).clamp(2, 12),
    }
}

fn compute_job_cpu_budget(
    speed: EncodingSpeed,
    cpu_max_permits: usize,
    is_remux: bool,
) -> (u32, u8) {
    if is_remux {
        return (1, 1);
    }
    match speed {
        EncodingSpeed::Eco => (2u32.min(cpu_max_permits as u32), 2),
        EncodingSpeed::Balanced | EncodingSpeed::Turbo => {
            // All encoders (libmp3lame, flac, native aac, libopus) AND loudnorm (-14 LUFS) are single-threaded
            // and scale linearly with 1 permit + `-threads 1`, keeping all workers busy!
            (1, 1)
        }
    }
}

type ReservedPaths = std::sync::Mutex<std::collections::HashSet<String>>;

/// A name that no other track of the batch can take while this one is being made.
struct ReservedPath<'a> {
    path: PathBuf,
    all: &'a ReservedPaths,
}

impl Drop for ReservedPath<'_> {
    fn drop(&mut self) {
        self.all.lock().unwrap_or_else(|e| e.into_inner()).remove(&path_key(&self.path));
    }
}

/// Windows does not tell upper from lower case in file names.
fn path_key(path: &Path) -> String {
    path.to_string_lossy().to_lowercase()
}

/// First free name: `Song.mp3`, `Song (2).mp3`...
fn unique_path<'a>(dir: &Path, stem: &str, ext: &str, all: &'a ReservedPaths) -> ReservedPath<'a> {
    let mut reserved = all.lock().unwrap_or_else(|e| e.into_inner());
    let path = (1..999)
        .map(|n| dir.join(if n == 1 { format!("{stem}.{ext}") } else { format!("{stem} ({n}).{ext}") }))
        .find(|path| !path.exists() && !reserved.contains(&path_key(path)))
        .unwrap_or_else(|| dir.join(format!("{}_{}.{}", stem, uuid::Uuid::new_v4(), ext)));
    reserved.insert(path_key(&path));
    ReservedPath { path, all }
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
    fn test_sponsorblock_cut_has_to_bring_the_length_closer() {
        let part = |s: f64, e: f64, video: f64| json!({ "segment": [s, e], "videoDuration": video });
        // The album version has the same ending
        let hidden = [part(265.4, 290.0, 289.5)];
        assert_eq!(sponsorblock_trim(&hidden, None, Some(289.5)), (None, None));
        assert_eq!(sponsorblock_trim(&hidden, None, None), (None, Some(265.4)), "a pasted link is cut as before");
        // A label's intro that is not in the song
        assert_eq!(sponsorblock_trim(&[part(0.0, 7.5, 874.7)], None, Some(867.0)), (Some(7.5), None));
        // Only the end is extra
        assert_eq!(sponsorblock_trim(&[part(0.0, 11.7, 153.9), part(148.0, 153.9, 0.0)], None, Some(148.0)), (None, Some(148.0)));
        assert_eq!(sponsorblock_trim(&[part(0.0, 7.5, 0.0)], None, Some(867.0)), (None, None), "length of the video unknown");
    }

    #[tokio::test]
    async fn test_songs_of_an_album_share_one_cover() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let asked = Arc::new(AtomicUsize::new(0));
        let count = asked.clone();
        tokio::spawn(async move {
            while let Ok((mut stream, _)) = listener.accept().await {
                // The first answer is an error
                let status = if count.fetch_add(1, Ordering::Relaxed) == 0 { "500 Oops" } else { "200 OK" };
                let _ = stream.read(&mut [0; 4096]).await;
                let _ = stream.write_all(format!("HTTP/1.1 {status}\r\nContent-Length: 5\r\nConnection: close\r\n\r\ncover").as_bytes()).await;
            }
        });
        let track = |cover: String| -> TrackInfo {
            serde_json::from_value(json!({
                "id": 1, "title": "a", "rawTitle": "a", "artist": "a", "uploader": "a", "durationMs": 0, "permalinkUrl": "",
                "artworkUrlHiRes": cover, "streams": [], "duplicateStatus": "none", "suggestedFilename": "a",
            }))
            .unwrap()
        };
        let (covers, http, song) = (Covers::default(), reqwest::Client::new(), track(format!("{base}/a.jpg")));
        assert!(covers.get(&http, &song).await.is_none());
        let all = futures_util::future::join_all((0..20).map(|_| covers.get(&http, &song))).await;
        assert!(all.iter().all(|c| c.as_ref().is_some_and(|c| c.as_slice() == b"cover")));
        assert_eq!(asked.load(Ordering::Relaxed), 2, "a failure is not remembered, a cover is");
        for i in 0..40 {
            covers.get(&http, &track(format!("{base}/{i}.jpg"))).await;
        }
        assert_eq!(covers.0.lock().unwrap().len(), Covers::MAX);
    }

    #[test]
    fn test_aac_only_for_an_m4a_that_is_not_encoded_again() {
        let item: DownloadTrackRequest = serde_json::from_value(json!({ "track": {
            "id": 1, "title": "a", "rawTitle": "a", "artist": "a", "uploader": "a", "durationMs": 0, "permalinkUrl": "",
            "streams": [], "duplicateStatus": "none", "suggestedFilename": "a",
        }}))
        .unwrap();
        let req: DownloadBatchRequest = serde_json::from_value(json!({
            "tracks": [], "outputDir": "", "format": "m4a", "quality": "best", "embedArtwork": true,
            "embedMetadata": true, "createPlaylistSubfolder": false, "concurrency": 1,
        }))
        .unwrap();
        assert!(prefers_aac(&req, &item));
        for change in [
            |r: &mut DownloadBatchRequest| r.format = AudioFormat::Opus,
            |r: &mut DownloadBatchRequest| r.quality = AudioQuality::Kbps256,
            |r: &mut DownloadBatchRequest| r.normalize_audio = true,
            |r: &mut DownloadBatchRequest| r.sponsorblock_enabled = true,
        ] {
            let mut req = req.clone();
            change(&mut req);
            assert!(!prefers_aac(&req, &item));
        }
        for change in [
            |i: &mut DownloadTrackRequest| i.trim_start_sec = Some(1.0),
            |i: &mut DownloadTrackRequest| i.trim_end_sec = Some(9.0),
            |i: &mut DownloadTrackRequest| i.fade_in_sec = Some(1.0),
            |i: &mut DownloadTrackRequest| i.fade_out_sec = Some(1.0),
        ] {
            let mut item = item.clone();
            change(&mut item);
            assert!(!prefers_aac(&req, &item));
        }
    }

    #[tokio::test]
    async fn test_a_cut_off_download_is_deleted_but_not_its_replacement() {
        let dir = tempfile::tempdir().unwrap();
        let cached = dir.path().join("cache.raw");
        std::fs::write(&cached, b"cut").unwrap();
        let old = written_at(&cached);
        // Another part has downloaded it again meanwhile
        let newer = old.map(|t| t + std::time::Duration::from_secs(5)).unwrap();
        std::fs::File::options().write(true).open(&cached).unwrap().set_modified(newer).unwrap();
        remove_cut_off(&cached, old).await;
        assert!(cached.exists());
        remove_cut_off(&cached, written_at(&cached)).await;
        assert!(!cached.exists());
    }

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

        for (reserved, name) in [(&p1, "Intro.m4a"), (&p2, "intro (2).m4a"), (&p3, "INTRO (3).m4a")] {
            assert_eq!(reserved.path.file_name().unwrap(), name);
        }

        // A track that failed gives its name back, so its next try is not saved as a second copy
        drop(p1);
        assert_eq!(unique_path(dir.path(), "Intro", "m4a", &reserved).path.file_name().unwrap(), "Intro.m4a");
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
        assert_eq!(compute_cpu_permits(EncodingSpeed::Turbo, 16), 12);
        // 8-thread (4-core) laptop
        assert_eq!(compute_cpu_permits(EncodingSpeed::Balanced, 8), 3);
        // Other PCs keep their old values
        for (threads, permits) in [(4, 2), (6, 2), (12, 4), (24, 6)] {
            assert_eq!(compute_cpu_permits(EncodingSpeed::Balanced, threads), permits);
        }
        assert_eq!(compute_cpu_permits(EncodingSpeed::Turbo, 8), 6);
        // Encoders are single-threaded, so Balanced/Turbo give each 1 permit & -threads 1
        assert_eq!(compute_job_cpu_budget(EncodingSpeed::Balanced, 6, false), (1, 1));
        assert_eq!(compute_job_cpu_budget(EncodingSpeed::Turbo, 12, false), (1, 1));
        // Eco keeps v1.2.0 baseline (2 permits out of 4 = 2 heavy workers, -threads 2)
        assert_eq!(compute_job_cpu_budget(EncodingSpeed::Eco, 4, false), (2, 2));
    }
}
