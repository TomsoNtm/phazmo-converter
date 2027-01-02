pub mod audio_undo;
pub mod batch_tags;
pub mod beam;
pub(crate) mod child_job;
pub mod clips;
pub mod downloader;
pub mod file_edit;
pub mod identify;
pub mod lan;
pub mod library;
pub mod library_export;
pub mod local_media;
pub mod lyrics_store;
pub mod models;
pub(crate) mod parallel;
pub mod pictures;
pub mod playlists;
pub mod preview;
pub mod recycle;
pub mod report;
pub mod smtc;
pub mod soundcloud;
pub mod storage;
pub mod tag_journal;
mod taskbar;
pub mod temp_files;
pub mod tempo_key;
pub mod thumb_server;
#[cfg(target_os = "windows")]
mod toast;
pub mod trace;
pub mod tracklist;
pub mod universal;
pub mod updater;
pub mod usage;
pub mod usb_export;

use crate::downloader::control::QueueControl;
use crate::downloader::engine::run_download_batch;
use crate::downloader::ffmpeg::{background_ffmpeg, clock_seconds, detect_ffmpeg, download_ffmpeg};
use crate::downloader::metadata::{detect_mime_type, musical_tags, open_tagged, MAX_COVER_BYTES};
use crate::downloader::musical_key;
use crate::downloader::speed::ProgressThrottle;
use crate::downloader::quality::{analyze_audio_file, AudioQualityReport};
use crate::downloader::waveform::compute_waveform_peaks_ffmpeg;
use crate::downloader::workfiles::InUse;
use crate::models::{
    AppConfig, AudioFormat, AudioQuality, DownloadBatchRequest, DuplicateStatus, FfmpegStatus, ResolveResult, StreamProtocol, TrackInfo,
};
use crate::soundcloud::api::SoundCloudClient;
use crate::storage::config::{load_config, reload_if_unread, save_config};
use crate::storage::dedup::DuplicateArchive;
use crate::universal::daemon::WarmYtDlpDaemon;
use crate::universal::ytdlp::{hash_str_to_u64, is_soundcloud_url, resolve_universal};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::sync::RwLock;

// Used by other modules under these names
pub(crate) use library::get_library_track;
pub(crate) use preview::{preview_cache_path, prune_audio_cache_lru};

const IMAGE_EXTS: &[&str] = &["jpg", "jpeg", "png", "webp", "gif", "bmp"];

fn path_ext_lower(p: &std::path::Path) -> String {
    p.extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_lowercase())
        .unwrap_or_default()
}

/// Cancel tokens of one running batch: (queue job id, flag shared with the engine).
type BatchCancelTokens = Arc<Vec<(String, Arc<AtomicBool>)>>;

pub struct AppState {
    pub sc: Arc<SoundCloudClient>,
    pub daemon: Arc<WarmYtDlpDaemon>,
    pub config: Arc<RwLock<AppConfig>>,
    pub archive: Arc<RwLock<DuplicateArchive>>,
    active_batches: Arc<std::sync::Mutex<Vec<BatchCancelTokens>>>,
    pub tray_notified: Arc<AtomicBool>,
    pub library_cache: library::LibraryCache,
    /// Folder shown in the Library tab (path, with subfolders); None while the tab is not visible.
    pub library_watch: std::sync::Mutex<Option<(String, bool)>>,
    pub beam: Arc<beam::BeamServerState>,
    pub in_flight_cache: preview::InFlightMap,
    pub queue: Arc<QueueControl>,
    /// Keeps the downloaded audio of the deck track in the temp folder while it is open.
    deck_audio: std::sync::Mutex<Option<InUse>>,
}

impl AppState {
    async fn forget_library_entries(&self, paths: &[String]) {
        let mut cache = self.library_cache.write().await;
        for p in paths {
            cache.remove(p);
        }
    }

    fn is_downloading(&self) -> bool {
        !self.active_batches.lock().unwrap_or_else(|e| e.into_inner()).is_empty()
    }

    /// Windows does not rename or delete a folder while one inside of it is watched. Returns what was watched.
    fn stop_watching(&self, folder: &Path) -> Option<(String, bool)> {
        let key = |path: &str| playlists::dir_key(path) + "\\";
        let mut watch = self.library_watch.lock().unwrap_or_else(|e| e.into_inner());
        let stopped = watch.take_if(|(dir, _)| key(dir).starts_with(&key(&folder.to_string_lossy())));
        drop(watch);
        if stopped.is_some() {
            library::wake_watcher();
        }
        stopped
    }

    fn watch_again(&self, place: Option<(String, bool)>) {
        let mut watch = self.library_watch.lock().unwrap_or_else(|e| e.into_inner());
        if watch.is_none() && place.is_some() {
            *watch = place;
            library::wake_watcher();
        }
    }

    fn cancel_jobs(&self, matches: impl Fn(&str) -> bool) {
        let batches = self.active_batches.lock().unwrap_or_else(|e| e.into_inner());
        for (id, flag) in batches.iter().flat_map(|b| b.iter()) {
            if matches(id) {
                flag.store(true, Ordering::Relaxed);
            }
        }
    }
}

/// False while the window is in the tray or minimized.
static PAGE_SHOWN: AtomicBool = AtomicBool::new(true);

/// WebView2 calls the page visible even in the tray, so the page is told when it can stop its animations.
fn tell_page_shown(app: &AppHandle, shown: bool) {
    if PAGE_SHOWN.swap(shown, Ordering::Relaxed) != shown {
        library::wake_watcher();
        let _ = app.emit("window-shown", shown);
    }
}

