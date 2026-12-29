//! The Library tab: lists the audio files of a folder, watches it for changes, and finds, shows and
//! deletes single files.

use crate::downloader::metadata::{link_in_comment, musical_tags, open_tagged, read_cover_thumbnail};
use crate::downloader::musical_key;
use crate::downloader::workfiles::WORK_PREFIX;
use crate::local_media::modified_ms;
use crate::models::LibraryTrack;
use crate::{data_url, parallel, path_ext_lower, recycle, AppState};
use std::collections::HashMap;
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
    tokio::task::spawn_blocking(move || {
        let root = Path::new(&dir);
        let (folders, files) = if is_default && !root.exists() {
            Default::default() // made by the first download
        } else {
            read_folder(root, recursive.unwrap_or(false))?
        };
        Ok(LibraryBrowseResult {
            parent_dir: root.parent().map(|p| p.to_string_lossy().to_string()).filter(|s| !s.is_empty()),
            folders,
            tracks: read_tracks(files, &cache),
            current_dir: dir,
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

type FoundFiles = Vec<(PathBuf, Metadata)>;

/// Subfolders and audio files. A recursive list has all files below `root` and no folders.
fn read_folder(root: &Path, recursive: bool) -> Result<(Vec<LibraryFolder>, FoundFiles), String> {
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
            let is_track = |e: &DirEntry| is_library_file(&e.path()) && e.file_type().is_ok_and(|t| !t.is_dir());
            folders.push(LibraryFolder {
                track_count: std::fs::read_dir(&path).map_or(0, |sub| sub.flatten().filter(is_track).count()),
                path: path.to_string_lossy().to_string(),
                name,
                modified_ms: modified_ms(&meta),
            });
        }
    }
    folders.sort_by_key(|f| std::cmp::Reverse(f.modified_ms));
    Ok((folders, files))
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
        if known.len() + fresh.len() > MAX_CACHE_ENTRIES.max(tracks.len() + fresh.len()) {
            // Keep what is on the screen and forget the other folders
            known.clear();
            known.extend(tracks.iter().map(|t| (t.path.clone(), t.clone())));
        }
        known.extend(fresh.iter().map(|t| (t.path.clone(), t.clone())));
        tracks.extend(fresh);
    }
    tracks.sort_by_key(|t| std::cmp::Reverse(t.modified_ms));
    tracks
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
fn is_library_file(p: &Path) -> bool {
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

const DELETABLE_EXTS: &[&str] = &["m4a", "mp3", "flac", "opus", "ogg", "wav", "aac"];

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
    tokio::task::spawn_blocking(move || delete_file(&file, &output_dir, permanent.unwrap_or(false)))
        .await
        .map_err(|e| e.to_string())??;
    state.forget_library_entries(&[path]).await;
    Ok(())
}

fn delete_file(path: &str, output_dir: &str, permanent: bool) -> Result<(), String> {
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
    let lyrics = file.with_extension("lrc");
    if lyrics.is_file() && !lyrics_shared(&file, &[]) {
        let _ = remove(&lyrics); // the song itself is gone, so this is no reason to report a failure
    }
    Ok(())
}

/// Another file of the same song (`song.flac` next to `song.mp3`) uses the same lyrics.
fn lyrics_shared(song: &Path, except: &[&Path]) -> bool {
    DELETABLE_EXTS.iter().map(|ext| song.with_extension(ext)).any(|p| p != song && !except.contains(&p.as_path()) && p.is_file())
}

/// Give the `.lrc` files of renamed songs their new names. Never replaces other lyrics.
pub(crate) fn move_lyrics(moved: &[(PathBuf, PathBuf)]) {
    let new_names: Vec<&Path> = moved.iter().map(|(_, to)| to.as_path()).collect();
    let mut left: Vec<_> = moved.iter().map(|(from, to)| (from, from.with_extension("lrc"), to.with_extension("lrc"))).collect();
    left.retain(|(_, from, to)| from != to && from.is_file());
    // One song may take the old name of another, whose lyrics have to go first
    loop {
        let before = left.len();
        left.retain(|(song, from, to)| {
            let same_file = from.to_string_lossy().to_lowercase() == to.to_string_lossy().to_lowercase();
            if to.exists() && !same_file {
                return true;
            }
            let _ = if lyrics_shared(song, &new_names) { std::fs::copy(from, to).map(|_| ()) } else { std::fs::rename(from, to) };
            false
        });
        if left.is_empty() || left.len() == before {
            return;
        }
    }
}

/// Songs renamed by the batch tools: old and new path.
#[tauri::command]
pub async fn move_lyrics_files(moved: Vec<(PathBuf, PathBuf)>) -> Result<(), String> {
    tokio::task::spawn_blocking(move || {
        let ok = |(from, to): &(PathBuf, PathBuf)| is_library_file(from) && is_library_file(to) && to.is_file() && from.parent() == to.parent();
        move_lyrics(&moved.into_iter().filter(ok).collect::<Vec<_>>());
    })
    .await
    .map_err(|e| e.to_string())
}

const MAX_LYRICS_BYTES: u64 = 1024 * 1024;

fn lyrics_text(song: &Path) -> Option<String> {
    let file = song.with_extension("lrc");
    if !is_library_file(song) || std::fs::metadata(&file).ok()?.len() > MAX_LYRICS_BYTES {
        return None;
    }
    let bytes = std::fs::read(file).ok()?;
    let text = String::from_utf8_lossy(&bytes).trim_start_matches('\u{feff}').trim().to_string();
    (!text.is_empty()).then_some(text)
}

/// Text of the `.lrc` file next to a song.
#[tauri::command]
pub async fn read_lyrics(path: String) -> Result<Option<String>, String> {
    tokio::task::spawn_blocking(move || lyrics_text(Path::new(&path))).await.map_err(|e| e.to_string())
}

/// Lyrics from one LRCLIB answer: with times when it has them. The flag tells which.
fn lrclib_lyrics(json: &serde_json::Value) -> Option<(bool, String)> {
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

/// Get lyrics from the free public LRCLIB database and keep them next to the song.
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
    tokio::fs::write(song.with_extension("lrc"), &text).await.map_err(|e| format!("Could not save the lyrics: {e}"))?;
    Ok(text)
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
        assert_eq!((folders.len(), folders[0].name.as_str(), folders[0].track_count, files.len()), (1, "Playlist", 1, 1));

        let before = folder_signature(dir.path(), true);
        assert_eq!(before, folder_signature(dir.path(), true));
        std::fs::write(sub.join("d.mp3"), b"xy").unwrap();
        assert_ne!(before, folder_signature(dir.path(), true));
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
        let (dir, other) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let (song, note, outside) = (dir.path().join("a.mp3"), dir.path().join("a.txt"), other.path().join("a.mp3"));
        for path in [&song, &note, &outside] {
            std::fs::write(path, b"x").unwrap();
        }
        let library = dir.path().to_string_lossy();
        let sneaky = dir.path().join("..").join(other.path().file_name().unwrap()).join("a.mp3");
        for path in [&note, &outside, &sneaky, &dir.path().to_path_buf()] {
            assert!(delete_file(&path.to_string_lossy(), &library, true).is_err());
        }
        assert!(note.exists() && outside.exists());
        delete_file(&song.to_string_lossy(), &library, true).unwrap();
        assert!(!song.exists());
    }

    #[test]
    fn lyrics_are_deleted_with_the_last_file_of_a_song() {
        let dir = tempfile::tempdir().unwrap();
        let file = |name: &str| dir.path().join(name);
        for name in ["a.mp3", "a.flac", "a.lrc", "b.lrc"] {
            std::fs::write(file(name), b"x").unwrap();
        }
        let delete = |name: &str| delete_file(&file(name).to_string_lossy(), &dir.path().to_string_lossy(), true).unwrap();
        delete("a.mp3");
        assert!(file("a.lrc").exists());
        delete("a.flac");
        assert!(!file("a.lrc").exists() && file("b.lrc").exists());
    }

    #[test]
    fn lyrics_are_read_and_picked_by_length() {
        let dir = tempfile::tempdir().unwrap();
        let song = dir.path().join("a.mp3");
        assert_eq!(lyrics_text(&song), None);
        std::fs::write(dir.path().join("a.lrc"), "\u{feff}[00:01.00]Hej\r\n").unwrap();
        assert_eq!(lyrics_text(&song).as_deref(), Some("[00:01.00]Hej"));
        assert_eq!(lyrics_text(&dir.path().join("a.txt")), None);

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
