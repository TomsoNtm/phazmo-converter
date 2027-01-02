//! Changing one file the user already has: its tags and name, trimming, normalizing and another recording.
//! The finished file is always made next to the original first.

use crate::downloader::engine::detect_downloaded_codec;
use crate::downloader::ffmpeg::{background_ffmpeg, build_audio_filters, detect_ffmpeg, effective_trim, mark_as_plain_wav, process_audio, FfmpegError};
use crate::downloader::metadata::{
    carry_over_id3v2, comment_with_note, edit_tags, format_for_ext, link_in_comment, lock_tags, musical_tags, open_tagged, read_comment,
    read_existing_tags, read_source_info, split_comment, update_metadata, ExistingTags, MetadataError, TagEdit, MAX_COVER_BYTES,
};
use crate::downloader::musical_key;
use crate::downloader::workfiles::{publish, work_path};
use crate::models::{AudioFormat, AudioQuality, StreamCodec};
use crate::soundcloud::api::sanitize_filename;
use crate::storage::config::app_config_dir;
use crate::temp_files::TempFile;
use crate::local_media::check_local_path;
use crate::models::WatchedPlaylist;
use crate::playlists::{dir_key, PlaylistStore};
use crate::storage::config::save_config;
use crate::{audio_undo, data_url, library, path_ext_lower, preview, recycle, tag_journal, AppState};
use std::path::{Path, PathBuf};
use tauri::State;

const NOT_FOUND: &str = "Audio file not found.";

/// The first name from `name(1)`, `name(2)`... that no other file in `dir` has.
pub(crate) fn free_path(dir: &Path, name: impl Fn(u32) -> String) -> PathBuf {
    (1u32..).map(|n| dir.join(name(n))).find(|p| !p.exists()).expect("some number is free")
}

async fn blocking<T: Send + 'static>(work: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tokio::task::spawn_blocking(work).await.map_err(|e| e.to_string())?
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EditableFileTags {
    title: String,
    artist: String,
    album: String,
    year: Option<u32>,
    genre: String,
    /// The user's own part of the comment
    comment: String,
    /// Page the file came from. It shares the comment tag and cannot be edited.
    source_link: Option<String>,
    bpm: Option<f64>,
    /// Shown form, for example `8A (Am)`
    initial_key: Option<String>,
    artwork_data_url: Option<String>,
}

#[tauri::command]
pub async fn read_file_tags(path: String) -> Result<EditableFileTags, String> {
    blocking(move || {
        use lofty::prelude::*;
        let path = Path::new(&path);
        if !path.is_file() {
            return Err(NOT_FOUND.into());
        }
        let mut found = EditableFileTags {
            title: path.file_stem().and_then(|s| s.to_str()).unwrap_or("Untitled").to_string(),
            artist: String::new(),
            album: String::new(),
            year: None,
            genre: String::new(),
            comment: String::new(),
            source_link: None,
            bpm: None,
            initial_key: None,
            artwork_data_url: None,
        };
        let Ok((file, mp4_tempo)) = open_tagged(path, lofty::config::ParseOptions::new()) else { return Ok(found) };
        let Some(tag) = file.primary_tag().or_else(|| file.first_tag()) else { return Ok(found) };
        if let Some(title) = tag.title().filter(|t| !t.trim().is_empty()) {
            found.title = title.into_owned();
        }
        found.artist = tag.artist().unwrap_or_default().into_owned();
        found.album = tag.album().unwrap_or_default().into_owned();
        found.year = tag.year();
        found.genre = tag.genre().unwrap_or_default().into_owned();
        let comment = tag.comment().unwrap_or_default();
        found.comment = split_comment(&comment).1;
        found.source_link = link_in_comment(&comment).map(str::to_string);
        let (bpm, key) = musical_tags(tag, mp4_tempo);
        (found.bpm, found.initial_key) = (bpm, key.map(|k| musical_key::label(&k)));
        let cover = tag.pictures().first().filter(|pic| (1..=MAX_COVER_BYTES).contains(&pic.data().len()));
        found.artwork_data_url = cover.map(|pic| {
            let mime = match pic.mime_type() {
                Some(lofty::picture::MimeType::Png) => "image/png",
                Some(lofty::picture::MimeType::Unknown(s)) if s.contains("webp") => "image/webp",
                _ => "image/jpeg",
            };
            data_url(mime, pic.data())
        });
        Ok(found)
    })
    .await
}

/// What the tag window sends.
#[derive(Default)]
struct FormTags {
    title: String,
    artist: String,
    album: Option<String>,
    year: Option<u32>,
    genre: Option<String>,
    comment: Option<String>,
    custom_cover_path: Option<String>,
}

fn write_form(file: &Path, form: FormTags) -> Result<(), String> {
    let ext = path_ext_lower(file);
    if format_for_ext(&ext).is_none() {
        return Err(format!("Tag editing is not supported for .{ext} files."));
    }
    // The analysis of BPM and key may write to the same file in the background
    let tags = lock_tags(file);
    // Keeps genre, track numbers, BPM/key and the current cover unless replaced below
    let ExistingTags { mut track, mut artwork, .. } = read_existing_tags(file);
    if let Some(cover) = form.custom_cover_path {
        let bytes = std::fs::read(cover).map_err(|e| format!("Failed reading cover: {}", e))?;
        if !(1..=MAX_COVER_BYTES).contains(&bytes.len()) {
            return Err("Cover image must be under 8 MB.".into());
        }
        artwork = Some(bytes);
    }
    track.title = form.title.trim().to_string();
    track.artist = form.artist.trim().to_string();
    track.album = form.album.map(|a| a.trim().to_string()).filter(|a| !a.is_empty());
    track.year = form.year;
    if let Some(genre) = form.genre {
        track.genre = Some(genre.trim().to_string());
    }
    let comment = form.comment.and_then(|note| changed_comment(file, &note));
    // One edit, because every one writes the whole file
    tags.edit(&TagEdit { cover: artwork, comment, ..TagEdit::from_track(&track) }).map_err(|e| e.to_string())
}

