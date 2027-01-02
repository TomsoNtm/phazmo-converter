//! The Library tab: lists the audio files of a folder, watches it for changes, and finds, shows and
//! deletes single files.

use crate::audio_undo::{self, path_key};
use crate::batch_tags::{BatchReport, FileResult};
use crate::downloader::metadata::{link_in_comment, lock_tags, musical_tags, open_tagged, read_cover_thumbnail};
use crate::downloader::musical_key;
use crate::downloader::workfiles::{work_path, WORK_PREFIX};
use crate::local_media::modified_ms;
use crate::models::LibraryTrack;
use crate::lyrics_store::{sidecar, sidecar_shared, LyricsStore};
use crate::pictures::{Picture, PictureStore};
use crate::playlists::PlaylistStore;
use crate::storage::config::{app_config_dir, is_config_unread};
use crate::storage::json_file;
use crate::temp_files::{temp_dir, TempFile};
use crate::{data_url, parallel, path_ext_lower, recycle, tag_journal, AppState};
use lofty::prelude::TaggedFileExt;
use std::cmp::Reverse;
use std::collections::{HashMap, HashSet};
use std::fs::{DirEntry, Metadata};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex, Once};
use std::time::{Duration, Instant, SystemTime};
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::sync::RwLock;

/// Tags read before, by path. An entry counts only while the size and time of the file are the same.
pub type LibraryCache = Arc<RwLock<HashMap<String, Arc<LibraryTrack>>>>;

const MAX_CACHE_ENTRIES: usize = 100_000;
const READ_AT_ONCE: usize = 500;
const MAX_DEPTH: u32 = 8;
/// So many songs of a folder tell what kind of folder it is.
const KIND_SAMPLE: usize = 8;
const MAX_FOLDER_COVERS: usize = 4;

#[derive(serde::Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct LibraryFolder {
    path: String,
    name: String,
    track_count: usize,
    modified_ms: u64,
    /// "album", "playlist" or "folder"
    kind: &'static str,
    /// Up to 4 songs with a cover, for the picture of the folder
    cover_paths: Vec<String>,
    /// Shown instead of the picture made from the songs
    picture: Option<Picture>,
}