/// Stops the GPU compositor of the page while the window is in the tray. The page itself is not suspended
/// (`TrySuspend`), because that would stop the music too.
fn set_webview_awake(app: &AppHandle, awake: bool) {
    #[cfg(target_os = "windows")]
    if let Some(window) = app.get_webview_window("main") {
        use webview2_com::Microsoft::Web::WebView2::Win32::{
            ICoreWebView2_19, COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW, COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL,
        };
        use windows_core::Interface;
        let _ = window.with_webview(move |webview| {
            let controller = webview.controller();
            let level = if awake { COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL } else { COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW };
            // SAFETY: Tauri runs this on the thread that owns the WebView
            unsafe {
                let _ = controller.SetIsVisible(awake);
                // Missing in old WebView2 versions
                let _ = controller
                    .CoreWebView2()
                    .and_then(|page| page.cast::<ICoreWebView2_19>())
                    .and_then(|page| page.SetMemoryUsageTargetLevel(level));
            }
        });
    }
    #[cfg(not(target_os = "windows"))]
    let _ = (app, awake);
}

/// How long the window has to stay in the tray before its memory is given back.
const TRAY_TRIM_DELAY: std::time::Duration = std::time::Duration::from_secs(4);

fn is_in_tray(app: &AppHandle) -> bool {
    app.get_webview_window("main").is_some_and(|w| !w.is_visible().unwrap_or(true))
}

/// Not while a song plays, which could stutter, and not during downloads.
fn trim_memory(app: &AppHandle) {
    let is_downloading = !app.state::<AppState>().active_batches.lock().unwrap_or_else(|e| e.into_inner()).is_empty();
    if !is_in_tray(app) || smtc::is_playing() || is_downloading {
        return;
    }
    #[cfg(target_os = "windows")]
    if let Some(window) = app.get_webview_window("main") {
        // SAFETY: Tauri runs this on the thread that owns the WebView
        let _ = window.with_webview(|webview| drop(unsafe { empty_working_sets(&webview.environment()) }));
    }
}

/// Hands the memory that Phazmo and its WebView2 do not touch now back to Windows; it comes back as it is used.
#[cfg(target_os = "windows")]
unsafe fn empty_working_sets(environment: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Environment) -> windows_core::Result<()> {
    use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Environment8;
    use windows::Win32::{
        Foundation::CloseHandle,
        System::{
            ProcessStatus::EmptyWorkingSet,
            Threading::{GetCurrentProcess, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SET_QUOTA},
        },
    };
    use windows_core::Interface;
    let _ = EmptyWorkingSet(GetCurrentProcess());
    let processes = environment.cast::<ICoreWebView2Environment8>()?.GetProcessInfos()?;
    let mut count = 0;
    processes.Count(&mut count)?;
    for i in 0..count {
        let mut pid = 0;
        processes.GetValueAtIndex(i)?.ProcessId(&mut pid)?;
        if let Ok(process) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SET_QUOTA, false, pid as u32) {
            let _ = EmptyWorkingSet(process);
            let _ = CloseHandle(process);
        }
    }
    Ok(())
}

fn show_main_window(app: &AppHandle) {
    set_webview_awake(app, true);
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
        tell_page_shown(app, true);
    }
}

/// Let the UI save its queue, then stop downloads and the Python worker before exiting.
pub(crate) fn quit_app(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let _ = app.emit("app-quitting", ());
        tokio::time::sleep(std::time::Duration::from_millis(150)).await;
        let st = app.state::<AppState>();
        let is_downloading = !st.active_batches.lock().unwrap_or_else(|e| e.into_inner()).is_empty();
        st.cancel_jobs(|_| true);
        if is_downloading {
            // A running batch saves the history only now and then
            let archive = st.archive.read().await.clone();
            let _ = tokio::task::spawn_blocking(move || archive.save()).await;
        }
        let (beam, library_cache) = (st.beam.clone(), st.library_cache.clone());
        let _ = tokio::task::spawn_blocking(move || {
            library::save_cache(&library_cache);
            universal::matches::save_pending();
            beam.save_pending();
        })
        .await;
        st.daemon.shutdown().await;
        app.exit(0);
    });
}

#[tauri::command]
fn detect_installed_browsers() -> Vec<crate::universal::ytdlp::BrowserCookieSource> {
    crate::universal::ytdlp::detect_installed_browsers()
}

#[tauri::command]
async fn get_config(state: State<'_, AppState>) -> Result<AppConfig, String> {
    let reloaded = tokio::task::spawn_blocking(reload_if_unread).await.map_err(|e| e.to_string())?;
    if let Some(config) = reloaded {
        state.sc.set_oauth_token(config.oauth_token.clone()).await;
        universal::matches::set_enabled(config.remember_matches);
        use_audio_settings(&config);
        *state.config.write().await = config;
    }
    Ok(state.config.read().await.clone())
}

/// Where new songs of a watched playlist go. `None` or an empty name: a folder named after the playlist.
#[tauri::command]
async fn set_watched_playlist_folder(state: State<'_, AppState>, url: String, folder_name: Option<String>) -> Result<AppConfig, String> {
    let name = folder_name.map(|name| name.trim().to_string()).filter(|name| !name.is_empty());
    let mut guard = state.config.write().await;
    let mut config = guard.clone();
    let playlist = config.watched_playlists.iter_mut().find(|w| w.url == url).ok_or("This playlist is not watched any more.")?;
    playlist.folder_name = name.map(|name| soundcloud::api::sanitize_filename(&name));
    let to_save = config.clone();
    tokio::task::spawn_blocking(move || save_config(&to_save)).await.map_err(|e| e.to_string())??;
    *guard = config.clone();
    Ok(config)
}

fn use_audio_settings(config: &AppConfig) {
    downloader::musical_key::set_tag_style(config.key_tag);
    downloader::analysis::set_bpm_range(&config.bpm_range);
}