/// Returns the path of the file, which is new when it was renamed.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn save_file_tags(
    state: State<'_, AppState>,
    path: String,
    title: String,
    artist: String,
    album: Option<String>,
    year: Option<u32>,
    genre: Option<String>,
    comment: Option<String>,
    custom_cover_path: Option<String>,
    new_filename: Option<String>,
) -> Result<String, String> {
    let file = PathBuf::from(&path);
    let final_path = blocking(move || {
        if !file.is_file() {
            return Err(NOT_FOUND.into());
        }
        write_form(&file, FormTags { title, artist, album, year, genre, comment, custom_cover_path })?;
        match new_filename {
            Some(name) => {
                let ext = path_ext_lower(&file);
                rename(file, &sanitize_filename(name.trim()), &ext, &app_config_dir())
            }
            None => Ok(file),
        }
    })
    .await?;
    let final_path = final_path.to_string_lossy().to_string();
    state.forget_library_entries(&[path, final_path.clone()]).await;
    Ok(final_path)
}

/// Change the user's part of the comment. The link that Sync and Switch Source need stays.
fn save_note(file: &Path, note: &str) -> Result<(), MetadataError> {
    match changed_comment(file, note) {
        Some(comment) => edit_tags(file, &TagEdit { comment: Some(comment), ..Default::default() }),
        None => Ok(()),
    }
}

/// The whole comment with a new note of the user. None when the file has this note already.
fn changed_comment(file: &Path, note: &str) -> Option<String> {
    let old = read_comment(file);
    (split_comment(&old).1.trim() != note.trim()).then(|| comment_with_note(&old, note))
}

/// Rename a file in its folder; ` (2)` and so on when another file has the name.
fn rename(file: PathBuf, new_stem: &str, ext: &str, data_dir: &Path) -> Result<PathBuf, String> {
    let Some(dir) = file.parent().filter(|_| file.file_stem() != Some(new_stem.as_ref())) else {
        return Ok(file);
    };
    let lower = |p: &Path| p.to_string_lossy().to_lowercase();
    // A name that differs only in letter case belongs to this very file
    let target = (1u32..)
        .map(|n| dir.join(if n == 1 { format!("{new_stem}.{ext}") } else { format!("{new_stem} ({n}).{ext}") }))
        .find(|p| !p.exists() || lower(p) == lower(&file))
        .expect("some number is free");
    if target == file {
        return Ok(file);
    }
    {
        let _tags = lock_tags(&file);
        std::fs::rename(&file, &target).map_err(|e| format!("Tags saved, but rename failed (stop playback first): {}", e))?;
    }
    let moved = [(file, target.clone())];
    {
        let _lock = tag_journal::lock();
        tag_journal::files_moved(&tag_journal::app_dir(), "", &moved);
    }
    audio_undo::files_moved(&moved);
    library::files_moved(data_dir, &moved);
    Ok(target)
}

/// A folder of the library that may be renamed or deleted.
struct LibraryDir {
    /// As the window shows it
    path: PathBuf,
    /// The long form, which Windows takes at any length
    real: PathBuf,
}

impl LibraryDir {
    /// Never the library folder itself, a folder outside of it or a link to one.
    fn check(folder: &str, output_dir: &str) -> Result<Self, String> {
        let given = Path::new(folder.trim());
        check_local_path(given)?;
        if !given.is_absolute() {
            return Err("The collection needs a full path.".into());
        }
        let path: PathBuf = given.components().collect(); // without a slash at the end
        let meta = std::fs::symlink_metadata(&path).map_err(|_| "The collection is no longer on the disk.")?;
        if !meta.is_dir() {
            return Err("This is not a folder.".into());
        }
        let library = std::fs::canonicalize(output_dir).map_err(|_| "Configured output folder does not exist.")?;
        let real = std::fs::canonicalize(&path).map_err(|_| "The collection is no longer on the disk.")?;
        if real == library || !library::is_path_within_dir(&real, &library) {
            return Err("Only folders inside the library folder can be changed.".into());
        }
        Ok(Self { path, real })
    }

    /// Its songs by the paths that the window uses.
    fn songs(&self) -> Vec<PathBuf> {
        let mut files = Vec::new();
        library::collect_audio_files(&self.real, u32::MAX, &mut files);
        files.iter().filter_map(|(song, _)| Some(self.path.join(song.strip_prefix(&self.real).ok()?))).collect()
    }
}

/// Unlike the name of a download it is not repaired: the user should get the name they typed, or an error.
fn check_folder_name(name: &str) -> Result<&str, String> {
    let name = name.trim();
    if name.is_empty() {
        return Err("Enter a name for the collection.".into());
    }
    if name.starts_with('.') || sanitize_filename(name) != name {
        return Err("This name cannot be used for a folder. Leave out < > : \" / \\ | ? * and dots at the start or end.".into());
    }
    Ok(name)
}