/// A subfolder and what is needed to tell its kind.
struct FoundFolder {
    folder: LibraryFolder,
    subfolders: usize,
    created: Option<SystemTime>,
    /// Its first songs by name
    sample: FoundFiles,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryBrowseResult {
    current_dir: String,
    parent_dir: Option<String>,
    folders: Vec<LibraryFolder>,
    tracks: Vec<Arc<LibraryTrack>>,
}

#[tauri::command]
pub async fn list_library(state: State<'_, AppState>, dir: String, recursive: Option<bool>) -> Result<LibraryBrowseResult, String> {
    let is_default = dir == state.config.read().await.output_dir;
    let cache = state.library_cache.clone();
    let recursive = recursive.unwrap_or(false);
    tokio::task::spawn_blocking(move || {
        let root = Path::new(&dir);
        let (folders, files) = if is_default && is_not_made_yet(root)? {
            check_settings_known()?;
            Default::default()
        } else {
            read_folder(root, recursive)?
        };
        load_saved_once(&cache);
        let found = LibraryBrowseResult {
            parent_dir: root.parent().map(|p| p.to_string_lossy().to_string()).filter(|s| !s.is_empty()),
            folders: if recursive { Vec::new() } else { with_pictures(root, describe_folders(folders, &cache)) },
            tracks: read_tracks(files, &cache),
            current_dir: dir,
        };
        save_cache_soon(&cache);
        Ok(found)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// The first download makes the library folder, so until then it counts as empty.
/// A drive that is not connected is an error: an empty library would look like a reset one.
fn is_not_made_yet(root: &Path) -> Result<bool, String> {
    if !matches!(root.try_exists(), Ok(false)) {
        return Ok(false);
    }
    if root.ancestors().last().is_some_and(Path::exists) {
        Ok(true)
    } else {
        Err(format!("The drive with the library folder is not connected: {}", root.display()))
    }
}

/// With default settings in place of unreadable ones the library is somewhere else, not empty.
fn check_settings_known() -> Result<(), String> {
    if is_config_unread() {
        return Err("Your settings could not be read, so the library folder is not known. Your music was not changed. Restart Phazmo.".into());
    }
    Ok(())
}

/// The folders directly in `dir`, for the sidebar. A recursive `list_library` has none.
#[tauri::command]
pub async fn list_library_folders(state: State<'_, AppState>, dir: String) -> Result<Vec<LibraryFolder>, String> {
    let is_default = dir == state.config.read().await.output_dir;
    let cache = state.library_cache.clone();
    tokio::task::spawn_blocking(move || {
        let root = Path::new(&dir);
        if is_default && is_not_made_yet(root)? {
            return check_settings_known().map(|()| Vec::new());
        }
        load_saved_once(&cache);
        let folders = describe_folders(read_folder(root, false)?.0, &cache);
        save_cache_soon(&cache);
        Ok(with_pictures(root, folders))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Set when the cache knows more than its file.
static CACHE_CHANGED: AtomicBool = AtomicBool::new(false);

/// Raise it when `read_library_track` reads tags in another way: then every file is opened again. That takes minutes
/// for a large library, so an update of Phazmo alone is no reason for it.
const CACHE_FORMAT: u32 = 1;
/// These versions wrote no format, but read the tags in the same way.
const SAME_AS_FORMAT_1: [&str; 3] = ["0.7.5", "0.7.7", "0.8.0"];

/// The cache on the disk.
#[derive(serde::Serialize, serde::Deserialize)]
struct SavedCache<T> {
    /// Of Phazmo. Older ones take only a cache with their own.
    version: String,
    #[serde(default)]
    format: u32,
    /// With the answer of `has_cover`, when it is known
    tracks: Vec<(T, Option<bool>)>,
}

fn cache_path() -> PathBuf {
    app_config_dir().join("library_cache.json")
}

/// The first list after the start takes the tags from the last session.
fn load_saved_once(cache: &LibraryCache) {
    static LOADED: Once = Once::new();
    LOADED.call_once(|| load_cache_from(&cache_path(), cache));
}

fn load_cache_from(path: &Path, cache: &LibraryCache) {
    let Some(text) = json_file::load(path).value() else { return };
    let Ok(saved) = serde_json::from_str::<SavedCache<LibraryTrack>>(&text) else { return }; // written again after the next scan
    let is_same_format = saved.format == CACHE_FORMAT || (saved.format == 0 && SAME_AS_FORMAT_1.contains(&saved.version.as_str()));
    if !is_same_format {
        return;
    }
    let mut known = cache.blocking_write();
    for (track, has_cover) in saved.tracks {
        if let Some(has_cover) = has_cover {
            let _ = track.has_cover.set(has_cover);
        }
        known.entry(track.path.clone()).or_insert_with(|| Arc::new(track));
    }
}

/// Saves new tags after a moment, so many lists in a row are one write.
fn save_cache_soon(cache: &LibraryCache) {
    static WAITING: AtomicBool = AtomicBool::new(false);
    if !CACHE_CHANGED.load(Ordering::Relaxed) || WAITING.swap(true, Ordering::Relaxed) {
        return;
    }
    let cache = cache.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_secs(3)).await;
        WAITING.store(false, Ordering::Relaxed);
        let _ = tokio::task::spawn_blocking(move || save_cache(&cache)).await;
    });
}

/// Does nothing when nothing changed. Blocking.
pub(crate) fn save_cache(cache: &LibraryCache) {
    static SAVING: Mutex<()> = Mutex::new(());
    let _one_at_a_time = SAVING.lock().unwrap_or_else(|e| e.into_inner());
    if CACHE_CHANGED.swap(false, Ordering::Relaxed) && save_cache_to(&cache_path(), cache).is_err() {
        CACHE_CHANGED.store(true, Ordering::Relaxed);
    }
}

fn save_cache_to(path: &Path, cache: &LibraryCache) -> Result<(), String> {
    let known: Vec<_> = cache.blocking_read().values().cloned().collect();
    let tracks = known.iter().map(|t| (t.as_ref(), t.has_cover.get().copied())).collect();
    json_file::save_atomic(path, &SavedCache { version: env!("CARGO_PKG_VERSION").into(), format: CACHE_FORMAT, tracks }, false)
}

type FoundFiles = Vec<(PathBuf, Metadata)>;

/// Subfolders and audio files. A recursive list has all files below `root` and no folders.
fn read_folder(root: &Path, recursive: bool) -> Result<(Vec<FoundFolder>, FoundFiles), String> {
    let entries = std::fs::read_dir(root).map_err(|e| e.to_string())?;
    let (mut folders, mut files) = (Vec::new(), Vec::new());
    if recursive {
        collect_audio_files(root, MAX_DEPTH, &mut files);
        return Ok((folders, files));
    }
    for entry in entries.flatten() {
        let path = entry.path();
        let Some(meta) = entry_file_meta(&entry) else { continue };
        let name = entry.file_name().to_string_lossy().to_string();
        if meta.is_file() && is_library_file(&path) {
            files.push((path, meta));
        } else if meta.is_dir() && !name.starts_with('.') {
            let (subfolders, mut songs): (Vec<DirEntry>, Vec<DirEntry>) = std::fs::read_dir(&path)
                .into_iter()
                .flatten()
                .flatten()
                .filter(|e| is_library_file(&e.path()) || e.file_type().is_ok_and(|t| t.is_dir()))
                .partition(|e| e.file_type().is_ok_and(|t| t.is_dir()));
            songs.sort_by_cached_key(DirEntry::file_name);
            let sample = songs.iter().take(KIND_SAMPLE);
            folders.push(FoundFolder {
                subfolders: subfolders.iter().filter(|e| !e.file_name().to_string_lossy().starts_with('.')).count(),
                sample: sample.filter_map(|e| Some((e.path(), entry_file_meta(e).filter(Metadata::is_file)?))).collect(),
                created: meta.created().ok(),
                folder: LibraryFolder {
                    track_count: songs.len(),
                    path: path.to_string_lossy().to_string(),
                    name,
                    modified_ms: modified_ms(&meta),
                    kind: "folder",
                    cover_paths: Vec::new(),
                    picture: None,
                },
            });
        }
    }
    // Newest first. Not by the time of the last change: moving a song changes it in both folders, and they would jump around
    folders.sort_by_cached_key(|f| (Reverse(f.created), f.folder.name.to_lowercase()));
    Ok((folders, files))
}

/// Fill in the kind and the covers. Only a few songs of each folder are read, and only once.
fn describe_folders(mut found: Vec<FoundFolder>, cache: &LibraryCache) -> Vec<LibraryFolder> {
    let samples: Vec<FoundFiles> = found.iter_mut().map(|f| std::mem::take(&mut f.sample)).collect();
    let paths: Vec<Vec<String>> =
        samples.iter().map(|files| files.iter().map(|(path, _)| path.to_string_lossy().into_owned()).collect()).collect();
    // All folders at once, so the reading is spread over the threads
    let tracks: HashMap<String, Arc<LibraryTrack>> =
        read_tracks(samples.into_iter().flatten().collect(), cache).into_iter().map(|t| (t.path.clone(), t)).collect();
    let songs: Vec<Vec<Arc<LibraryTrack>>> =
        paths.iter().map(|paths| paths.iter().filter_map(|p| tracks.get(p).cloned()).collect()).collect();
    let covers = parallel::map(&songs, |songs| {
        songs.iter().filter(|t| has_cover(t)).take(MAX_FOLDER_COVERS).map(|t| t.path.clone()).collect::<Vec<_>>()
    });
    found
        .into_iter()
        .zip(songs)
        .zip(covers)
        .map(|((found, songs), cover_paths)| {
            let mut folder = found.folder;
            folder.kind = folder_kind(&folder.name, found.subfolders, folder.track_count, &songs);
            folder.cover_paths = cover_paths;
            folder
        })
        .collect()
}

/// `folders` are all folders in `parent`.
fn with_pictures(parent: &Path, mut folders: Vec<LibraryFolder>) -> Vec<LibraryFolder> {
    let dirs: Vec<String> = folders.iter().map(|f| f.path.clone()).collect();
    let pictures = PictureStore::in_data_dir(&app_config_dir()).of_folders(parent, &dirs);
    folders.iter_mut().zip(pictures).for_each(|(folder, picture)| folder.picture = picture);
    folders
}

fn folder_kind(name: &str, subfolders: usize, track_count: usize, songs: &[Arc<LibraryTrack>]) -> &'static str {
    if name.eq_ignore_ascii_case("slices") || subfolders > track_count || songs.len() < 2 {
        return "folder";
    }
    let different = |tag: fn(&LibraryTrack) -> &str| {
        songs.iter().map(|t| tag(t).trim().to_lowercase()).filter(|s| !s.is_empty()).collect::<HashSet<_>>().len()
    };
    let (albums, artists) = (different(|t| t.album.as_deref().unwrap_or("")), different(|t| &t.artist));
    if albums == 1 {
        "album"
    } else if albums > 1 || artists > 1 {
        "playlist"
    } else {
        "folder"
    }
}

/// The artist tag of a file, empty without one. None when the cache does not know this version of the file.
/// Blocking.
pub(crate) fn cached_artist(cache: &LibraryCache, path: &Path, meta: &Metadata) -> Option<String> {
    let known = cache.blocking_read();
    let track = known.get(path.to_string_lossy().as_ref())?;
    (track.modified_ms == modified_ms(meta) && track.size_bytes == meta.len()).then(|| track.artist.clone())
}

/// Reads the file at the first call only: the answer stays with the cached track.
fn has_cover(track: &LibraryTrack) -> bool {
    *track.has_cover.get_or_init(|| {
        CACHE_CHANGED.store(true, Ordering::Relaxed);
        has_pictures(Path::new(&track.path)).unwrap_or(false)
    })
}

/// `None` when the file cannot be read.
fn has_pictures(path: &Path) -> Option<bool> {
    let read = || {
        let (file, _) = open_tagged(path, lofty::config::ParseOptions::new().read_properties(false)).ok()?;
        Some(file.primary_tag().or_else(|| file.first_tag()).is_some_and(|tag| !tag.pictures().is_empty()))
    };
    // One damaged file that crashes the reader must not hide the whole Library
    std::panic::catch_unwind(read).ok().flatten()
}

/// Tags of all files, newest file first. Only new and changed files are opened.
fn read_tracks(files: FoundFiles, cache: &LibraryCache) -> Vec<Arc<LibraryTrack>> {
    let mut tracks = Vec::with_capacity(files.len());
    let mut to_read = Vec::new();
    {
        let known = cache.blocking_read();
        for (path, meta) in files {
            match known.get(path.to_string_lossy().as_ref()) {
                Some(t) if t.modified_ms == modified_ms(&meta) && t.size_bytes == meta.len() => tracks.push(t.clone()),
                _ => to_read.push((path, meta)),
            }
        }
    }
    // In parts, so a scan that is cut off by closing Phazmo goes on from there next time
    for part in to_read.chunks(READ_AT_ONCE) {
        let fresh = parallel::map(part, |(path, meta)| Arc::new(read_library_track(path, meta)));
        let mut known = cache.blocking_write();
        make_room(&mut known, &tracks, fresh.len(), MAX_CACHE_ENTRIES);
        known.extend(fresh.iter().map(|t| (t.path.clone(), t.clone())));
        CACHE_CHANGED.store(true, Ordering::Relaxed);
        tracks.extend(fresh);
    }
    tracks.sort_by_key(|t| std::cmp::Reverse(t.modified_ms));
    tracks
}

/// Forget as many songs as `added` new ones need to stay within `max`, but none of those on the screen.
fn make_room(known: &mut HashMap<String, Arc<LibraryTrack>>, shown: &[Arc<LibraryTrack>], added: usize, max: usize) {
    let mut extra = (known.len() + added).saturating_sub(max);
    if extra == 0 {
        return;
    }
    let shown: HashSet<&str> = shown.iter().map(|t| t.path.as_str()).collect();
    known.retain(|path, _| {
        let is_kept = extra == 0 || shown.contains(path.as_str());
        extra -= usize::from(!is_kept);
        is_kept
    });
}

fn read_library_track(p: &Path, meta: &Metadata) -> LibraryTrack {
    use lofty::config::ParseOptions;
    use lofty::prelude::*;
    let name = |s: Option<&std::ffi::OsStr>| s.and_then(|n| n.to_str()).unwrap_or("").to_string();
    let mut track = LibraryTrack {
        path: p.to_string_lossy().to_string(),
        filename: name(p.file_name()),
        title: name(p.file_stem()),
        artist: String::new(),
        duration_sec: 0,
        ext: path_ext_lower(p),
        size_bytes: meta.len(),
        modified_ms: modified_ms(meta),
        album: None,
        year: None,
        track_number: None,
        bpm: None,
        initial_key: None,
        from_stream: false,
        has_cover: Default::default(),
    };
    // Covers are loaded separately (`get_library_cover`), only for rows that are on screen.
    // One damaged file that crashes the reader must not hide the whole Library.
    let opened = std::panic::catch_unwind(|| open_tagged(p, ParseOptions::new().read_cover_art(false)));
    if let Ok(Ok((tagged, mp4_tempo))) = opened {
        track.duration_sec = tagged.properties().duration().as_secs();
        if let Some(tag) = tagged.primary_tag().or_else(|| tagged.first_tag()) {
            if let Some(t) = tag.title().filter(|t| !t.trim().is_empty()) {
                track.title = t.into_owned();
            }
            track.artist = tag.artist().map(|a| a.into_owned()).unwrap_or_default();
            track.album = tag.album().map(|a| a.into_owned());
            track.year = tag.year();
            track.track_number = tag.track();
            track.from_stream = tag.comment().is_some_and(|c| link_in_comment(&c).is_some());
            let (bpm, key) = musical_tags(tag, mp4_tempo);
            (track.bpm, track.initial_key) = (bpm, key.map(|k| musical_key::label(&k)));
        }
    }
    track
}

/// Audio files shown in the Library; Phazmo's own unfinished work files are left out.
pub(crate) fn is_library_file(p: &Path) -> bool {
    matches!(path_ext_lower(p).as_str(), "m4a" | "mp3" | "flac" | "opus" | "wav" | "ogg")
        && !p.file_name().is_some_and(|n| n.to_string_lossy().starts_with(WORK_PREFIX))
}

/// All library files below `dir`. Links to other folders are not followed, so there are no loops.
pub(crate) fn collect_audio_files(dir: &Path, depth: u32, out: &mut FoundFiles) {
    let Ok(rd) = std::fs::read_dir(dir) else { return };
    for entry in rd.flatten() {
        let p = entry.path();
        if entry.file_type().is_ok_and(|t| t.is_dir()) {
            if depth > 0 && !entry.file_name().to_string_lossy().starts_with('.') {
                collect_audio_files(&p, depth - 1, out);
            }
        } else if is_library_file(&p) {
            if let Some(meta) = entry_file_meta(&entry).filter(|m| m.is_file()) {
                out.push((p, meta));
            }
        }
    }
}

/// Size and time from the directory listing itself (no extra disk access per file on Windows);
/// symlinks are followed.
pub(crate) fn entry_file_meta(entry: &DirEntry) -> Option<Metadata> {
    let meta = entry.metadata().ok()?;
    if meta.is_symlink() {
        std::fs::metadata(entry.path()).ok()
    } else {
        Some(meta)
    }
}

/// Cheap fingerprint of a library folder: names, sizes and times of its files and subfolders.
fn folder_signature(dir: &Path, recursive: bool) -> u64 {
    use std::hash::{DefaultHasher, Hash, Hasher};
    let entry_hash = |path: &Path, meta: &Metadata| {
        let mut hasher = DefaultHasher::new();
        path.hash(&mut hasher);
        // Windows does not keep the size of a folder up to date
        (if meta.is_dir() { 0 } else { meta.len() }, modified_ms(meta)).hash(&mut hasher);
        hasher.finish()
    };
    // A sum, because some drives list the same files in another order
    if recursive {
        let mut files = Vec::new();
        collect_audio_files(dir, MAX_DEPTH, &mut files);
        return files.iter().fold(0, |sum, (path, meta)| sum.wrapping_add(entry_hash(path, meta)));
    }
    let entries = std::fs::read_dir(dir).into_iter().flatten().flatten();
    entries
        .filter_map(|e| Some((e.path(), e.metadata().ok()?)))
        .filter(|(path, meta)| meta.is_dir() || is_library_file(path))
        .fold(0, |sum, (path, meta)| sum.wrapping_add(entry_hash(&path, &meta)))
}

/// The Library tab tells the watcher which folder is on screen (None: nothing to watch).
#[tauri::command]
pub fn watch_library(state: State<'_, AppState>, dir: Option<String>, recursive: bool) {
    let place = dir.map(|d| (d, recursive));
    let mut watch = state.library_watch.lock().unwrap_or_else(|e| e.into_inner());
    if *watch != place {
        *watch = place;
        wake_watcher();
    }
}

const POLL_EVERY: Duration = Duration::from_millis(1500);
/// A change is shown when the folder was quiet for so long,
const SETTLE: Duration = Duration::from_millis(300);
/// or after this time, when files keep coming.
const MAX_SETTLE: Duration = Duration::from_millis(1500);

/// Something else is on the screen: the watcher looks again at what it has to do.
pub(crate) fn wake_watcher() {
    folder_events::wake();
}

/// Sends `library-changed` when the folder on screen changes. Does nothing while the window is hidden.
pub(crate) fn start_watcher(app: &AppHandle) {
    let app = app.clone();
    let _ = std::thread::Builder::new().name("library-watch".into()).spawn(move || run_watcher(&app));
}

/// Windows tells about changes in folders on the computer's own drives, so nothing runs in between.
/// Other folders are compared again and again.
fn run_watcher(app: &AppHandle) {
    use folder_events::{wait, FolderEvents, Woken};
    let mut last = None;
    let mut open: Option<((String, bool), FolderEvents)> = None;
    loop {
        let watched = app.state::<AppState>().library_watch.lock().unwrap_or_else(|e| e.into_inner()).clone();
        let Some(place) = watched.filter(|_| crate::PAGE_SHOWN.load(Ordering::Relaxed)) else {
            open = None;
            wait(None, None);
            continue;
        };
        // Opened before the look at the folder, so no change is missed
        if open.as_ref().is_none_or(|(opened, _)| *opened != place) {
            open = FolderEvents::open(Path::new(&place.0)).map(|events| (place.clone(), events));
        }
        let started = Instant::now();
        let signature = folder_signature(Path::new(&place.0), place.1);
        if last.as_ref().is_some_and(|(before, sig)| *before == place && *sig != signature) {
            let _ = app.emit("library-changed", ());
        }
        last = Some((place, signature));
        // Slow or huge folders are checked less often
        let pause = started.elapsed() * 10;
        let Some((_, events)) = &open else {
            wait(None, Some(POLL_EVERY + pause));
            continue;
        };
        let mut woken = wait(Some(events), None);
        let changed = Instant::now();
        while woken == Woken::Folder && changed.elapsed() < MAX_SETTLE {
            woken = wait(Some(events), Some(SETTLE));
        }
        match woken {
            Woken::Place => {}
            Woken::Folder | Woken::Timeout => {
                if let Some(rest) = pause.checked_sub(started.elapsed()) {
                    wait(None, Some(rest));
                }
            }
            // The folder is gone, or its drive
            Woken::Failed => {
                open = None;
                wait(None, Some(POLL_EVERY));
            }
        }
    }
}

/// Waiting for a change in a folder, or for `wake`.
#[cfg(windows)]
mod folder_events {
    use std::path::Path;
    use std::sync::OnceLock;
    use std::time::Duration;
    use windows::core::HSTRING;
    use windows::Win32::Foundation::{HANDLE, WAIT_EVENT, WAIT_FAILED, WAIT_OBJECT_0, WAIT_TIMEOUT};
    use windows::Win32::Storage::FileSystem::{
        FindCloseChangeNotification, FindFirstChangeNotificationW, FindNextChangeNotification, GetDriveTypeW, GetVolumePathNameW,
        FILE_NOTIFY_CHANGE_DIR_NAME, FILE_NOTIFY_CHANGE_FILE_NAME, FILE_NOTIFY_CHANGE_LAST_WRITE, FILE_NOTIFY_CHANGE_SIZE,
    };
    use windows::Win32::System::Threading::{CreateEventW, SetEvent, WaitForMultipleObjects, INFINITE};

    const DRIVE_FIXED: u32 = 3;

    #[derive(Debug, PartialEq)]
    pub enum Woken {
        /// `wake` was called
        Place,
        Folder,
        Timeout,
        /// There will be no more events from this folder
        Failed,
    }

    pub struct FolderEvents(HANDLE);

    impl FolderEvents {
        /// `None` for network drives, which do not always tell, and for sticks, which could not be ejected.
        /// Subfolders always count: Windows does not tell the parent when a file in one of them is deleted.
        pub fn open(dir: &Path) -> Option<Self> {
            let dir = HSTRING::from(dir);
            let mut root = [0u16; 512];
            let what = FILE_NOTIFY_CHANGE_FILE_NAME | FILE_NOTIFY_CHANGE_DIR_NAME | FILE_NOTIFY_CHANGE_SIZE | FILE_NOTIFY_CHANGE_LAST_WRITE;
            unsafe {
                GetVolumePathNameW(&dir, &mut root).ok()?;
                if GetDriveTypeW(windows::core::PCWSTR(root.as_ptr())) != DRIVE_FIXED {
                    return None;
                }
                FindFirstChangeNotificationW(&dir, true, what).ok().map(Self)
            }
        }
    }

    impl Drop for FolderEvents {
        fn drop(&mut self) {
            let _ = unsafe { FindCloseChangeNotification(self.0) };
        }
    }

    fn wake_event() -> Option<HANDLE> {
        static EVENT: OnceLock<Option<isize>> = OnceLock::new();
        let event = EVENT.get_or_init(|| unsafe { CreateEventW(None, false, false, None) }.ok().map(|h| h.0 as isize));
        event.map(|h| HANDLE(h as _))
    }

    pub fn wake() {
        if let Some(event) = wake_event() {
            let _ = unsafe { SetEvent(event) };
        }
    }

    /// Without a timeout it waits as long as it takes.
    pub fn wait(events: Option<&FolderEvents>, timeout: Option<Duration>) -> Woken {
        const FOLDER: WAIT_EVENT = WAIT_EVENT(WAIT_OBJECT_0.0 + 1);
        let result = wake_event().map_or(WAIT_FAILED, |event| {
            let handles = [event, events.map_or(event, |e| e.0)];
            let used = if events.is_some() { 2 } else { 1 };
            let ms = timeout.map_or(INFINITE, |t| t.as_millis().min(INFINITE as u128 - 1) as u32);
            unsafe { WaitForMultipleObjects(&handles[..used], false, ms) }
        });
        match (result, events) {
            (WAIT_OBJECT_0, _) => Woken::Place,
            (FOLDER, Some(events)) if unsafe { FindNextChangeNotification(events.0) }.is_ok() => Woken::Folder,
            (WAIT_TIMEOUT, _) => Woken::Timeout,
            _ => {
                std::thread::sleep(super::POLL_EVERY); // never a loop without any rest
                Woken::Failed
            }
        }
    }
}

/// No events here, so every folder is compared again and again.
#[cfg(not(windows))]
mod folder_events {
    use std::path::Path;
    use std::time::Duration;

    #[derive(Debug, PartialEq)]
    #[allow(dead_code)]
    pub enum Woken {
        Place,
        Folder,
        Timeout,
        Failed,
    }

    pub enum FolderEvents {}

    impl FolderEvents {
        pub fn open(_: &Path) -> Option<Self> {
            None
        }
    }

    pub fn wake() {}

    pub fn wait(_: Option<&FolderEvents>, timeout: Option<Duration>) -> Woken {
        std::thread::sleep(timeout.unwrap_or(super::POLL_EVERY));
        Woken::Timeout
    }
}

const THUMBNAIL_SIDE: u32 = 256;
/// For tiles that take no more than about this many pixels of the screen.
const SMALL_THUMBNAIL_SIDE: u32 = 128;
const THUMBNAIL_QUALITY: u8 = 82;
/// Starts the name of every saved thumbnail, before its size. Change it with the quality, so old files are not used.
const THUMBNAIL_PREFIX: &str = "v3_";
/// Stored in place of a picture, so a song without a cover is not opened again.
const NO_COVER: &[u8] = b"none";
/// A few hundred MB
const MAX_THUMBNAILS: usize = 20_000;

fn thumbnails_dir() -> PathBuf {
    temp_dir().join("thumbs")
}

/// Scrolling fast asks for many covers at once; only a few are decoded at a time, and each file by one thread.
struct CoverSlots {
    /// The thumbnails being made now.
    busy: Mutex<Vec<PathBuf>>,
    freed: Condvar,
}

const MAX_COVER_SLOTS: usize = 8;
static COVER_SLOTS: CoverSlots = CoverSlots::new();

impl CoverSlots {
    const fn new() -> Self {
        Self { busy: Mutex::new(Vec::new()), freed: Condvar::new() }
    }

    /// Waits for a free slot and for whoever makes the same file. Blocking.
    fn take(&self, file: &Path) -> CoverSlot<'_> {
        let busy = self.busy.lock().unwrap_or_else(|e| e.into_inner());
        let is_taken = |busy: &mut Vec<PathBuf>| busy.len() >= MAX_COVER_SLOTS || busy.iter().any(|f| f == file);
        self.freed.wait_while(busy, is_taken).unwrap_or_else(|e| e.into_inner()).push(file.to_path_buf());
        CoverSlot { slots: self, file: file.to_path_buf() }
    }
}

struct CoverSlot<'a> {
    slots: &'a CoverSlots,
    file: PathBuf,
}

impl Drop for CoverSlot<'_> {
    fn drop(&mut self) {
        self.slots.busy.lock().unwrap_or_else(|e| e.into_inner()).retain(|f| *f != self.file);
        // All of them: a single one could be waiting for another file
        self.slots.freed.notify_all();
    }
}