#[tauri::command]
async fn update_config(state: State<'_, AppState>, mut config: AppConfig) -> Result<AppConfig, String> {
    let mut guard = state.config.write().await;
    // Owned by the backend: the UI may still hold an expired value
    config.cached_client_id = guard.cached_client_id.clone();
    let cfg_to_save = config.clone();
    tokio::task::spawn_blocking(move || save_config(&cfg_to_save))
        .await
        .map_err(|e| e.to_string())??;
    state.sc.set_oauth_token(config.oauth_token.clone()).await;
    universal::matches::set_enabled(config.remember_matches);
    use_audio_settings(&config);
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

async fn resolve_link(state: &AppState, url: &str, split: bool) -> Result<ResolveResult, String> {
    if is_soundcloud_url(url) {
        let res = state
            .sc
            .resolve(url, split)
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
        Ok(res)
    } else {
        resolve_universal(&state.sc.http, Some(&state.daemon), url, split).await
    }
}

#[tauri::command]
async fn resolve_url(
    state: State<'_, AppState>,
    url: String,
    output_dir: Option<String>,
    smart_artist_split: Option<bool>,
    create_playlist_subfolder: Option<bool>,
    playlist_folder: Option<String>,
) -> Result<ResolveResult, String> {
    let cfg = state.config.read().await.clone();
    let split = smart_artist_split.unwrap_or(cfg.smart_artist_split);
    let out_dir = output_dir.unwrap_or(cfg.output_dir.clone());
    let use_sub = create_playlist_subfolder.unwrap_or(cfg.create_playlist_subfolder);

    let started = std::time::Instant::now();
    let found = resolve_link(&state, &url, split).await;
    trace::event("resolve", serde_json::json!({ "ms": trace::ms(started), "error": found.as_ref().err() }));
    let mut result = found?;

    // Run 3-layer duplicate detection
    let pl_sub = if result.kind != "track" && use_sub {
        // Downloads of a watched playlist may go to a folder with another name
        Some(playlist_folder.filter(|name| !name.trim().is_empty()).unwrap_or_else(|| result.title.clone()))
    } else {
        None
    };
    let (archive, cache) = (state.archive.clone(), state.library_cache.clone());
    tokio::task::spawn_blocking(move || {
        // A copy, so a slow folder does not hold up downloads that want to add to the history
        let mut known = archive.blocking_read().clone();
        // Asked only now: right after the start the line above waits until the history is read
        if storage::json_file::is_unread(&DuplicateArchive::archive_path()) {
            let mut archive = archive.blocking_write();
            archive.reload_if_unread();
            known = archive.clone();
        }
        result.duplicate_count = known.annotate_tracks(&mut result.tracks, &PathBuf::from(out_dir), pl_sub.as_deref(), |path, meta| {
            library::cached_artist(&cache, path, meta)
        });
        result
    })
    .await
    .map_err(|e| e.to_string())
}

/// The same check for tracks that are already open, after the user has chosen another folder.
#[tauri::command]
async fn check_duplicates(
    state: State<'_, AppState>,
    mut tracks: Vec<TrackInfo>,
    output_dir: String,
    playlist_folder: Option<String>,
) -> Result<Vec<DuplicateStatus>, String> {
    let known = state.archive.read().await.clone();
    let cache = state.library_cache.clone();
    tokio::task::spawn_blocking(move || {
        known.annotate_tracks(&mut tracks, &PathBuf::from(output_dir), playlist_folder.as_deref(), |path, meta| {
            library::cached_artist(&cache, path, meta)
        });
        tracks.into_iter().map(|t| t.duplicate_status).collect()
    })
    .await
    .map_err(|e| e.to_string())
}

/// Why a task ended without a result.
fn task_error(e: tokio::task::JoinError) -> String {
    let Ok(panic) = e.try_into_panic() else { return "The download was stopped.".into() };
    let text = panic.downcast_ref::<String>().map(String::as_str).or_else(|| panic.downcast_ref::<&str>().copied());
    format!("Unexpected error: {}", text.unwrap_or("unknown"))
}

#[tauri::command]
async fn start_download(
    app: AppHandle,
    state: State<'_, AppState>,
    request: DownloadBatchRequest,
) -> Result<(), String> {
    // Every track has its own cancel token, so one can be cancelled without touching the others
    // and an old cancelling batch can never affect a newly started one.
    let mut request = request;
    let tokens: BatchCancelTokens = Arc::new(
        request
            .tracks
            .iter_mut()
            .map(|t| {
                let id = t.job_id.get_or_insert_with(|| uuid::Uuid::new_v4().to_string());
                (id.clone(), Arc::new(AtomicBool::new(false)))
            })
            .collect(),
    );
    let batches = state.active_batches.clone();
    batches.lock().unwrap_or_else(|e| e.into_inner()).push(tokens.clone());
    let cancel_flags: Vec<_> = tokens.iter().map(|(_, flag)| flag.clone()).collect();
    let sc = state.sc.clone();
    let daemon = state.daemon.clone();
    let archive = state.archive.clone();
    let queue = state.queue.clone();
    let app_clone = app.clone();

    tokio::spawn(async move {
        let app_emit = app_clone.clone();
        let throttle = std::sync::Mutex::new(ProgressThrottle::default());
        let batch = run_download_batch(sc, daemon, archive, queue, cancel_flags, request, move |ev| {
            let passes = throttle.lock().unwrap_or_else(|e| e.into_inner()).passes(&ev, std::time::Instant::now());
            if passes {
                let _ = app_emit.emit("download-progress", ev);
            }
        });
        // In its own task, so the page hears about the end of the batch even after a panic
        let res = tokio::spawn(batch).await.unwrap_or_else(|e| Err(task_error(e)));
        batches
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .retain(|b| !Arc::ptr_eq(b, &tokens));
        let _ = app_clone.emit("download-batch-finished", res.err());
    });

    Ok(())
}

#[tauri::command]
async fn cancel_downloads(state: State<'_, AppState>) -> Result<(), String> {
    state.cancel_jobs(|_| true);
    Ok(())
}

/// Pause: tracks already started finish, the others wait.
#[tauri::command]
fn set_queue_paused(state: State<'_, AppState>, paused: bool) {
    state.queue.set_paused(paused);
}

/// Disk space a download will take, learned from the files saved so far, and what the drive has left.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct SpaceEstimate {
    needed_bytes: u64,
    /// Unknown on some network drives
    free_bytes: Option<u64>,
}