/// Returns the new path and the songs that moved with the folder.
fn rename_folder(folder: &str, new_name: &str, output_dir: &str, data_dir: &Path) -> Result<(PathBuf, Vec<(PathBuf, PathBuf)>), String> {
    let name = check_folder_name(new_name)?;
    let dir = LibraryDir::check(folder, output_dir)?;
    let target = dir.path.with_file_name(name);
    if dir.path == target {
        return Ok((target, Vec::new()));
    }
    let moved: Vec<_> = dir
        .songs()
        .into_iter()
        .filter_map(|song| Some((song.clone(), target.join(song.strip_prefix(&dir.path).ok()?))))
        .collect();
    library::move_new(&dir.real, &dir.real.with_file_name(name)).map_err(|e| match e.kind() {
        std::io::ErrorKind::AlreadyExists => format!("\"{name}\" already exists."),
        _ => format!("Could not rename the collection. Stop playback of its songs and try again: {e}"),
    })?;
    library::files_moved(data_dir, &moved);
    let _ = PlaylistStore::in_data_dir(data_dir).folder_moved(&dir.path, &target); // the folder has its new name already
    Ok((target, moved))
}

/// Watched playlists go on saving to a folder that got a new name. Returns whether any did.
fn follow_folder(watched: &mut [WatchedPlaylist], output_dir: &str, from: &Path, new_name: &str) -> bool {
    let key = dir_key(&from.to_string_lossy());
    let mut changed = false;
    for playlist in watched {
        if dir_key(&Path::new(output_dir).join(playlist.folder()).to_string_lossy()) == key {
            playlist.folder_name = Some(new_name.to_string());
            changed = true;
        }
    }
    changed
}

fn refuse_while_downloading(state: &AppState) -> Result<(), String> {
    // A running download would make the old folder again or lose its place
    if state.is_downloading() { Err("Wait until the downloads are finished.".into()) } else { Ok(()) }
}

/// The thread of the watcher needs a moment to let the folder go.
fn wait_for_watcher(is_watched: bool) {
    if is_watched {
        std::thread::sleep(std::time::Duration::from_millis(200));
    }
}

/// Rename a collection on the disk. Returns its new path.
#[tauri::command]
pub async fn rename_library_folder(state: State<'_, AppState>, folder_path: String, new_name: String) -> Result<String, String> {
    refuse_while_downloading(&state)?;
    // Held to the end, so nobody saves settings with the old folder in between
    let mut config = state.config.write().await;
    let output_dir = config.output_dir.clone();
    let watch = state.stop_watching(Path::new(&folder_path));
    let (from, library) = (folder_path.clone(), output_dir.clone());
    let is_watched = watch.is_some();
    let renamed = blocking(move || {
        wait_for_watcher(is_watched);
        let (target, moved) = rename_folder(&from, &new_name, &library, &app_config_dir())?;
        {
            let _lock = tag_journal::lock();
            tag_journal::files_moved(&tag_journal::app_dir(), "", &moved);
        }
        audio_undo::files_moved(&moved);
        Ok((target, moved))
    })
    .await;
    if renamed.is_err() {
        state.watch_again(watch);
    }
    let (target, moved) = renamed?;
    let name = target.file_name().unwrap_or_default().to_string_lossy().into_owned();
    if follow_folder(&mut config.watched_playlists, &output_dir, Path::new(folder_path.trim()), &name) {
        let to_save = config.clone();
        let _ = blocking(move || save_config(&to_save)).await; // the next change of the settings saves it too
    }
    drop(config);
    let text = |path: &PathBuf| path.to_string_lossy().into_owned();
    let changed: Vec<String> = moved.iter().flat_map(|(from, to)| [text(from), text(to)]).collect();
    state.forget_library_entries(&changed).await;
    Ok(text(&target))
}

/// `recycle` is replaced in tests. Returns the songs that were in the folder.
fn delete_folder(folder: &str, output_dir: &str, recycle: impl Fn(&Path) -> Result<(), String>) -> Result<Vec<PathBuf>, String> {
    let dir = LibraryDir::check(folder, output_dir)?;
    let songs = dir.songs();
    recycle(&dir.real)?;
    Ok(songs)
}

/// Move a collection with everything in it to the Recycle Bin. It is never deleted for good: without a bin on the
/// drive the answer is `NO_RECYCLE_BIN`. Playlists and lyrics keep its songs, so restoring the folder restores all.
#[tauri::command]
pub async fn delete_library_folder(state: State<'_, AppState>, folder_path: String) -> Result<(), String> {
    refuse_while_downloading(&state)?;
    let output_dir = state.config.read().await.output_dir.clone();
    let watch = state.stop_watching(Path::new(&folder_path));
    let is_watched = watch.is_some();
    let deleted = blocking(move || {
        wait_for_watcher(is_watched);
        delete_folder(&folder_path, &output_dir, recycle::move_to_recycle_bin)
    })
    .await;
    if deleted.is_err() {
        state.watch_again(watch);
    }
    let songs: Vec<String> = deleted?.iter().map(|song| song.to_string_lossy().into_owned()).collect();
    state.forget_library_entries(&songs).await;
    Ok(())
}

#[derive(Clone, Copy, PartialEq)]
enum Action {
    Trim,
    Normalize,
    Replace,
}

impl Action {
    /// Name in the list of changes that can be undone.
    fn name(self) -> &'static str {
        match self {
            Self::Trim => "trim",
            Self::Normalize => "normalize",
            Self::Replace => "replace",
        }
    }

    fn need_ffmpeg(self) -> String {
        let what = match self {
            Self::Trim => "trim",
            Self::Normalize => "normalize",
            Self::Replace => "replace",
        };
        format!("FFmpeg is required to {what} audio.")
    }

    /// WAV and OGG had their own FFmpeg commands once and still have their own words.
    fn error(self, ext: &str, e: FfmpegError) -> String {
        match (self, ext, e) {
            (Self::Normalize, "wav", _) => "FFmpeg WAV normalization failed.".into(),
            (Self::Trim, "wav" | "ogg", FfmpegError::ProcessFailed(text)) => text,
            (Self::Replace, "wav" | "ogg", FfmpegError::ProcessFailed(text)) => format!("FFmpeg: {text}"),
            (_, _, e) => e.to_string(),
        }
    }
}

