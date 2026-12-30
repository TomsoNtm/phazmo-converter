//! The Library tab: lists the audio files of a folder, watches it for changes, and finds, shows and
//! deletes single files.

use crate::downloader::metadata::{link_in_comment, musical_tags, open_tagged, read_cover_thumbnail};
use crate::downloader::musical_key;
use crate::downloader::workfiles::WORK_PREFIX;
use crate::local_media::modified_ms;
use crate::models::LibraryTrack;
use crate::lyrics_store::{sidecar, sidecar_shared, LyricsStore};
use crate::pictures::{Picture, PictureStore};
use crate::playlists::PlaylistStore;
use crate::storage::config::app_config_dir;
use crate::{data_url, parallel, path_ext_lower, recycle, AppState};
use lofty::prelude::TaggedFileExt;
use std::collections::{HashMap, HashSet};
use std::fs::{DirEntry, Metadata};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::sync::RwLock;

/// Tags read before, by path. An entry counts only while the size and time of the file are the same.
pub type LibraryCache = Arc<RwLock<HashMap<String, Arc<LibraryTrack>>>>;

const MAX_CACHE_ENTRIES: usize = 20_000;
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
        let (folders, files) = if is_default && !root.exists() {
            Default::default() // made by the first download
        } else {
            read_folder(root, recursive)?
        };
        Ok(LibraryBrowseResult {
            parent_dir: root.parent().map(|p| p.to_string_lossy().to_string()).filter(|s| !s.is_empty()),
            folders: if recursive { Vec::new() } else { with_pictures(root, describe_folders(folders, &cache)) },
            tracks: read_tracks(files, &cache),
            current_dir: dir,
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

/// The folders directly in `dir`, for the sidebar. A recursive `list_library` has none.
#[tauri::command]
pub async fn list_library_folders(state: State<'_, AppState>, dir: String) -> Result<Vec<LibraryFolder>, String> {
    let is_default = dir == state.config.read().await.output_dir;
    let cache = state.library_cache.clone();
    tokio::task::spawn_blocking(move || {
        let root = Path::new(&dir);
        if is_default && !root.exists() {
            return Ok(Vec::new()); // made by the first download
        }
        Ok(with_pictures(root, describe_folders(read_folder(root, false)?.0, &cache)))
    })
    .await
    .map_err(|e| e.to_string())?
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
    folders.sort_by_key(|f| std::cmp::Reverse(f.folder.modified_ms));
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

/// Reads the file at the first call only: the answer stays with the cached track.
fn has_cover(track: &LibraryTrack) -> bool {
    *track.has_cover.get_or_init(|| {
        let read = || {
            let (file, _) = open_tagged(Path::new(&track.path), lofty::config::ParseOptions::new().read_properties(false)).ok()?;
            Some(!file.primary_tag().or_else(|| file.first_tag())?.pictures().is_empty())
        };
        // One damaged file that crashes the reader must not hide the whole Library
        std::panic::catch_unwind(read).ok().flatten().unwrap_or(false)
    })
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
    if !to_read.is_empty() {
        let fresh = parallel::map(&to_read, |(path, meta)| Arc::new(read_library_track(path, meta)));
        let mut known = cache.blocking_write();
        make_room(&mut known, &tracks, fresh.len(), MAX_CACHE_ENTRIES);
        known.extend(fresh.iter().map(|t| (t.path.clone(), t.clone())));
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
fn collect_audio_files(dir: &Path, depth: u32, out: &mut FoundFiles) {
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
fn entry_file_meta(entry: &DirEntry) -> Option<Metadata> {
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
    if let Ok(mut watch) = state.library_watch.lock() {
        *watch = dir.map(|d| (d, recursive));
    }
}

/// Sends `library-changed` when the folder on screen changes. Does nothing while the window is hidden.
pub async fn run_watcher(app: AppHandle) {
    let mut last = None;
    loop {
        tokio::time::sleep(Duration::from_millis(1500)).await;
        let is_visible = app
            .get_webview_window("main")
            .is_some_and(|w| w.is_visible().unwrap_or(false) && !w.is_minimized().unwrap_or(false));
        let watched = app.state::<AppState>().library_watch.lock().ok().and_then(|w| w.clone());
        let Some((dir, recursive)) = watched.filter(|_| is_visible) else { continue };
        let started = Instant::now();
        let folder = PathBuf::from(&dir);
        let Ok(signature) = tokio::task::spawn_blocking(move || folder_signature(&folder, recursive)).await else { continue };
        let now = ((dir, recursive), signature);
        if last.as_ref().is_some_and(|(place, sig)| *place == now.0 && *sig != signature) {
            let _ = app.emit("library-changed", ());
        }
        last = Some(now);
        // Slow or huge folders are checked less often
        tokio::time::sleep(started.elapsed() * 10).await;
    }
}

/// Thumbnail of an embedded cover for library rows and the mini player.
#[tauri::command]
pub async fn get_library_cover(path: String) -> Result<Option<String>, String> {
    // Scrolling fast asks for many covers at once; decode only a few at a time
    static SLOTS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(4);
    let _slot = SLOTS.acquire().await.map_err(|e| e.to_string())?;
    tokio::task::spawn_blocking(move || read_cover_thumbnail(Path::new(&path), 160).map(|jpeg| data_url("image/jpeg", &jpeg)))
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

fn is_path_within_dir(file: &Path, dir: &Path) -> bool {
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