fn queue_file_paths() -> (PathBuf, PathBuf) {
    let dir = storage::config::app_config_dir();
    (dir.join("queue.json"), dir.join("queue_state.json"))
}

/// The unfinished queue is kept in two files: the full list, written once, and the small list of
/// what changed since then.
#[tauri::command]
async fn save_queue(base: Option<String>, state: String) -> Result<(), String> {
    tokio::task::spawn_blocking(move || {
        let (base_path, state_path) = queue_file_paths();
        if let Some(base) = base {
            storage::json_file::write_atomic(&base_path, &base)?;
        }
        storage::json_file::write_atomic(&state_path, &state)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn load_queue() -> (Option<String>, Option<String>) {
    tokio::task::spawn_blocking(|| {
        let (base, state) = queue_file_paths();
        let saved = (storage::json_file::load(&base), storage::json_file::load(&state));
        // The two files belong together: without one, the other must not be used or replaced
        if storage::json_file::is_unread(&base) || storage::json_file::is_unread(&state) {
            storage::json_file::set_unread(&base, true);
            storage::json_file::set_unread(&state, true);
            return (None, None);
        }
        (saved.0.value(), saved.1.value())
    })
    .await
    .unwrap_or_default()
}

/// Problems with the settings or history files found at start.
#[tauri::command]
async fn get_storage_notices(state: State<'_, AppState>) -> Result<Vec<String>, String> {
    // The history is read in the background and may have something to tell
    drop(state.archive.read().await);
    Ok(storage::json_file::notices())
}

#[tauri::command]
async fn clear_saved_queue() {
    let (base, state) = queue_file_paths();
    // A queue that could not be read is still the user's
    if storage::json_file::is_unread(&base) || storage::json_file::is_unread(&state) {
        return;
    }
    let _ = tokio::fs::remove_file(base).await;
    let _ = tokio::fs::remove_file(state).await;
}

/// Does nothing unless the user wants these files.
#[tauri::command]
async fn write_playlist_file(
    state: State<'_, AppState>,
    output_dir: String,
    title: String,
    entries: Vec<storage::playlist_file::PlaylistEntry>,
) -> Result<usize, String> {
    if !state.config.read().await.write_playlist_m3u8 {
        return Ok(0);
    }
    tokio::task::spawn_blocking(move || storage::playlist_file::write(&PathBuf::from(output_dir), &title, &entries))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn estimate_download_size(
    state: State<'_, AppState>,
    seconds: f64,
    format: AudioFormat,
    quality: AudioQuality,
    normalize: bool,
    flac_level: u8,
    dir: String,
) -> Result<SpaceEstimate, String> {
    let per_sec = {
        let sizes = state.queue.sizes.lock().unwrap_or_else(|e| e.into_inner());
        sizes.bytes_per_sec(&format, &quality, normalize, flac_level)
    };
    let free_bytes =
        tokio::task::spawn_blocking(move || crate::downloader::sizes::free_space(std::path::Path::new(&dir)))
            .await
            .map_err(|e| e.to_string())?;
    Ok(SpaceEstimate { needed_bytes: (seconds.max(0.0) * per_sec) as u64, free_bytes })
}

#[tauri::command]
async fn cancel_track(state: State<'_, AppState>, job_id: String) -> Result<(), String> {
    state.cancel_jobs(|id| id == job_id);
    Ok(())
}

#[tauri::command]
async fn clear_duplicate_archive(state: State<'_, AppState>) -> Result<(), String> {
    let archive = state.archive.clone();
    tokio::task::spawn_blocking(move || archive.blocking_write().clear()).await.map_err(|e| e.to_string())?
}

#[tauri::command]
async fn compute_waveform_peaks(
    path: Option<String>,
    track_id: Option<u64>,
) -> Result<Vec<u8>, String> {
    let target = preview::audio_path(path, track_id).ok_or("Missing path or track_id")?;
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
        .ok_or_else(|| "No waveform samples available".to_string())?;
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

fn data_url(mime: &str, data: &[u8]) -> String {
    format!("data:{};base64,{}", mime, encode_base64(data))
}

pub(crate) fn encode_base64(input: &[u8]) -> String {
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

/// Link to the page a downloaded file came from, as saved in its comment tag.
#[tauri::command]
async fn read_source_link(path: String) -> Result<Option<String>, String> {
    tokio::task::spawn_blocking(move || {
        crate::downloader::metadata::read_source_link(std::path::Path::new(&path))
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
async fn read_local_audio(path: String) -> Result<tauri::ipc::Response, String> {
    let p = PathBuf::from(path.trim());
    local_media::check_local_path(&p)?;
    let meta = tokio::fs::metadata(&p)
        .await
        .map_err(|e| format!("Could not open the file: {}", e))?;
    local_media::validate_playable(&p, &meta)?;
    let bytes = tokio::fs::read(&p)
        .await
        .map_err(|e| format!("Could not open the file: {}", e))?;
    Ok(tauri::ipc::Response::new(bytes))
}

#[derive(Default)]
struct LocalTags {
    title: String,
    artist: String,
    album: Option<String>,
    year: Option<u32>,
    duration_ms: u64,
    artwork_url: Option<String>,
    bpm: Option<f64>,
    initial_key: Option<String>,
    source_link: Option<String>,
}

fn read_local_tags(path: &std::path::Path) -> LocalTags {
    use lofty::prelude::*;
    let mut found = LocalTags::default();
    let Ok((file, mp4_tempo)) = open_tagged(path, lofty::config::ParseOptions::new()) else { return found };
    found.duration_ms = file.properties().duration().as_millis() as u64;
    let Some(tag) = file.primary_tag().or_else(|| file.first_tag()) else { return found };
    let text = |v: Option<std::borrow::Cow<'_, str>>| v.unwrap_or_default().trim().to_string();
    found.title = text(tag.title());
    found.artist = text(tag.artist());
    found.album = Some(text(tag.album())).filter(|a| !a.is_empty());
    found.year = tag.year();
    found.source_link = downloader::metadata::read_source_link(path);
    let (bpm, key) = musical_tags(tag, mp4_tempo);
    (found.bpm, found.initial_key) = (bpm, key.map(|k| musical_key::label(&k)));
    let cover = tag.pictures().first().filter(|pic| (1..=2_000_000).contains(&pic.data().len()));
    found.artwork_url = cover.map(|pic| data_url(pic.mime_type().map_or("image/jpeg", |m| m.as_str()), pic.data()));
    found
}

/// Length from what FFmpeg prints about a file.
async fn ffmpeg_duration_ms(path: &std::path::Path) -> Option<u64> {
    let out = child_job::output(background_ffmpeg(&detect_ffmpeg().await.path?).arg("-i").arg(path)).await.ok()?;
    let text = String::from_utf8_lossy(&out.stderr);
    let seconds = text.lines().find_map(|line| clock_seconds(line.trim_start().strip_prefix("Duration:")?))?;
    Some((seconds * 1000.0).round() as u64)
}

#[tauri::command]
async fn resolve_local_file(path: String) -> Result<ResolveResult, String> {
    use crate::models::{DuplicateStatus, StreamCandidate, StreamCodec, StreamKind};
    use crate::soundcloud::api::sanitize_filename;

    let p = PathBuf::from(path.trim());
    if !p.is_file() {
        return Err("File not found on disk.".into());
    }
    let ext = path_ext_lower(&p);
    let allowed = ["mp4", "mkv", "webm", "wav", "flac", "mp3", "m4a", "ogg", "opus"];
    if !allowed.contains(&ext.as_str()) {
        return Err(format!("Unsupported file format (.{})", ext));
    }
    let stem = p.file_stem().and_then(|s| s.to_str()).unwrap_or("Local Audio").to_string();

    let file = p.clone();
    let LocalTags { mut title, mut artist, mut album, year, mut duration_ms, artwork_url, bpm, initial_key, source_link } =
        tokio::task::spawn_blocking(move || read_local_tags(&file)).await.map_err(|e| e.to_string())?;
    // Video containers
    if duration_ms == 0 {
        duration_ms = ffmpeg_duration_ms(&p).await.unwrap_or(0);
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

    let stream = StreamCandidate {
        kind: StreamKind::Original,
        protocol: StreamProtocol::Progressive,
        codec,
        bitrate_kbps: 0,
        url: format!("local::{}", p.to_string_lossy()),
        badge: format!("LOCAL · {}", ext.to_uppercase()),
        is_original_download: true,
    };

    let track = TrackInfo {
        id: hash_str_to_u64(&p.to_string_lossy()),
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
        bpm,
        initial_key,
        source_url: source_link,
    };

    Ok(ResolveResult {
        kind: "track".into(),
        title,
        artist,
        artwork_url,
        permalink_url: p.to_string_lossy().to_string(),
        tracks: vec![track],
        duplicate_count: 0,
        missing_count: 0,
    })
}

#[tauri::command]
async fn analyze_audio_quality(
    path: Option<String>,
    track_id: Option<u64>,
    include_spectrogram: Option<bool>,
) -> Result<AudioQualityReport, String> {
    let file = preview::audio_path(path, track_id).ok_or("Missing path or trackId.")?;
    let ff = detect_ffmpeg()
        .await
        .path
        .ok_or_else(|| "FFmpeg is required for spectrum analysis.".to_string())?;
    analyze_audio_file(&ff, &file, include_spectrogram.unwrap_or(true)).await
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
    if meta.len() > MAX_COVER_BYTES as u64 {
        return Err("Image is larger than 8 MB.".into());
    }
    let bytes = tokio::fs::read(&p)
        .await
        .map_err(|e| format!("Failed to read image: {}", e))?;
    if bytes.is_empty() {
        return Err("Image file is empty.".into());
    }
    Ok(data_url(detect_mime_type(&bytes).as_str(), &bytes))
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

/// Text for a bug report without titles, links, addresses and the account name. The UI shows it before copying.
#[tauri::command]
async fn get_problem_report(state: State<'_, AppState>) -> Result<String, String> {
    let cfg = state.config.read().await.clone();
    let deps = get_core_dependencies().await;
    let versions = report::Versions { windows: report::windows_version(), ffmpeg: deps.ffmpeg_version, ytdlp: deps.ytdlp_version };
    tokio::task::spawn_blocking(move || report::collect(&cfg, &versions)).await.map_err(|e| e.to_string())
}

#[tauri::command]
async fn update_ytdlp_now(state: State<'_, AppState>) -> Result<String, String> {
    crate::universal::ytdlp::force_update_ytdlp(&state.sc.http).await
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

#[tauri::command]
async fn analyze_bpm_key(
    state: State<'_, AppState>,
    path: Option<String>,
    track_id: Option<u64>,
    write_tags: bool,
) -> Result<crate::downloader::analysis::TrackMusicalAnalysis, String> {
    let p = preview::audio_path(path, track_id).ok_or("Missing path or trackId.")?;
    if !p.exists() || !p.is_file() {
        return Err("Audio file not found.".into());
    }
    let ff = detect_ffmpeg()
        .await
        .path
        .ok_or_else(|| "FFmpeg not installed.".to_string())?;
    if !write_tags {
        return crate::downloader::analysis::analyze_track_musical(&ff, &p).await;
    }
    let res = tempo_key::analyze_and_tag(&ff, &p).await?;
    state.forget_library_entries(&[p.to_string_lossy().to_string()]).await;
    Ok(res)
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
async fn get_beam_status(state: State<'_, AppState>) -> Result<Option<beam::BeamStatus>, String> {
    Ok(state.beam.status().await)
}

#[tauri::command]
async fn stage_dropped_local_file(request: tauri::ipc::Request<'_>) -> Result<String, String> {
    let name = request.headers().get("x-filename").and_then(|v| v.to_str().ok()).unwrap_or("dropped_audio.mp3");
    let path_obj = PathBuf::from(local_media::decode_component(name));
    let ext = Some(path_ext_lower(&path_obj)).filter(|e| !e.is_empty()).unwrap_or_else(|| "mp3".into());
    if !local_media::is_playable_ext(&ext) {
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
    let temp_dir = temp_files::temp_dir();
    tokio::fs::create_dir_all(&temp_dir)
        .await
        .map_err(|e| e.to_string())?;
    let dest = temp_dir.join(format!("drop_{}_{}.{}", uuid::Uuid::new_v4().simple(), safe_stem, ext));
    tokio::fs::write(&dest, bytes)
        .await
        .map_err(|e| format!("Failed staging dropped file: {}", e))?;
    Ok(dest.to_string_lossy().to_string())
}

/// The user picked or approved a recording for `spec` (`artist|||title|||seconds`).
#[tauri::command]
async fn confirm_match(spec: String, source: universal::matches::SourceMatch, replaced: Option<String>) {
    universal::matches::confirm(&spec, &source, replaced.as_deref());
}

#[tauri::command]
async fn clear_matches() -> Result<(), String> {
    universal::matches::clear()
}

/// Address of the recording a downloaded file was made from.
#[tauri::command]
async fn read_audio_source(path: String) -> Option<String> {
    tokio::task::spawn_blocking(move || {
        let info = crate::downloader::metadata::read_source_info(std::path::Path::new(&path));
        info.audio.or(info.link)
    })
    .await
    .ok()
    .flatten()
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

/// The window is opaque, so Windows can show it without blending. Only the glass effect makes it see-through,
/// the same way `"transparent": true` would.
#[cfg(target_os = "windows")]
fn apply_window_glass(window: &tauri::WebviewWindow, enabled: bool) -> bool {
    use tauri::window::Color;
    use windows::Win32::Graphics::{
        Dwm::{DwmEnableBlurBehindWindow, DWM_BB_BLURREGION, DWM_BB_ENABLE, DWM_BLURBEHIND},
        Gdi::{CreateRectRgn, DeleteObject},
    };
    static IS_GLASS: AtomicBool = AtomicBool::new(false);
    if IS_GLASS.load(Ordering::Relaxed) == enabled {
        return enabled;
    }
    // Mica needs Windows 11 (build >= 22000)
    let is_glass = enabled && window_vibrancy::apply_mica(window, Some(true)).is_ok();
    if !is_glass {
        let _ = window_vibrancy::clear_mica(window);
    }
    if let Ok(hwnd) = window.hwnd() {
        // SAFETY: the region lives until the call is over
        unsafe {
            // An empty region: nothing is blurred, but the alpha of the page counts
            let region = CreateRectRgn(0, 0, -1, -1);
            let blur = DWM_BLURBEHIND {
                dwFlags: DWM_BB_ENABLE | DWM_BB_BLURREGION,
                fEnable: is_glass.into(),
                hRgnBlur: region,
                fTransitionOnMaximized: false.into(),
            };
            let _ = DwmEnableBlurBehindWindow(hwnd, &blur);
            let _ = DeleteObject(region.into());
        }
    }
    // The solid one is `backgroundColor` in tauri.conf.json
    let _ = window.set_background_color(Some(if is_glass { Color(0, 0, 0, 0) } else { Color(0x0c, 0x0c, 0x10, 0xff) }));
    IS_GLASS.store(is_glass, Ordering::Relaxed);
    is_glass
}

/// `false` makes the page solid.
#[tauri::command]
async fn set_window_glass(window: tauri::WebviewWindow, enabled: bool) -> Result<bool, String> {
    #[cfg(target_os = "windows")]
    {
        Ok(apply_window_glass(&window, enabled))
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (window, enabled);
        Ok(false)
    }
}

/// Folder with the settings, lyrics, playlists and pictures.
#[tauri::command]
fn get_app_data_dir() -> Result<String, String> {
    Ok(storage::config::app_config_dir().to_string_lossy().into_owned())
}

#[tauri::command]
async fn open_app_data_dir() -> Result<(), String> {
    open_folder(get_app_data_dir()?).await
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
        std::process::Command::new("explorer")
            .arg(recycle::plain_path(&canonical.to_string_lossy()))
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

const TRAY_ID: &str = "phazmo-tray";
const TRAY_TOOLTIP: &str = "Phazmo";
/// Windows shows no more UTF-16 units than this.
const MAX_TRAY_TOOLTIP: usize = 127;

/// One line that fits. An empty text gives the name of the app.
fn tray_tooltip(text: &str) -> String {
    let text = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if text.is_empty() {
        return TRAY_TOOLTIP.into();
    }
    if text.encode_utf16().count() <= MAX_TRAY_TOOLTIP {
        return text;
    }
    let mut left = MAX_TRAY_TOOLTIP - 1; // for the dots
    let fits = |c: &char| left.checked_sub(c.len_utf16()).map(|rest| left = rest).is_some();
    let cut: String = text.chars().take_while(fits).collect();
    format!("{}…", cut.trim_end())
}

/// Text at the tray icon: the song that plays or the state of the downloads.
#[tauri::command]
fn set_tray_tooltip(app: tauri::AppHandle, tooltip: String) -> Result<(), String> {
    let tray = app.tray_by_id(TRAY_ID).ok_or("There is no tray icon.")?;
    tray.set_tooltip(Some(tray_tooltip(&tooltip))).map_err(|e| e.to_string())
}

/// Close (×) hides the window to the tray, so downloads keep running. A left click on the icon brings it
/// back, the right-click menu also controls playback, which the page does (`tray-play-pause`, `tray-next`).
fn build_tray(app: &tauri::App) -> tauri::Result<()> {
    use tauri::menu::{Menu, MenuItem};
    use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
    let open_item = MenuItem::with_id(app, "tray_open", "Open Phazmo", true, None::<&str>)?;
    let play_item = MenuItem::with_id(app, "tray_play_pause", "Play / Pause", true, None::<&str>)?;
    let next_item = MenuItem::with_id(app, "tray_next", "Next Track", true, None::<&str>)?;
    let quit_item = MenuItem::with_id(app, "tray_quit", "Quit Phazmo", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open_item, &play_item, &next_item, &quit_item])?;
    let mut tray = TrayIconBuilder::with_id(TRAY_ID)
        .tooltip(TRAY_TOOLTIP)
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "tray_open" => show_main_window(app),
            "tray_play_pause" => drop(app.emit("tray-play-pause", ())),
            "tray_next" => drop(app.emit("tray-next", ())),
            "tray_quit" => quit_app(app.clone()),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            let left_click = matches!(
                event,
                TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. }
            );
            if left_click {
                show_main_window(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon().cloned() {
        tray = tray.icon(icon);
    }
    tray.build(app)?;
    Ok(())
}

/// The start of the window comes before the first connection to YouTube.
const PREWARM_DELAY: std::time::Duration = std::time::Duration::from_secs(1);
const PRUNE_DELAY: std::time::Duration = std::time::Duration::from_secs(12);

/// The window opens without waiting for the download history. The lock is taken before this returns, so whoever
/// needs the history waits until it is read, and nobody can use or save an empty one in its place.
fn load_archive_in_background() -> Arc<RwLock<DuplicateArchive>> {
    let archive = Arc::new(RwLock::new(DuplicateArchive::default()));
    let mut guard = archive.clone().try_write_owned().expect("nobody else has the lock yet");
    tauri::async_runtime::spawn_blocking(move || match std::panic::catch_unwind(DuplicateArchive::load) {
        Ok(saved) => *guard = saved,
        // Never replace a file with a history that was not read
        Err(_) => storage::json_file::set_unread(&DuplicateArchive::archive_path(), true),
    });
    archive
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Log any unexpected Rust panic to %APPDATA%\SoundDrop\crash.log instead of dying silently
    std::panic::set_hook(Box::new(|info| {
        let log_dir = storage::config::app_config_dir();
        let _ = std::fs::create_dir_all(&log_dir);
        let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
        let msg = format!("[Phazmo Panic] {} v{} {}\n", report::utc_stamp(now), env!("CARGO_PKG_VERSION"), info);
        let _ = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(log_dir.join("crash.log"))
            .and_then(|mut f| std::io::Write::write_all(&mut f, msg.as_bytes()));
    }));

    child_job::init();

    let cfg = load_config();
    universal::matches::set_enabled(cfg.remember_matches);
    use_audio_settings(&cfg);
    let sc = Arc::new(SoundCloudClient::new(
        cfg.cached_client_id.clone(),
        cfg.oauth_token.clone(),
    ));
    let archive = load_archive_in_background();
    let daemon = Arc::new(WarmYtDlpDaemon::new());
    let daemon_prewarm = daemon.clone();
    let http_prewarm = sc.http.clone();
    let state = AppState {
        sc,
        daemon,
        config: Arc::new(RwLock::new(cfg)),
        archive,
        active_batches: Arc::new(std::sync::Mutex::new(Vec::new())),
        tray_notified: Arc::new(AtomicBool::new(false)),
        library_cache: Default::default(),
        library_watch: std::sync::Mutex::new(None),
        beam: Arc::new(beam::BeamServerState::default()),
        in_flight_cache: Default::default(),
        queue: Arc::new(QueueControl::default()),
        deck_audio: std::sync::Mutex::new(None),
    };

    tauri::Builder::default()
        // Must stay first: a second launch only brings the running window to the front and exits
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| show_main_window(app)))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .register_asynchronous_uri_scheme_protocol(local_media::SCHEME, |_ctx, request, responder| {
            tauri::async_runtime::spawn_blocking(move || {
                responder.respond(local_media::respond(&request, tauri::is_dev()));
            });
        })
        .setup(|app| {
            app.state::<AppState>().beam.connect_window(app.handle().clone());
            // Later, so it does not compete for the disk with WebView2 and the first list of the library
            tauri::async_runtime::spawn(async {
                tokio::time::sleep(PRUNE_DELAY).await;
                let _ = tokio::task::spawn_blocking(|| {
                    prune_audio_cache_lru(&temp_files::temp_dir());
                    library::prune_thumbnails();
                })
                .await;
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
                    .unwrap_or(false);
                if glass_on {
                    apply_window_glass(&window, true);
                }
            }

            build_tray(app)?;
            smtc::start(app.handle());
            taskbar::start(app.handle());

            // Tell the UI why the queue waits (no internet, full disk) and when it goes on
            let handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                let mut hold = handle.state::<AppState>().queue.subscribe();
                while hold.changed().await.is_ok() {
                    let now = hold.borrow_and_update().clone();
                    let _ = handle.emit("queue-hold", now);
                }
            });

            // Pre-warm Arch 5 yt_dlp daemon silently in background (auto-bootstraps embedded Python once if needed)
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(PREWARM_DELAY).await;
                daemon_prewarm.ensure_ready_background(http_prewarm).await;
            });

            library::start_watcher(app.handle());
            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::Resized(_) = event {
                tell_page_shown(window.app_handle(), !window.is_minimized().unwrap_or(false));
            }
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
                tell_page_shown(window.app_handle(), false);
                set_webview_awake(window.app_handle(), false);
                let app = window.app_handle().clone();
                tauri::async_runtime::spawn(async move {
                    let st = app.state::<AppState>();
                    // Waits when the settings are being saved right now, so the last change counts
                    if !st.config.read().await.minimize_to_tray {
                        quit_app(app.clone());
                        return;
                    }
                    if !st.tray_notified.swap(true, Ordering::Relaxed) {
                        #[cfg(target_os = "windows")]
                        toast::show_running_in_background();
                    }
                    tokio::time::sleep(TRAY_TRIM_DELAY).await;
                    trim_memory(&app);
                });
            }
        })
        .manage(state)
        .manage(thumb_server::start())
        .invoke_handler(tauri::generate_handler![
            detect_installed_browsers,
            get_config,
            update_config,
            set_watched_playlist_folder,
            check_ffmpeg,
            install_ffmpeg,
            resolve_url,
            check_duplicates,
            start_download,
            cancel_downloads,
            cancel_track,
            set_queue_paused,
            estimate_download_size,
            save_queue,
            load_queue,
            clear_saved_queue,
            write_playlist_file,
            library::get_library_cover,
            clear_duplicate_archive,
            get_storage_notices,
            fetch_waveform,
            compute_waveform_peaks,
            crate::downloader::waveform::compute_spectral_waveform,
            crate::downloader::waveform::compute_waveform_slice,
            crate::downloader::analysis::analyze_track_structure,
            crate::downloader::quality::quick_audio_metrics,
            preview::load_audio_preview,
            preview::discard_preview_cache,
            library::list_library,
            library::list_library_folders,
            read_local_audio,
            library::reveal_in_explorer,
            resolve_local_file,
            library::delete_library_file,
            library::move_library_files,
            file_edit::rename_library_folder,
            file_edit::delete_library_folder,
            analyze_audio_quality,
            read_local_image_data_url,
            library::watch_library,
            read_source_link,
            read_audio_source,
            library::get_library_track,
            library::read_lyrics,
            library::fetch_lyrics,
            playlists::list_local_playlists,
            playlists::create_local_playlist,
            playlists::rename_local_playlist,
            playlists::delete_local_playlist,
            playlists::set_local_playlist_picture,
            pictures::save_playlist_cover,
            pictures::get_library_picture,
            pictures::set_folder_picture,
            playlists::add_tracks_to_local_playlist,
            playlists::remove_tracks_from_local_playlist,
            playlists::reorder_local_playlist,
            playlists::remove_collection_from_local_playlist,
            playlists::toggle_favorite_track,
            smtc::smtc_set_metadata,
            smtc::smtc_set_playback,
            smtc::smtc_clear,
            file_edit::replace_library_audio,
            confirm_match,
            clear_matches,
            get_core_dependencies,
            get_problem_report,
            update_ytdlp_now,
            set_window_glass,
            file_edit::read_file_tags,
            file_edit::save_file_tags,
            downloader::metadata::read_track_cover_base64,
            downloader::metadata::export_track_cover,
            downloader::metadata::set_track_cover_base64,
            file_edit::trim_local_file,
            file_edit::normalize_local_file,
            start_file_drag,
            batch_tags::preview_batch_tags,
            batch_tags::apply_batch_tags,
            batch_tags::list_batch_undo,
            batch_tags::undo_batch_tags,
            audio_undo::list_audio_undo,
            audio_undo::undo_audio_edits,
            tempo_key::analyze_files,
            tempo_key::cancel_analyze_files,
            tempo_key::set_bpm_key,
            tempo_key::scale_bpm,
            usb_export::estimate_usb_copy,
            usb_export::copy_to_usb,
            usb_export::cancel_usb_copy,
            usage::resource_usage,
            search_yt_sources,
            analyze_bpm_key,
            library_export::export_library_playlist,
            library_export::cancel_rekordbox_export,
            set_tray_tooltip,
            identify::identify_audio_track,
            clips::export_drag_slice,
            clips::analyze_clip_musical,
            tracklist::detect_track_chapters,
            tracklist::parse_chapter_list,
            tracklist::parse_tracklist,
            preview::prepare_audio_preview,
            start_beam_server,
            stop_beam_server,
            get_beam_status,
            stage_dropped_local_file,
            library::find_local_file_in_library,
            check_app_update,
            updater::is_portable_build,
            updater::install_app_update,
            updater::cancel_app_update,
            open_external_url,
            open_folder,
            get_app_data_dir,
            open_app_data_dir,
            thumb_server::get_thumb_server_url,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Phazmo");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn a_panic_becomes_an_error_text() {
        let error = |text: &'static str| async move { task_error(tokio::spawn(async move { panic!("{text}") }).await.unwrap_err()) };
        assert_eq!(error("no \"luck\"").await, "Unexpected error: no \"luck\"");
        assert_eq!(task_error(tokio::spawn(async { panic!("plain") }).await.unwrap_err()), "Unexpected error: plain");
        let stopped = tokio::spawn(std::future::pending::<()>());
        stopped.abort();
        assert_eq!(task_error(stopped.await.unwrap_err()), "The download was stopped.");
    }

    #[test]
    fn the_tray_tooltip_is_one_short_line() {
        assert_eq!(tray_tooltip(" \n"), "Phazmo");
        assert_eq!(tray_tooltip("A —\n Song "), "A — Song");
        assert_eq!(tray_tooltip(&"ż".repeat(127)), "ż".repeat(127));
        // An emoji takes two units and is never cut in half
        assert_eq!(tray_tooltip(&format!("a{}", "🔥".repeat(70))), format!("a{}…", "🔥".repeat(62)));
    }

    #[test]
    fn the_data_folder_is_the_one_with_the_settings() {
        let dir = PathBuf::from(get_app_data_dir().unwrap());
        assert_eq!(storage::config::config_path(), dir.join("config.json"));
        if std::env::var_os("PHAZMO_DATA_DIR").is_none() {
            assert!(dir.is_absolute() && dir.ends_with("SoundDrop"));
        }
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