/// Part of the audio to keep, with fades. The default keeps everything.
#[derive(Default)]
pub(crate) struct Cut {
    pub start: Option<f64>,
    pub end: Option<f64>,
    /// Length of the whole recording, 0 when unknown
    pub total: f64,
    pub fade_in: Option<f64>,
    pub fade_out: Option<f64>,
}

/// Make a work file next to `original` in its format from `input`, which is the original itself or
/// another recording.
async fn encode(action: Action, input: &Path, original: &Path, cut: Cut, normalize: bool, flac_level: u8) -> Result<TempFile, String> {
    let ffmpeg = detect_ffmpeg().await.path.ok_or_else(|| action.need_ffmpeg())?;
    let ext = path_ext_lower(original);
    let known = format_for_ext(&ext);
    let out_ext = if known.is_some() { &ext } else { "m4a" };
    let format = known.unwrap_or(AudioFormat::M4a);
    let work = TempFile::new(work_path(original.parent().unwrap_or(Path::new(".")), out_ext));
    let made = if format == AudioFormat::Wav {
        encode_wav(&ffmpeg, input, original, work.path(), &cut, normalize).await
    } else {
        // A new recording that already has the right codec is copied without a loss
        let codec = if action == Action::Replace && ext != "ogg" {
            detect_downloaded_codec(input, StreamCodec::Original)
        } else {
            StreamCodec::Original
        };
        let quality = if format == AudioFormat::Mp3 { AudioQuality::Kbps320 } else { AudioQuality::Best };
        process_audio(
            &ffmpeg, input, work.path(), &codec, &format, &quality, cut.start, cut.end, cut.total, cut.fade_in, cut.fade_out,
            normalize, flac_level, 2,
        )
        .await
    };
    made.map_err(|e| action.error(&ext, e))?;
    Ok(work)
}

/// WAV keeps the bit depth of the original, and its sample rate when it is only trimmed.
async fn encode_wav(ffmpeg: &str, input: &Path, original: &Path, out: &Path, cut: &Cut, normalize: bool) -> Result<(), FfmpegError> {
    let mut cmd = background_ffmpeg(ffmpeg);
    cmd.args(["-y", "-loglevel", "error", "-threads", "2"]);
    let (start, end) = effective_trim(cut.start, cut.end);
    for (option, time) in [("-ss", start), ("-to", end)] {
        if let Some(time) = time {
            cmd.arg(option).arg(format!("{time:.3}"));
        }
    }
    cmd.arg("-i").arg(input).args(["-vn", "-sn", "-dn", "-map", "0:a:0"]);
    if let Some(filters) = build_audio_filters(start, end, cut.total, cut.fade_in, cut.fade_out, normalize) {
        cmd.arg("-af").arg(filters);
    }
    if normalize || input != original {
        cmd.args(["-ar", "48000"]);
    }
    let result = crate::child_job::output(cmd.args(["-c:a", wav_pcm_codec(original)]).arg(out)).await?;
    if !result.status.success() {
        return Err(FfmpegError::ProcessFailed(String::from_utf8_lossy(&result.stderr).trim().to_string()));
    }
    mark_as_plain_wav(out).await?;
    Ok(())
}

/// Keep 24-bit (and deeper) WAV sources at 24-bit when re-encoding; 16-bit files stay 16-bit.
fn wav_pcm_codec(path: &Path) -> &'static str {
    use lofty::prelude::*;
    let depth = lofty::probe::Probe::open(path).and_then(|pr| pr.read()).ok().and_then(|tf| tf.properties().bit_depth());
    match depth {
        Some(bits) if bits <= 16 => "pcm_s16le",
        _ => "pcm_s24le",
    }
}

/// Swap the original for the finished file. The original can be brought back with Undo.
fn replace_original(work: TempFile, original: &Path, action: Action) -> Result<(), String> {
    let _tags = lock_tags(original);
    let res = audio_undo::replace_with_undo(work.path(), original, action.name());
    // If the original could not be put back the new file has to stay
    if res.is_err() && !original.exists() {
        work.keep();
    }
    res
}

/// Put the edited audio in the place of the original, or next to it as `<name> (<label>)`.
async fn save_edit(
    state: &AppState,
    action: Action,
    work: TempFile,
    original: PathBuf,
    overwrite: bool,
    label: &str,
) -> Result<String, String> {
    let saved = if overwrite {
        let target = original.clone();
        blocking(move || replace_original(work, &target, action)).await?;
        original.clone()
    } else {
        let part = |p: Option<&std::ffi::OsStr>, default: &str| p.and_then(|s| s.to_str()).unwrap_or(default).to_string();
        let (stem, ext) = (part(original.file_stem(), "track"), part(work.path().extension(), ""));
        let target = free_path(original.parent().unwrap_or(Path::new(".")), |n| match n {
            1 => format!("{stem} ({label}).{ext}"),
            n => format!("{stem} ({label} {n}).{ext}"),
        });
        let kind = if action == Action::Trim { "trimmed" } else { "normalized" };
        publish(work.path(), &target).await.map_err(|e| format!("Failed saving {kind} copy: {}", e))?;
        target
    };
    let saved = saved.to_string_lossy().to_string();
    state.forget_library_entries(&[original.to_string_lossy().to_string(), saved.clone()]).await;
    Ok(saved)
}