/// Small JPEG of a song's cover, made once for each version of the file. Blocking.
pub(crate) fn cover_thumbnail(path: &Path, is_small: bool) -> Option<Vec<u8>> {
    cover_thumbnail_in(&thumbnails_dir(), path, if is_small { SMALL_THUMBNAIL_SIDE } else { THUMBNAIL_SIDE })
}

fn cover_thumbnail_in(dir: &Path, path: &Path, side: u32) -> Option<Vec<u8>> {
    use sha2::{Digest, Sha256};
    let meta = std::fs::metadata(path).ok()?;
    let digest = Sha256::digest(format!("{}|{}|{}", path.to_string_lossy(), modified_ms(&meta), meta.len()));
    let name: String = digest[..16].iter().map(|b| format!("{b:02x}")).collect();
    let file = dir.join(format!("{THUMBNAIL_PREFIX}{side}_{name}.jpg"));
    // Anything else is a damaged file
    let saved = || std::fs::read(&file).ok().filter(|bytes| bytes == NO_COVER || bytes.starts_with(&[0xff, 0xd8]));
    let bytes = saved().or_else(|| {
        let _slot = COVER_SLOTS.take(&file);
        saved().or_else(|| {
            let made = std::panic::catch_unwind(|| read_cover_thumbnail(path, side, THUMBNAIL_QUALITY)).ok().flatten();
            // A file that cannot be read just now may still have a cover
            let bytes = made.or_else(|| (has_pictures(path) == Some(false)).then(|| NO_COVER.to_vec()))?;
            let part = file.with_extension(format!("{}.tmp", uuid::Uuid::new_v4()));
            let written = std::fs::create_dir_all(dir).and_then(|_| std::fs::write(&part, &bytes)).and_then(|_| std::fs::rename(&part, &file));
            if written.is_err() {
                let _ = std::fs::remove_file(&part);
            }
            Some(bytes)
        })
    })?;
    (bytes != NO_COVER).then_some(bytes)
}