async fn existing_tags(path: &Path) -> Result<ExistingTags, String> {
    let path = path.to_path_buf();
    blocking(move || if path.is_file() { Ok(read_existing_tags(&path)) } else { Err(NOT_FOUND.into()) }).await
}

/// How far the end of an untouched file may lie before the length from its header. The player leaves out the
/// padding of the codec, which the header counts, so for lossy files the two differ by up to two codec frames.
fn end_tolerance(ext: &str) -> f64 {
    if matches!(ext, "wav" | "flac") { 0.001 } else { 0.06 }
}

/// An edit that changes nothing would only encode the file once more, with a loss.
fn check_trim_changes(start: f64, end: f64, duration: f64, fade_in: f64, fade_out: f64, ext: &str) -> Result<(), String> {
    const EPS: f64 = 0.001;
    // Without a known length nobody can say that the end was not moved
    let is_whole = duration > 0.0 && start <= EPS && end >= duration - end_tolerance(ext);
    if is_whole && fade_in <= EPS && fade_out <= EPS { Err("No trim or fade changes to save".into()) } else { Ok(()) }
}

#[tauri::command]
pub async fn trim_local_file(
    state: State<'_, AppState>,
    path: String,
    start_sec: f64,
    end_sec: f64,
    fade_in_sec: Option<f64>,
    fade_out_sec: Option<f64>,
    overwrite: bool,
) -> Result<String, String> {
    let src = PathBuf::from(&path);
    let existing = existing_tags(&src).await?;
    if effective_trim(Some(start_sec), Some(end_sec)).1.is_none() {
        return Err("Trim range is too short.".into());
    }
    let (fade_in, fade_out) = (fade_in_sec.unwrap_or(0.0), fade_out_sec.unwrap_or(0.0));
    check_trim_changes(start_sec, end_sec, existing.duration_sec, fade_in, fade_out, &path_ext_lower(&src))?;
    let cut = Cut {
        start: Some(start_sec),
        end: Some(end_sec),
        total: if existing.duration_sec > 0.0 { existing.duration_sec } else { end_sec },
        fade_in: fade_in_sec,
        fade_out: fade_out_sec,
    };
    let flac_level = state.config.read().await.flac_compression;
    let work = encode(Action::Trim, &src, &src, cut, false, flac_level).await?;
    let work = blocking(move || {
        update_metadata(work.path(), &existing.track, existing.artwork.as_deref())
            .map_err(|e| format!("Failed writing metadata to trimmed file: {}", e))?;
        Ok(work)
    })
    .await?;
    save_edit(&state, Action::Trim, work, src, overwrite, "trimmed").await
}

/// Loudness normalization (EBU R128, -14 LUFS) of a file, keeping its format, tags and cover.
#[tauri::command]
pub async fn normalize_local_file(state: State<'_, AppState>, path: String, overwrite: bool) -> Result<String, String> {
    let src = PathBuf::from(path.trim());
    let ext = path_ext_lower(&src);
    let existing = existing_tags(&src).await?;
    if !matches!(ext.as_str(), "mp3" | "m4a" | "flac" | "opus" | "ogg" | "wav") {
        return Err(format!("Normalizing .{ext} files is not supported."));
    }
    let cut = Cut { total: existing.duration_sec, ..Default::default() };
    let flac_level = state.config.read().await.flac_compression;
    let work = encode(Action::Normalize, &src, &src, cut, true, flac_level).await?;
    let original = src.clone();
    let work = blocking(move || {
        let tagged = if ext == "mp3" { carry_over_id3v2(&original, work.path()) } else { Ok(()) };
        tagged
            .and_then(|()| update_metadata(work.path(), &existing.track, existing.artwork.as_deref()))
            .map_err(|e| format!("Failed writing metadata to normalized file: {}", e))?;
        Ok(work)
    })
    .await?;
    save_edit(&state, Action::Normalize, work, src, overwrite, "-14 LUFS").await
}