/// Deletes thumbnails in a size that is no longer used, and the oldest ones when there are too many.
pub(crate) fn prune_thumbnails() {
    prune_thumbnails_in(&thumbnails_dir(), MAX_THUMBNAILS);
}

fn prune_thumbnails_in(dir: &Path, max: usize) {
    let (mut files, old): (Vec<_>, Vec<_>) = std::fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .partition(|file| file.file_name().to_string_lossy().starts_with(THUMBNAIL_PREFIX));
    for file in old {
        let _ = std::fs::remove_file(file.path());
    }
    if files.len() <= max {
        return;
    }
    files.sort_by_cached_key(|f| f.metadata().and_then(|m| m.modified()).ok());
    for file in &files[..files.len() - max * 4 / 5] {
        let _ = std::fs::remove_file(file.path());
    }
}

/// Thumbnail of an embedded cover for library rows and the mini player.
#[tauri::command]
pub async fn get_library_cover(path: String) -> Result<Option<String>, String> {
    tokio::task::spawn_blocking(move || cover_thumbnail(Path::new(&path), false).map(|jpeg| data_url("image/jpeg", &jpeg)))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_library_track(path: String) -> Result<LibraryTrack, String> {
    tokio::task::spawn_blocking(move || {
        let meta = std::fs::metadata(&path).map_err(|_| "Audio file not found.".to_string())?;
        Ok(read_library_track(Path::new(&path), &meta))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// The real path of a dropped file, which the page knows only by name and size.
#[tauri::command]
pub async fn find_local_file_in_library(state: State<'_, AppState>, filename: String, size_bytes: u64) -> Result<Option<String>, String> {
    let dir = state.config.read().await.output_dir.clone();
    let name = filename.trim().to_lowercase();
    if name.is_empty() {
        return Ok(None);
    }
    tokio::task::spawn_blocking(move || find_file(PathBuf::from(dir), &name, size_bytes)).await.map_err(|e| e.to_string())
}

fn find_file(root: PathBuf, lowercase_name: &str, size_bytes: u64) -> Option<String> {
    let mut folders = vec![(root, 0)];
    while let Some((folder, depth)) = folders.pop() {
        for entry in std::fs::read_dir(folder).into_iter().flatten().flatten() {
            let same_name = entry.file_name().to_string_lossy().to_lowercase() == lowercase_name;
            let Ok(kind) = entry.file_type() else { continue };
            // Only what can matter is looked at more closely: that costs a visit to the disk
            let is_dir = kind.is_dir() || (kind.is_symlink() && entry.path().is_dir());
            if is_dir && depth < 3 {
                folders.push((entry.path(), depth + 1));
            } else if !is_dir && same_name {
                let size = entry_file_meta(&entry).filter(Metadata::is_file).map(|m| m.len());
                if size.is_some_and(|size| size_bytes == 0 || size == size_bytes) {
                    return Some(entry.path().to_string_lossy().to_string());
                }
            }
        }
    }
    None
}

pub(crate) const DELETABLE_EXTS: &[&str] = &["m4a", "mp3", "flac", "opus", "ogg", "wav", "aac"];

pub(crate) fn is_path_within_dir(file: &Path, dir: &Path) -> bool {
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

#[tauri::command]
pub async fn delete_library_file(state: State<'_, AppState>, path: String, permanent: Option<bool>) -> Result<(), String> {
    let output_dir = state.config.read().await.output_dir.clone();
    let file = path.trim().to_string();
    tokio::task::spawn_blocking(move || delete_file(&file, &output_dir, permanent.unwrap_or(false), &app_config_dir()))
        .await
        .map_err(|e| e.to_string())??;
    state.forget_library_entries(&[path]).await;
    Ok(())
}

fn delete_file(path: &str, output_dir: &str, permanent: bool, data_dir: &Path) -> Result<(), String> {
    let file = std::fs::canonicalize(path).map_err(|_| "File does not exist.".to_string())?;
    if !file.is_file() {
        return Err("Target path is not a regular file.".into());
    }
    let ext = path_ext_lower(&file);
    if !DELETABLE_EXTS.contains(&ext.as_str()) {
        return Err(format!("Refusing to delete non-audio file (.{ext})."));
    }
    let dir = std::fs::canonicalize(output_dir).map_err(|_| "Configured output folder does not exist.".to_string())?;
    if !is_path_within_dir(&file, &dir) {
        return Err("Refusing to delete file outside the configured output directory.".into());
    }
    let remove = |file: &Path| {
        if permanent {
            std::fs::remove_file(file).map_err(|e| format!("Failed to delete file: {e}"))
        } else {
            recycle::move_to_recycle_bin(file)
        }
    };
    remove(&file)?;
    // The song itself is gone, so lyrics that stay are no reason to report a failure
    let _ = LyricsStore::in_data_dir(data_dir).forget(Path::new(path));
    let old_lyrics = sidecar(&file);
    if old_lyrics.is_file() && !sidecar_shared(&file, &[]) {
        let _ = remove(&old_lyrics);
    }
    Ok(())
}

/// Move songs of the library into one of its folders, or into the library folder itself. A song never
/// replaces another file: when its name is taken it gets a number.
#[tauri::command]
pub async fn move_library_files(state: State<'_, AppState>, paths: Vec<String>, dir: String) -> Result<BatchReport, String> {
    let output_dir = state.config.read().await.output_dir.clone();
    let report = tokio::task::spawn_blocking(move || {
        let report = move_files(&paths, Path::new(&dir), Path::new(&output_dir))?;
        let moved = moved_in(&report);
        {
            let _lock = tag_journal::lock();
            tag_journal::files_moved(&tag_journal::app_dir(), "", &moved);
        }
        audio_undo::files_moved(&moved);
        files_moved(&app_config_dir(), &moved);
        Ok::<_, String>(report)
    })
    .await
    .map_err(|e| e.to_string())??;
    let changed: Vec<String> = report.files.iter().flat_map(|f| [f.path.clone(), f.new_path.clone()]).collect();
    state.forget_library_entries(&changed).await;
    Ok(report)
}

fn moved_in(report: &BatchReport) -> Vec<(PathBuf, PathBuf)> {
    report.files.iter().filter(|f| f.path != f.new_path).map(|f| (PathBuf::from(&f.path), PathBuf::from(&f.new_path))).collect()
}

fn move_files(paths: &[String], dir: &Path, output_dir: &Path) -> Result<BatchReport, String> {
    let library = std::fs::canonicalize(output_dir).map_err(|_| "Configured output folder does not exist.".to_string())?;
    let real_dir = std::fs::canonicalize(dir).ok().filter(|d| d.is_dir()).ok_or("The collection is no longer on the disk.")?;
    if real_dir != library && !is_path_within_dir(&real_dir, &library) {
        return Err("Songs can only be moved to folders inside the library folder.".into());
    }
    let mut seen = HashSet::new();
    let once = paths.iter().filter(|path| seen.insert(path_key(path)));
    let files = once.map(|path| match move_song(Path::new(path), dir, &real_dir, &library) {
        Ok(Some(to)) => FileResult { new_path: to.to_string_lossy().into_owned(), ..FileResult::new(path, "updated", None) },
        Ok(None) => FileResult::new(path, "skipped", Some("The file is already in this folder.".into())),
        Err(e) => FileResult::new(path, "failed", Some(e)),
    });
    Ok(BatchReport::from_files(files.collect()))
}

/// Returns the new path, or None when the song is in `dir` already. `real_dir` is the same folder as `dir`.
fn move_song(song: &Path, dir: &Path, real_dir: &Path, library: &Path) -> Result<Option<PathBuf>, String> {
    let real_parent = song.parent().and_then(|p| std::fs::canonicalize(p).ok());
    // The long form of the path, which Windows takes at any length
    let from = real_parent.zip(song.file_name()).map(|(parent, name)| parent.join(name)).filter(|p| p.is_file()).ok_or("Audio file not found.")?;
    if !is_library_file(&from) {
        return Err("Only audio files can be moved.".into());
    }
    if !is_path_within_dir(&from, library) {
        return Err("Only files inside the library folder can be moved.".into());
    }
    if from.parent() == Some(real_dir) {
        return Ok(None);
    }
    let part = |p: Option<&std::ffi::OsStr>| p.unwrap_or_default().to_string_lossy().into_owned();
    let (stem, ext) = (part(song.file_stem()), part(song.extension()));
    let _tags = lock_tags(song);
    for n in 1u32.. {
        let name = if n == 1 { format!("{stem}.{ext}") } else { format!("{stem} ({n}).{ext}") };
        let to = real_dir.join(&name);
        match move_new(&from, &to) {
            Ok(()) => {
                // Lyrics that stay behind, because another file of the song uses them too or the name
                // is taken, are copied to the app data folder by `files_moved`
                let lyrics = sidecar(&from);
                if lyrics.is_file() && !sidecar_shared(&from, &[]) {
                    let _ = move_new(&lyrics, &sidecar(&to));
                }
                return Ok(Some(dir.join(name)));
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {}
            Err(e) => return Err(format!("Could not move the file, it may be in use: {e}")),
        }
    }
    Err("No free name was found.".into())
}

/// Move a file, also to another drive. Fails with `AlreadyExists` when `to` is taken.
pub(crate) fn move_new(from: &Path, to: &Path) -> std::io::Result<()> {
    use std::io::ErrorKind::{AlreadyExists, CrossesDevices};
    let mut attempt = 0;
    loop {
        match rename_new(from, to) {
            Err(e) if e.kind() == CrossesDevices => return copy_and_remove(from, to),
            // An antivirus may hold a file for a moment
            Err(e) if e.kind() != AlreadyExists && attempt < 3 && from.exists() => {
                attempt += 1;
                std::thread::sleep(Duration::from_millis(150 * attempt));
            }
            res => return res,
        }
    }
}

/// `std::fs::rename` would replace a file that is already there.
#[cfg(windows)]
fn rename_new(from: &Path, to: &Path) -> std::io::Result<()> {
    use windows::core::HSTRING;
    use windows::Win32::Storage::FileSystem::{MoveFileExW, MOVE_FILE_FLAGS};
    // SAFETY: both names live until the call returns
    unsafe { MoveFileExW(&HSTRING::from(from), &HSTRING::from(to), MOVE_FILE_FLAGS(0)) }
        // The lower half of the HRESULT is the Windows error code
        .map_err(|e| std::io::Error::from_raw_os_error(e.code().0 & 0xffff))
}

#[cfg(not(windows))]
fn rename_new(from: &Path, to: &Path) -> std::io::Result<()> {
    if to.exists() {
        return Err(std::io::ErrorKind::AlreadyExists.into());
    }
    std::fs::rename(from, to)
}

/// The original goes only after the whole copy is safe on the other drive.
fn copy_and_remove(from: &Path, to: &Path) -> std::io::Result<()> {
    if to.exists() {
        return Err(std::io::ErrorKind::AlreadyExists.into()); // known before a long copy
    }
    let work = TempFile::new(work_path(to.parent().unwrap_or(Path::new("")), &path_ext_lower(from)));
    std::fs::copy(from, work.path())?;
    std::fs::OpenOptions::new().write(true).open(work.path())?.sync_all()?;
    rename_new(work.path(), to)?;
    std::fs::remove_file(from).inspect_err(|_| {
        let _ = std::fs::remove_file(to); // the original stays, so the copy is not needed
    })
}

/// Songs got new names: their lyrics and the user's playlists have to follow. Call it once per rename.
pub(crate) fn files_moved(data_dir: &Path, moved: &[(PathBuf, PathBuf)]) {
    LyricsStore::in_data_dir(data_dir).files_moved(moved);
    let _ = PlaylistStore::in_data_dir(data_dir).files_moved(moved); // the files have their new names already
}

/// Saved lyrics of a song.
#[tauri::command]
pub async fn read_lyrics(path: String) -> Result<Option<String>, String> {
    tokio::task::spawn_blocking(move || LyricsStore::app().read(Path::new(&path))).await.map_err(|e| e.to_string())
}

/// Lyrics from one LRCLIB answer: with times when it has them. The flag tells which.
pub(crate) fn lrclib_lyrics(json: &serde_json::Value) -> Option<(bool, String)> {
    let text = |key: &str| json[key].as_str().map(str::trim).filter(|s| !s.is_empty()).map(str::to_string);
    text("syncedLyrics").map(|t| (true, t)).or_else(|| text("plainLyrics").map(|t| (false, t)))
}

/// The best search result of the same length: a different length means another version of the song.
fn best_lyrics(results: &[serde_json::Value], duration_sec: u64) -> Option<String> {
    let same_length = |r: &&serde_json::Value| {
        duration_sec == 0 || r["duration"].as_f64().is_some_and(|d| (d - duration_sec as f64).abs() <= 3.0)
    };
    let found: Vec<_> = results.iter().filter(same_length).filter_map(lrclib_lyrics).collect();
    found.iter().find(|(synced, _)| *synced).or_else(|| found.first()).map(|(_, text)| text.clone())
}

/// Get lyrics from the free public LRCLIB database and keep them in the app data folder.
#[tauri::command]
pub async fn fetch_lyrics(
    state: State<'_, AppState>,
    path: String,
    artist: String,
    title: String,
    duration_sec: u64,
) -> Result<String, String> {
    let song = PathBuf::from(&path);
    if !is_library_file(&song) || !song.is_file() {
        return Err("Audio file not found.".into());
    }
    if let Some(text) = read_lyrics(path).await? {
        return Ok(text);
    }
    let (artist, title) = (artist.trim(), title.trim());
    if artist.is_empty() || title.is_empty() {
        return Err("Add the artist and title in Edit Tags first, so the lyrics can be found.".into());
    }
    let ask = |address: &'static str, with_length: bool| {
        let mut query = vec![("artist_name", artist.to_string()), ("track_name", title.to_string())];
        if with_length && duration_sec > 0 {
            query.push(("duration", duration_sec.to_string()));
        }
        let request = state
            .sc
            .http
            .get(address)
            .query(&query)
            .header("User-Agent", concat!("Phazmo/", env!("CARGO_PKG_VERSION"), " (https://github.com/TomsoNtm/phazmo-converter)"))
            .timeout(Duration::from_secs(10));
        async move {
            let answer = request.send().await.map_err(|_| "Could not reach the lyrics database (lrclib.net).".to_string())?;
            match answer.status() {
                reqwest::StatusCode::NOT_FOUND => Ok(serde_json::Value::Null),
                s if s.is_success() => answer.json().await.map_err(|_| "The lyrics database sent a wrong answer.".to_string()),
                s => Err(format!("The lyrics database is not available now ({}).", s.as_u16())),
            }
        }
    };
    let exact = lrclib_lyrics(&ask("https://lrclib.net/api/get", true).await?);
    let text = match exact {
        Some((true, text)) => text,
        // Not known under this exact name, or without times
        _ => {
            let results = ask("https://lrclib.net/api/search", false).await.unwrap_or_default();
            let found = results.as_array().and_then(|list| best_lyrics(list, duration_sec));
            found.or(exact.map(|(_, text)| text)).ok_or("No lyrics found for this song.")?
        }
    };
    tokio::task::spawn_blocking(move || {
        LyricsStore::app().save(&song, &text).map_err(|e| format!("Could not save the lyrics: {e}"))?;
        Ok(text)
    })
    .await
    .map_err(|e| e.to_string())?
}

pub fn format_explorer_select_arg(path: &str) -> String {
    let win_path = path.trim().replace('/', "\\");
    format!("/select,\"{}\"", win_path)
}

#[tauri::command]
pub async fn reveal_in_explorer(path: String) -> Result<(), String> {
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
mod tests {
    use super::*;

    #[test]
    fn test_library_subfolders_and_work_files() {
        let dir = tempfile::tempdir().unwrap();
        let sub = dir.path().join("Playlist");
        std::fs::create_dir_all(sub.join(".hidden")).unwrap();
        for p in ["a.mp3", ".sounddrop_work.mp3", "note.txt", "Playlist/b.flac", "Playlist/.hidden/c.mp3"] {
            std::fs::write(dir.path().join(p), b"x").unwrap();
        }
        let mut files = Vec::new();
        collect_audio_files(dir.path(), MAX_DEPTH, &mut files);
        let mut names: Vec<_> = files.iter().map(|(p, _)| p.file_name().unwrap().to_str().unwrap()).collect();
        names.sort_unstable();
        assert_eq!(names, ["a.mp3", "b.flac"]);

        let (folders, files) = read_folder(dir.path(), false).unwrap();
        let folder = &folders[0].folder;
        assert_eq!((folders.len(), folder.name.as_str(), folder.track_count, files.len()), (1, "Playlist", 1, 1));

        let before = folder_signature(dir.path(), true);
        assert_eq!(before, folder_signature(dir.path(), true));
        std::fs::write(sub.join("d.mp3"), b"xy").unwrap();
        assert_ne!(before, folder_signature(dir.path(), true));
    }

    #[test]
    fn new_folders_come_first_and_stay_in_place_when_a_song_is_moved() {
        let dir = tempfile::tempdir().unwrap();
        for name in ["techno", "Ambient", "House", "breaks"] {
            std::fs::create_dir(dir.path().join(name)).unwrap();
            std::thread::sleep(Duration::from_millis(30));
        }
        std::fs::write(dir.path().join("House/a.mp3"), b"x").unwrap();
        let names = || read_folder(dir.path(), false).unwrap().0.into_iter().map(|f| f.folder.name).collect::<Vec<_>>();
        assert_eq!(names(), ["breaks", "House", "Ambient", "techno"]);
        std::fs::rename(dir.path().join("House/a.mp3"), dir.path().join("techno/a.mp3")).unwrap();
        assert_eq!(names(), ["breaks", "House", "Ambient", "techno"]);
    }

    #[test]
    fn a_missing_drive_is_not_an_empty_library() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(is_not_made_yet(dir.path()), Ok(false));
        assert_eq!(is_not_made_yet(&dir.path().join("Music/Phazmo")), Ok(true));
        #[cfg(windows)]
        if let Some(drive) = ('D'..='Z').map(|c| format!("{c}:\\")).find(|d| matches!(Path::new(d).try_exists(), Ok(false))) {
            assert!(is_not_made_yet(&Path::new(&drive).join("Music")).unwrap_err().contains("not connected"));
        }
    }

    #[test]
    fn folder_kinds_follow_the_tags() {
        let song = |album: &str, artist: &str| {
            let mut track = read_library_track(Path::new("missing.mp3"), &std::fs::metadata(".").unwrap());
            (track.album, track.artist) = (Some(album.to_string()), artist.to_string());
            Arc::new(track)
        };
        let kind = |name: &str, subfolders, songs: &[(&str, &str)]| {
            let songs: Vec<_> = songs.iter().map(|(album, artist)| song(album, artist)).collect();
            folder_kind(name, subfolders, songs.len(), &songs)
        };
        assert_eq!(kind("x", 0, &[("One", "A"), ("one ", "B"), ("", "A")]), "album");
        assert_eq!(kind("x", 0, &[("One", "A"), ("Two", "A")]), "playlist");
        assert_eq!(kind("x", 0, &[("", "A"), ("", "B")]), "playlist");
        assert_eq!(kind("x", 0, &[("", "A"), ("", "A")]), "folder");
        assert_eq!(kind("x", 0, &[("One", "A")]), "folder");
        assert_eq!(kind("x", 0, &[]), "folder");
        assert_eq!(kind("x", 3, &[("One", "A"), ("One", "A")]), "folder", "mostly subfolders");
        assert_eq!(kind("SLICES", 0, &[("One", "A"), ("One", "A")]), "folder");
    }

    #[test]
    fn folders_are_described_from_their_files() {
        use crate::downloader::metadata::{edit_tags, tests::{make_sine, small_jpeg}, TagEdit};
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("source.flac");
        if !make_sine(&source, &["-c:a", "flac"]) {
            return; // no FFmpeg here
        }
        let add = |folder: &str, name: &str, album: &str, cover: bool| {
            let song = dir.path().join(folder).join(name);
            std::fs::create_dir_all(song.parent().unwrap()).unwrap();
            std::fs::copy(&source, &song).unwrap();
            let cover = cover.then(|| small_jpeg(9));
            edit_tags(&song, &TagEdit { album: Some(album.into()), cover, ..Default::default() }).unwrap();
        };
        add("Album", "1.flac", "One", false);
        for name in ["2", "3", "4", "5", "6"] {
            add("Album", &format!("{name}.flac"), "One", true);
        }
        add("Mix", "a.flac", "One", true);
        add("Mix", "b.flac", "Two", false);
        std::fs::create_dir(dir.path().join("Empty")).unwrap();

        let cache = LibraryCache::default();
        let mut folders = describe_folders(read_folder(dir.path(), false).unwrap().0, &cache);
        folders.sort_by(|a, b| a.name.cmp(&b.name));
        let got: Vec<_> = folders.iter().map(|f| (f.name.as_str(), f.kind, f.track_count, f.cover_paths.len())).collect();
        assert_eq!(got, [("Album", "album", 6, 4), ("Empty", "folder", 0, 0), ("Mix", "playlist", 2, 1)]);
        assert!(folders[0].cover_paths[0].ends_with("2.flac"));
        let json = serde_json::to_value(&folders[2]).unwrap();
        assert!(json["coverPaths"].is_array() && json["trackCount"] == 2 && json["kind"] == "playlist");
    }

    #[test]
    fn test_changed_files_are_read_again() {
        let dir = tempfile::tempdir().unwrap();
        for name in ["a.mp3", "b.mp3"] {
            std::fs::write(dir.path().join(name), b"x").unwrap();
        }
        let cache = LibraryCache::default();
        let list = || read_tracks(read_folder(dir.path(), false).unwrap().1, &cache);
        let first = list();
        std::fs::write(dir.path().join("a.mp3"), b"longer").unwrap();
        let second = list();
        let find = |list: &[Arc<LibraryTrack>], name: &str| list.iter().find(|t| t.filename == name).unwrap().clone();
        assert!(Arc::ptr_eq(&find(&first, "b.mp3"), &find(&second, "b.mp3")));
        assert_eq!((find(&first, "a.mp3").size_bytes, find(&second, "a.mp3").size_bytes), (1, 6));
        assert_eq!(cache.blocking_read().len(), 2);
    }

    #[test]
    fn tags_are_kept_for_the_next_start() {
        let dir = tempfile::tempdir().unwrap();
        for name in ["a.mp3", "b.mp3"] {
            std::fs::write(dir.path().join(name), b"x").unwrap();
        }
        let list = |cache: &LibraryCache| read_tracks(read_folder(dir.path(), false).unwrap().1, cache);
        let file = dir.path().join("library_cache.json");
        let before = LibraryCache::default();
        list(&before).iter().find(|t| t.filename == "a.mp3").unwrap().has_cover.set(true).unwrap();
        save_cache_to(&file, &before).unwrap();

        let after = LibraryCache::default();
        load_cache_from(&file, &after);
        let loaded = after.blocking_read().clone();
        std::fs::write(dir.path().join("b.mp3"), b"longer").unwrap();
        for track in list(&after) {
            let is_a = track.filename == "a.mp3";
            assert_eq!(Arc::ptr_eq(&track, &loaded[&track.path]), is_a, "only the changed file is read again");
            assert_eq!(track.has_cover.get(), is_a.then_some(&true));
        }

        // An update of Phazmo keeps them, as long as tags are read in the same way
        let saved: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&file).unwrap()).unwrap();
        for (version, format, is_kept) in [
            ("9.9.9", Some(CACHE_FORMAT), true), ("0.8.0", None, true), ("0.7.7", None, true),
            ("0.7.2", None, false), ("9.9.9", Some(CACHE_FORMAT + 1), false),
        ] {
            let mut other = saved.clone();
            other["version"] = version.into();
            other["format"] = format.into();
            if format.is_none() {
                other.as_object_mut().unwrap().remove("format");
            }
            std::fs::write(&file, other.to_string()).unwrap();
            let cache = LibraryCache::default();
            load_cache_from(&file, &cache);
            assert_eq!(cache.blocking_read().len(), if is_kept { 2 } else { 0 }, "{version} {format:?}");
        }
        std::fs::write(&file, "{").unwrap();
        let empty = LibraryCache::default();
        load_cache_from(&file, &empty);
        assert!(empty.blocking_read().is_empty());
    }

    #[test]
    fn thumbnails_are_made_once() {
        use crate::downloader::metadata::{edit_tags, tests::{make_sine, small_jpeg}, TagEdit};
        let (dir, thumbs) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let song = dir.path().join("a.flac");
        if !make_sine(&song, &["-c:a", "flac"]) {
            return; // no FFmpeg here
        }
        let files = || std::fs::read_dir(thumbs.path()).unwrap().flatten().map(|f| f.path()).collect::<Vec<_>>();
        assert_eq!(cover_thumbnail_in(thumbs.path(), &song, THUMBNAIL_SIDE), None);
        assert_eq!(std::fs::read(&files()[0]).unwrap(), NO_COVER);
        std::fs::remove_file(&files()[0]).unwrap();

        edit_tags(&song, &TagEdit { cover: Some(small_jpeg(9)), ..Default::default() }).unwrap();
        let made = cover_thumbnail_in(thumbs.path(), &song, THUMBNAIL_SIDE).unwrap();
        assert_eq!(files().len(), 1);
        assert!(files()[0].file_name().unwrap().to_str().unwrap().starts_with("v3_256_"));
        let picture = image::load_from_memory(&made).unwrap();
        assert_eq!(picture.width().max(picture.height()), 256);
        assert!(made.windows(2).any(|w| w == [0xff, 0xc0]), "baseline, not progressive");
        std::fs::write(&files()[0], b"\xff\xd8saved").unwrap();
        assert_eq!(cover_thumbnail_in(thumbs.path(), &song, THUMBNAIL_SIDE).unwrap(), b"\xff\xd8saved");
        std::fs::write(&files()[0], b"").unwrap();
        assert_eq!(cover_thumbnail_in(thumbs.path(), &song, THUMBNAIL_SIDE).unwrap(), made, "a damaged file is made again");

        for n in 0..9 {
            std::fs::write(thumbs.path().join(format!("{THUMBNAIL_PREFIX}{n}.jpg")), b"x").unwrap();
        }
        prune_thumbnails_in(thumbs.path(), 10);
        assert_eq!(files().len(), 10);
        prune_thumbnails_in(thumbs.path(), 5);
        assert_eq!(files().len(), 4);
    }

    #[test]
    fn covers_share_the_slots_and_each_is_made_once() {
        use std::sync::atomic::AtomicUsize;
        let (slots, working, most) = (CoverSlots::new(), AtomicUsize::new(0), AtomicUsize::new(0));
        let files: Vec<PathBuf> = (0..64).map(|n| PathBuf::from((n / 2).to_string())).collect();
        let done = Mutex::new(Vec::new());
        std::thread::scope(|scope| {
            for file in &files {
                scope.spawn(|| {
                    let _slot = slots.take(file);
                    if done.lock().unwrap().contains(file) {
                        return;
                    }
                    most.fetch_max(working.fetch_add(1, Ordering::SeqCst) + 1, Ordering::SeqCst);
                    std::thread::sleep(Duration::from_millis(20));
                    working.fetch_sub(1, Ordering::SeqCst);
                    done.lock().unwrap().push(file.clone());
                });
            }
        });
        assert_eq!(done.lock().unwrap().len(), 32);
        let peak = most.load(Ordering::SeqCst);
        assert!(
            (2..=MAX_COVER_SLOTS).contains(&peak),
            "expected concurrency in 2..={MAX_COVER_SLOTS}, got {peak}"
        );
        assert!(slots.busy.lock().unwrap().is_empty());
    }

    #[test]
    fn the_artist_comes_from_the_cache_while_the_file_is_the_same() {
        let dir = tempfile::tempdir().unwrap();
        let song = dir.path().join("a.mp3");
        std::fs::write(&song, b"x").unwrap();
        let meta = std::fs::metadata(&song).unwrap();
        let cache = LibraryCache::default();
        assert_eq!(cached_artist(&cache, &song, &meta), None);
        let track = LibraryTrack { artist: "The xx".into(), ..read_library_track(&song, &meta) };
        cache.blocking_write().insert(track.path.clone(), Arc::new(track));
        assert_eq!(cached_artist(&cache, &song, &meta).as_deref(), Some("The xx"));
        std::fs::write(&song, b"longer").unwrap();
        assert_eq!(cached_artist(&cache, &song, &std::fs::metadata(&song).unwrap()), None);
    }

    #[test]
    fn thumbnails_of_older_versions_are_removed() {
        let dir = tempfile::tempdir().unwrap();
        for name in ["0011.jpg", "v2_128_0011.jpg", "v3_128_0011.jpg", "v3_256_0011.jpg"] {
            std::fs::write(dir.path().join(name), b"x").unwrap();
        }
        prune_thumbnails_in(dir.path(), 10);
        let left: Vec<_> = std::fs::read_dir(dir.path()).unwrap().flatten().map(|f| f.file_name()).collect();
        assert_eq!(left, ["v3_128_0011.jpg", "v3_256_0011.jpg"]);
    }

    #[cfg(windows)]
    #[test]
    fn windows_tells_about_changes() {
        use folder_events::{wait, FolderEvents, Woken};
        let dir = tempfile::tempdir().unwrap();
        let sub = dir.path().join("Mix");
        std::fs::create_dir(&sub).unwrap();
        let events = FolderEvents::open(dir.path()).unwrap();
        let mut signature = folder_signature(dir.path(), true);
        let mut changed = |what: &str| {
            assert_eq!(wait(Some(&events), Some(Duration::from_secs(5))), Woken::Folder, "{what}");
            while wait(Some(&events), Some(SETTLE)) != Woken::Timeout {}
            let before = std::mem::replace(&mut signature, folder_signature(dir.path(), true));
            assert_ne!(before, signature, "{what}");
        };
        for file in [dir.path().join("a.mp3"), sub.join("b.mp3")] {
            std::fs::write(&file, b"x").unwrap();
            changed("a new file");
            std::fs::remove_file(&file).unwrap();
            changed("a deleted file");
        }
        wake_watcher();
        assert_eq!(wait(Some(&events), None), Woken::Place);
        assert!(FolderEvents::open(&dir.path().join("missing")).is_none());
    }

    #[test]
    fn a_full_cache_forgets_only_what_it_must() {
        let meta = std::fs::metadata(".").unwrap();
        let songs: Vec<_> = (0..10).map(|n| Arc::new(read_library_track(Path::new(&format!("{n}.mp3")), &meta))).collect();
        let full = || songs.iter().map(|t| (t.path.clone(), t.clone())).collect::<HashMap<_, _>>();
        for (added, max, left) in [(2, 20, 10), (2, 10, 8), (9, 10, 3)] {
            let mut known = full();
            make_room(&mut known, &songs[..3], added, max);
            assert_eq!(known.len(), left, "{added} of {max}");
            assert!(songs[..3].iter().all(|t| known.contains_key(&t.path)));
        }
    }

    #[test]
    fn test_dropped_file_is_found_by_name_and_size() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir(dir.path().join("Mix")).unwrap();
        std::fs::write(dir.path().join("Song.mp3"), b"other").unwrap();
        std::fs::write(dir.path().join("Mix/Song.mp3"), b"x").unwrap();
        let found = find_file(dir.path().to_path_buf(), "song.mp3", 1).unwrap();
        assert!(Path::new(&found).ends_with("Mix/Song.mp3"));
        assert_eq!(find_file(dir.path().to_path_buf(), "song.mp3", 9), None);
    }

    #[test]
    fn test_only_audio_in_the_library_is_deleted() {
        let (dir, other, data) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let (song, note, outside) = (dir.path().join("a.mp3"), dir.path().join("a.txt"), other.path().join("a.mp3"));
        for path in [&song, &note, &outside] {
            std::fs::write(path, b"x").unwrap();
        }
        let library = dir.path().to_string_lossy();
        let sneaky = dir.path().join("..").join(other.path().file_name().unwrap()).join("a.mp3");
        for path in [&note, &outside, &sneaky, &dir.path().to_path_buf()] {
            assert!(delete_file(&path.to_string_lossy(), &library, true, data.path()).is_err());
        }
        assert!(note.exists() && outside.exists());
        delete_file(&song.to_string_lossy(), &library, true, data.path()).unwrap();
        assert!(!song.exists());
    }

    #[test]
    fn lyrics_are_deleted_with_the_last_file_of_a_song() {
        let (dir, data) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let store = LyricsStore::in_data_dir(data.path());
        let file = |name: &str| dir.path().join(name);
        for name in ["a.mp3", "a.flac", "a.lrc", "b.lrc"] {
            std::fs::write(file(name), b"x").unwrap();
        }
        let delete = |name: &str| delete_file(&file(name).to_string_lossy(), &dir.path().to_string_lossy(), true, data.path()).unwrap();
        store.save(&file("a.mp3"), "saved").unwrap();
        delete("a.mp3");
        assert_eq!(store.read(&file("a.mp3")).as_deref(), Some("x"), "only the old file is left");
        assert!(file("a.lrc").exists());
        delete("a.flac");
        assert!(!file("a.lrc").exists() && file("b.lrc").exists());
    }

    /// A library with the folder `Mix`, and a data folder.
    fn library_with(files: &[&str]) -> (tempfile::TempDir, tempfile::TempDir) {
        let (dir, data) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        std::fs::create_dir(dir.path().join("Mix")).unwrap();
        for name in files {
            std::fs::write(dir.path().join(name), name).unwrap();
        }
        (dir, data)
    }

    fn move_to(root: &Path, dir: &str, names: &[&str]) -> BatchReport {
        let paths: Vec<String> = names.iter().map(|n| root.join(n).to_string_lossy().into_owned()).collect();
        move_files(&paths, &root.join(dir), root).unwrap()
    }

    #[test]
    fn songs_move_with_their_lyrics_and_never_replace_a_file() {
        let (dir, _data) = library_with(&["a.mp3", "a.lrc", "b.mp3", "b.flac", "b.lrc", "Mix/a.mp3"]);
        let file = |name: &str| dir.path().join(name);
        let text = |name: &str| std::fs::read_to_string(file(name)).unwrap();
        let report = move_to(dir.path(), "Mix", &["a.mp3", "b.mp3", "a.mp3", "Mix/a.mp3", "gone.mp3"]);
        assert_eq!((report.updated, report.skipped, report.failed), (2, 1, 1));
        assert_eq!(Path::new(&report.files[0].new_path), file("Mix/a (2).mp3"));
        assert_eq!((text("Mix/a.mp3"), text("Mix/a (2).mp3"), text("Mix/a (2).lrc")), ("Mix/a.mp3".into(), "a.mp3".into(), "a.lrc".into()));
        assert!(!file("a.mp3").exists() && !file("a.lrc").exists());
        assert!(file("Mix/b.mp3").exists() && file("b.lrc").exists(), "b.flac still needs its lyrics");

        // And back to the library folder itself
        let back = move_to(dir.path(), "", &["Mix/a (2).mp3"]);
        assert_eq!(back.updated, 1);
        assert_eq!((text("a (2).mp3"), text("a (2).lrc")), ("a.mp3".into(), "a.lrc".into()));
    }

    #[test]
    fn playlists_and_lyrics_follow_moved_songs() {
        let (dir, data) = library_with(&["a.mp3", "b.mp3", "b.flac", "b.lrc"]);
        let file = |name: &str| dir.path().join(name);
        let store = PlaylistStore::in_data_dir(data.path());
        let id = store.create("Set").unwrap().id;
        store.add(&id, vec![file("a.mp3").to_string_lossy().into_owned()]).unwrap();
        LyricsStore::in_data_dir(data.path()).save(&file("a.mp3"), "words").unwrap();
        let report = move_to(dir.path(), "Mix", &["a.mp3", "b.mp3"]);
        files_moved(data.path(), &moved_in(&report));
        assert_eq!(store.list().unwrap()[0].tracks, [report.files[0].new_path.clone()]);
        let lyrics = |name: &str| LyricsStore::in_data_dir(data.path()).read(&file(name));
        assert_eq!(lyrics("Mix/a.mp3").as_deref(), Some("words"));
        assert_eq!((lyrics("Mix/b.mp3").as_deref(), lyrics("b.flac").as_deref()), (Some("b.lrc"), Some("b.lrc")));
    }

    #[test]
    fn a_song_moved_to_another_collection_keeps_its_place_in_every_playlist() {
        let (dir, data) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let path = |name: &str| dir.path().join(name).to_string_lossy().into_owned();
        for folder in ["Garage", "Hardbass"] {
            std::fs::create_dir(dir.path().join(folder)).unwrap();
        }
        for name in ["Garage/a.mp3", "Garage/b.mp3", "Garage/c.mp3", "Hardbass/b.mp3"] {
            std::fs::write(path(name), name).unwrap();
        }
        let store = PlaylistStore::in_data_dir(data.path());
        for name in ["One", "Two"] {
            let id = store.create(name).unwrap().id;
            store.add(&id, ["Garage/a.mp3", "Garage/b.mp3", "Garage/c.mp3"].map(path).to_vec()).unwrap();
        }
        let report = move_to(dir.path(), "Hardbass", &["Garage/b.mp3"]);
        files_moved(data.path(), &moved_in(&report));
        for list in store.list().unwrap() {
            let names: Vec<_> = list.tracks.iter().map(|t| Path::new(t).strip_prefix(dir.path()).unwrap().to_path_buf()).collect();
            assert_eq!(names, ["Garage/a.mp3", "Hardbass/b (2).mp3", "Garage/c.mp3"].map(PathBuf::from), "{}", list.name);
            assert!(list.tracks.iter().all(|t| Path::new(t).is_file()));
        }
    }

    #[test]
    fn songs_move_only_inside_of_the_library() {
        let (dir, other) = library_with(&["a.mp3", "note.txt"]);
        let outside = other.path().join("b.mp3");
        std::fs::write(&outside, b"x").unwrap();
        let song = [dir.path().join("a.mp3").to_string_lossy().into_owned()];
        let sneaky = dir.path().join("..").join(other.path().file_name().unwrap());
        for target in [other.path().to_path_buf(), sneaky, dir.path().join("gone"), dir.path().join("note.txt")] {
            assert!(move_files(&song, &target, dir.path()).is_err(), "{}", target.display());
        }
        let refused = [outside.to_string_lossy().into_owned(), dir.path().join("note.txt").to_string_lossy().into_owned()];
        assert_eq!(move_files(&refused, &dir.path().join("Mix"), dir.path()).unwrap().failed, 2);
        assert!(outside.exists() && dir.path().join("note.txt").exists() && dir.path().join("a.mp3").exists());
    }

    #[test]
    fn a_move_to_another_drive_copies_first() {
        let (dir, _data) = library_with(&["a.mp3", "Mix/b.mp3"]);
        let file = |name: &str| dir.path().join(name);
        assert_eq!(copy_and_remove(&file("a.mp3"), &file("Mix/b.mp3")).unwrap_err().kind(), std::io::ErrorKind::AlreadyExists);
        assert_eq!(rename_new(&file("a.mp3"), &file("Mix/b.mp3")).unwrap_err().kind(), std::io::ErrorKind::AlreadyExists);
        copy_and_remove(&file("a.mp3"), &file("Mix/a.mp3")).unwrap();
        assert!(!file("a.mp3").exists());
        assert_eq!(std::fs::read(file("Mix/a.mp3")).unwrap(), b"a.mp3");
        assert_eq!(std::fs::read_dir(file("Mix")).unwrap().count(), 2, "no work file is left");
    }

    #[test]
    fn lyrics_are_picked_by_length() {
        let results = [
            serde_json::json!({ "duration": 300.0, "syncedLyrics": "[00:01.00]extended" }),
            serde_json::json!({ "duration": 200.0, "plainLyrics": "plain", "syncedLyrics": null }),
            serde_json::json!({ "duration": 202.0, "plainLyrics": "x", "syncedLyrics": "[00:01.00]right" }),
        ];
        assert_eq!(best_lyrics(&results, 201).as_deref(), Some("[00:01.00]right"));
        assert_eq!(best_lyrics(&results[..2], 201).as_deref(), Some("plain"));
        assert_eq!(best_lyrics(&results, 100), None);
    }

    #[test]
    fn files_from_a_stream_are_recognized() {
        use crate::downloader::metadata::{edit_tags, tests::make_sine, TagEdit};
        let dir = tempfile::tempdir().unwrap();
        let song = dir.path().join("a.flac");
        if !make_sine(&song, &["-c:a", "flac"]) {
            return; // no FFmpeg here
        }
        for (comment, from_stream) in [("ripped from CD", false), ("https://soundcloud.com/a/b | sc_id:1", true)] {
            edit_tags(&song, &TagEdit { comment: Some(comment.into()), ..Default::default() }).unwrap();
            let meta = std::fs::metadata(&song).unwrap();
            assert_eq!(read_library_track(&song, &meta).from_stream, from_stream, "{comment}");
        }
    }

    #[test]
    fn test_explorer_select_keeps_flag_outside_quotes_for_spaces() {
        let arg = format_explorer_select_arg("C:/Users/tom/Music/Nie Jestes Nim.m4a");
        assert_eq!(arg, r#"/select,"C:\Users\tom\Music\Nie Jestes Nim.m4a""#);
    }
}