/// Put another recording into an existing file. Name, tags and cover stay; the old file goes to
/// the Recycle Bin only when the new one is complete.
#[tauri::command]
pub async fn replace_library_audio(state: State<'_, AppState>, path: String, url: String, normalize: bool) -> Result<(), String> {
    let src = PathBuf::from(&path);
    let mut existing = existing_tags(&src).await?;
    let ext = path_ext_lower(&src);
    if format_for_ext(&ext).is_none() {
        return Err(format!("Replacing audio in .{ext} files is not supported."));
    }
    // Before the download, which would be for nothing
    detect_ffmpeg().await.path.ok_or_else(|| Action::Replace.need_ffmpeg())?;
    let raw = TempFile::in_temp_dir("replace", "raw").map_err(|e| e.to_string())?;
    preview::download_page_audio(&state, &url, raw.path()).await?;
    let flac_level = state.config.read().await.flac_compression;
    let work = encode(Action::Replace, raw.path(), &src, Cut::default(), normalize, flac_level).await?;
    blocking(move || {
        // BPM and key belong to the old recording
        (existing.track.bpm, existing.track.initial_key) = (None, None);
        let info = read_source_info(&src);
        let note = split_comment(&read_comment(&src)).1;
        if let Some(link) = info.link {
            existing.track.permalink_url = link;
            existing.track.id = info.sc_id.unwrap_or(0);
            existing.track.source_url = Some(url);
        }
        let write_tags = || {
            if ext == "mp3" {
                carry_over_id3v2(&src, work.path())?;
            }
            update_metadata(work.path(), &existing.track, existing.artwork.as_deref())?;
            save_note(work.path(), &note)?;
            let no_values = TagEdit { bpm: Some(0.0), initial_key: Some(String::new()), ..Default::default() };
            edit_tags(work.path(), &no_values)
        };
        write_tags().map_err(|e| e.to_string())?;
        replace_original(work, &src, Action::Replace)
    })
    .await?;
    state.forget_library_entries(&[path]).await;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::downloader::metadata::tests::make_sine;

    #[test]
    fn a_renamed_file_never_takes_the_name_of_another() {
        let (dir, data) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let file = |name: &str| dir.path().join(name);
        for name in ["Song.mp3", "Other.mp3", "Other (2).mp3"] {
            std::fs::write(file(name), name).unwrap();
        }
        // Only another letter case, also outside ASCII
        let path = rename(file("Song.mp3"), "SONG Ż", "mp3", data.path()).unwrap();
        let path = rename(path, "song ż", "mp3", data.path()).unwrap();
        assert_eq!(path, file("song ż.mp3"));
        let names = || std::fs::read_dir(dir.path()).unwrap().flatten().map(|e| e.file_name().into_string().unwrap()).collect::<Vec<_>>();
        assert!(names().contains(&"song ż.mp3".to_string()), "{:?}", names());

        assert_eq!(rename(path, "Other", "mp3", data.path()).unwrap(), file("Other (3).mp3"));
        // Its wanted name is taken, so the numbered one it has is already right
        assert_eq!(rename(file("Other (2).mp3"), "Other", "mp3", data.path()).unwrap(), file("Other (2).mp3"));
        assert_eq!(std::fs::read(file("Other.mp3")).unwrap(), b"Other.mp3");
    }

    #[test]
    fn lyrics_and_playlists_follow_a_renamed_file() {
        use crate::{lyrics_store::LyricsStore, playlists::PlaylistStore};
        let (dir, data) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let file = |name: &str| dir.path().join(name);
        let text = |path: &Path| path.to_string_lossy().into_owned();
        for name in ["a.mp3", "a.lrc", "b.mp3"] {
            std::fs::write(file(name), name).unwrap();
        }
        let (lyrics, playlists) = (LyricsStore::in_data_dir(data.path()), PlaylistStore::in_data_dir(data.path()));
        lyrics.save(&file("b.mp3"), "B").unwrap();
        let id = playlists.create("Mix").unwrap().id;
        playlists.add(&id, vec![text(&file("a.mp3")), text(&file("b.mp3"))]).unwrap();

        let a = rename(file("a.mp3"), "A", "mp3", data.path()).unwrap();
        let a = rename(a, "new", "mp3", data.path()).unwrap();
        let b = rename(file("b.mp3"), "new", "mp3", data.path()).unwrap();
        assert_eq!((&a, &b), (&file("new.mp3"), &file("new (2).mp3")));
        assert_eq!((lyrics.read(&a).as_deref(), lyrics.read(&b).as_deref()), (Some("a.lrc"), Some("B")));
        assert_eq!(playlists.list().unwrap()[0].tracks, [text(&a), text(&b)]);
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 2, "only music is left");
    }

    /// A library with two collections and its text path.
    fn library() -> (tempfile::TempDir, String) {
        let dir = tempfile::tempdir().unwrap();
        for name in ["Garage/UK", "Hardbass"] {
            std::fs::create_dir_all(dir.path().join(name)).unwrap();
        }
        for name in ["root.mp3", "Garage/a.mp3", "Garage/UK/b.mp3", "Hardbass/c.mp3"] {
            std::fs::write(dir.path().join(name), name).unwrap();
        }
        let text = dir.path().to_string_lossy().into_owned();
        (dir, text)
    }

    #[test]
    fn everything_follows_a_renamed_collection() {
        use crate::lyrics_store::LyricsStore;
        let ((dir, root), data) = (library(), tempfile::tempdir().unwrap());
        let text = |name: &str| dir.path().join(Path::new(name).components().collect::<PathBuf>()).to_string_lossy().into_owned();
        let (lyrics, playlists) = (LyricsStore::in_data_dir(data.path()), PlaylistStore::in_data_dir(data.path()));
        let id = playlists.create("Mix").unwrap().id;
        playlists.add(&id, vec![text("Garage/UK/b.mp3"), text("Hardbass/c.mp3"), text("Garage/a.mp3")]).unwrap();
        lyrics.save(&dir.path().join("Garage/a.mp3"), "words").unwrap();

        let rename = |from: &str, to: &str| rename_folder(&text(from), to, &root, data.path());
        assert!(rename("Garage", "hardbass").unwrap_err().contains("already exists"));
        let (target, moved) = rename_folder(&format!("{}/", text("Garage")), " Żar ", &root, data.path()).unwrap();
        assert_eq!((target.to_string_lossy().into_owned(), moved.len()), (text("Żar"), 2));
        rename("Żar", "żar").unwrap(); // only another letter case
        let names: Vec<_> = std::fs::read_dir(dir.path()).unwrap().flatten().map(|e| e.file_name().into_string().unwrap()).collect();
        assert!(names.contains(&"żar".to_string()) && !names.contains(&"Garage".to_string()), "{names:?}");
        assert_eq!(playlists.list().unwrap()[0].tracks, [text("żar/UK/b.mp3"), text("Hardbass/c.mp3"), text("żar/a.mp3")]);
        assert_eq!(lyrics.read(&dir.path().join("żar/a.mp3")).as_deref(), Some("words"));
        assert_eq!(std::fs::read(dir.path().join("żar/UK/b.mp3")).unwrap(), b"Garage/UK/b.mp3");

        for bad in ["", "  ", "..", ".", ".hidden", "a/b", r"a\b", r"..\x", "C:", "a?", "a.", "CON", "a\nb"] {
            assert!(rename("Hardbass", bad).is_err(), "{bad}");
        }
        assert!(dir.path().join("Hardbass/c.mp3").exists());
    }

    #[test]
    fn a_watched_playlist_follows_its_renamed_folder() {
        let watched = |title: &str, folder: Option<&str>| WatchedPlaylist {
            url: title.into(), title: title.into(), format: AudioFormat::Mp3, quality: AudioQuality::Best, last_synced_ms: 0,
            folder_name: folder.map(str::to_string),
        };
        let root = tempfile::tempdir().unwrap();
        let mut list = [watched("Garage: 1", None), watched("🔥 Mix", Some("garage_ 1")), watched("Garage: 1", Some("Other"))];
        let output_dir = root.path().to_string_lossy();
        assert!(!follow_folder(&mut list, &output_dir, &root.path().join("Sub/Garage_ 1"), "New"));
        assert!(follow_folder(&mut list, &output_dir, &root.path().join("Garage_ 1"), "New"));
        let folders: Vec<_> = list.iter().map(|w| w.folder()).collect();
        assert_eq!(folders, ["New", "New", "Other"]);
    }

    #[test]
    fn only_collections_inside_of_the_library_are_changed() {
        let ((dir, root), (other, _), data) = (library(), library(), tempfile::tempdir().unwrap());
        let text = |path: PathBuf| path.to_string_lossy().into_owned();
        let outside = text(other.path().join("Garage"));
        let mut refused = vec![
            root.clone(), format!("{root}/"), format!("{root}/."), outside, text(dir.path().join("Garage").join("..")),
            text(dir.path().join("..").join(other.path().file_name().unwrap()).join("Garage")), text(dir.path().parent().unwrap().into()),
            text(dir.path().join("root.mp3")), text(dir.path().join("gone")), String::new(), "Garage".into(), ".".into(),
            r"\\server\share\Garage".into(), r"\\?\UNC\server\share\Garage".into(), r"\Garage".into(), "C:\\".into(),
        ];
        // A link that leads out of the library, which needs no special rights
        #[cfg(windows)]
        {
            let link = dir.path().join("link");
            let made = std::process::Command::new("cmd").args(["/c", "mklink", "/J"]).arg(&link).arg(other.path()).output().unwrap();
            assert!(made.status.success());
            refused.extend([text(link.clone()), text(link.join("Garage"))]);
        }
        for path in &refused {
            assert!(rename_folder(path, "New", &root, data.path()).is_err(), "{path}");
            let deleted = delete_folder(path, &root, |_| panic!("must not get this far"));
            assert!(deleted.is_err(), "{path}");
        }
        assert!(other.path().join("Garage/a.mp3").exists() && dir.path().join("Garage/a.mp3").exists());
    }

    #[test]
    fn a_deleted_collection_goes_to_the_bin_as_a_whole() {
        let (dir, root) = library();
        let garage = dir.path().join("Garage");
        let songs = delete_folder(&garage.to_string_lossy(), &root, |real| {
            assert_eq!(real, garage.canonicalize().unwrap());
            Ok(())
        });
        let mut songs = songs.unwrap();
        songs.sort();
        assert_eq!(songs, [garage.join("UK").join("b.mp3"), garage.join("a.mp3")]);
        // No bin on this drive: nothing is deleted
        assert_eq!(delete_folder(&garage.to_string_lossy(), &root, |_| Err(recycle::NO_RECYCLE_BIN.into())).unwrap_err(), "NO_RECYCLE_BIN");
        assert!(garage.join("a.mp3").exists());
    }

    /// Puts one tiny folder into the real Recycle Bin and takes it back, so it only runs on request.
    #[test]
    #[ignore]
    fn a_collection_really_goes_to_the_bin() {
        let (dir, root) = library();
        let garage = dir.path().join("Garage");
        let in_bin = std::cell::RefCell::new(None);
        delete_folder(&garage.to_string_lossy(), &root, |real| {
            *in_bin.borrow_mut() = recycle::recycle(real)?;
            Ok(())
        })
        .unwrap();
        assert!(!garage.exists() && dir.path().join("Hardbass/c.mp3").exists());
        recycle::restore(&in_bin.take().expect("path in the bin"), &garage).unwrap();
        assert!(garage.join("UK/b.mp3").exists());
    }

    #[test]
    fn a_note_is_saved_next_to_the_source_link() {
        let dir = tempfile::tempdir().unwrap();
        for (name, codec) in [("a.mp3", "libmp3lame"), ("a.m4a", "aac"), ("a.flac", "flac")] {
            let path = dir.path().join(name);
            if !make_sine(&path, &["-c:a", codec]) {
                return; // no FFmpeg here
            }
            let source = "https://soundcloud.com/a/b | sc_id:7";
            edit_tags(&path, &TagEdit { comment: Some(source.into()), ..Default::default() }).unwrap();
            save_note(&path, "peak time").unwrap();
            assert_eq!(read_comment(&path), format!("{source} | peak time"), "{name}");
            let info = read_source_info(&path);
            assert_eq!((info.link.as_deref(), info.sc_id), (Some("https://soundcloud.com/a/b"), Some(7)), "{name}");
            save_note(&path, "").unwrap();
            assert_eq!(read_comment(&path), source, "{name}");
        }
    }

    #[test]
    fn a_trim_that_changes_nothing_is_refused() {
        let check = |start, end, fade_in, fade_out, ext| check_trim_changes(start, end, 200.0, fade_in, fade_out, ext);
        for (start, end) in [(0.0, 200.0), (0.001, 199.9995), (0.0, 250.0), (0.0, 199.95)] {
            assert_eq!(check(start, end, 0.0, 0.0, "mp3").unwrap_err(), "No trim or fade changes to save", "{start}-{end}");
        }
        for (start, end, fade_in, fade_out) in [(0.01, 200.0, 0.0, 0.0), (0.0, 199.9, 0.0, 0.0), (0.0, 200.0, 0.5, 0.0), (0.0, 200.0, 0.0, 0.5)] {
            assert!(check(start, end, fade_in, fade_out, "mp3").is_ok(), "{start}-{end} {fade_in} {fade_out}");
        }
        // The length of these is exact
        assert!(check(0.0, 199.95, 0.0, 0.0, "wav").is_ok() && check(0.0, 200.0, 0.0, 0.0, "wav").is_err());
        assert!(check_trim_changes(0.0, 10.0, 0.0, 0.0, 0.0, "mp3").is_ok(), "the length is not known");
    }

    #[test]
    fn tags_of_a_wav_are_saved_like_those_of_other_files() {
        let dir = tempfile::tempdir().unwrap();
        let cover = dir.path().join("cover.jpg");
        std::fs::write(&cover, crate::downloader::metadata::tests::small_jpeg(3)).unwrap();
        for (name, codec) in [("a.wav", "pcm_s24le"), ("a.mp3", "libmp3lame")] {
            let path = dir.path().join(name);
            if !make_sine(&path, &["-c:a", codec]) {
                return; // no FFmpeg here
            }
            edit_tags(&path, &TagEdit { bpm: Some(128.0), ..Default::default() }).unwrap();
            let form = FormTags {
                title: " Żółw ".into(), artist: "Artist".into(), album: Some("LP".into()), year: Some(2020), genre: Some("House".into()),
                comment: Some("peak time".into()), custom_cover_path: Some(cover.to_string_lossy().into_owned()),
            };
            write_form(&path, form).unwrap();
            let saved = read_existing_tags(&path);
            assert_eq!((saved.track.title.as_str(), saved.track.artist.as_str()), ("Żółw", "Artist"), "{name}");
            assert_eq!((saved.track.album.as_deref(), saved.track.genre.as_deref()), (Some("LP"), Some("House")), "{name}");
            assert_eq!((saved.track.year, saved.track.bpm), (Some(2020), Some(128.0)), "{name}");
            assert_eq!(saved.artwork, std::fs::read(&cover).ok(), "{name}");
            assert_eq!(read_comment(&path), "peak time", "{name}");
            assert!((0.9..1.2).contains(&saved.duration_sec), "{name}");
        }
        let other = dir.path().join("a.txt");
        std::fs::write(&other, b"x").unwrap();
        assert!(write_form(&other, FormTags::default()).unwrap_err().contains(".txt"));
    }

    #[tokio::test]
    async fn edited_audio_keeps_its_format() {
        use lofty::prelude::*;
        let dir = tempfile::tempdir().unwrap();
        let info = |path: &Path| {
            let file = lofty::probe::Probe::open(path).unwrap().guess_file_type().unwrap().read().unwrap();
            let p = file.properties();
            (file.file_type(), p.sample_rate().unwrap(), p.bit_depth(), p.duration().as_millis() as i64)
        };
        let codecs: [(&str, &[&str]); 6] = [
            ("wav", &["-ar", "44100", "-c:a", "pcm_s16le"]),
            ("ogg", &["-c:a", "libopus"]),
            ("opus", &["-c:a", "libopus"]),
            ("mp3", &["-ar", "44100", "-c:a", "libmp3lame"]),
            ("m4a", &["-ar", "44100", "-c:a", "aac"]),
            ("flac", &["-ar", "44100", "-c:a", "flac"]),
        ];
        let song = |ext: &str| dir.path().join(format!("song.{ext}"));
        for (ext, codec) in codecs {
            if !make_sine(&song(ext), codec) {
                return; // no FFmpeg here
            }
            let (kind, rate, depth, _) = info(&song(ext));
            let cut = Cut { start: Some(0.2), end: Some(0.7), total: 1.0, fade_in: Some(0.1), ..Default::default() };
            let trimmed = encode(Action::Trim, &song(ext), &song(ext), cut, false, 5).await.unwrap();
            let new = info(trimmed.path());
            assert_eq!((new.0, new.1, new.2), (kind, rate, depth), "{ext}");
            assert!((400..=620).contains(&new.3), "{ext}: {} ms", new.3);

            let whole = Cut { total: 1.0, ..Default::default() };
            let louder = encode(Action::Normalize, &song(ext), &song(ext), whole, true, 5).await.unwrap();
            assert_eq!((info(louder.path()).0, info(louder.path()).1), (kind, 48000), "{ext}");
            let replaced = encode(Action::Replace, &song("wav"), &song(ext), Cut::default(), false, 5).await.unwrap();
            assert_eq!(info(replaced.path()).0, kind, "{ext}");
        }
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), codecs.len(), "no work files are left");
        std::fs::write(song("wav"), b"no audio").unwrap();
        assert!(encode(Action::Trim, &song("wav"), &song("wav"), Cut::default(), false, 5).await.is_err());
    }
}
