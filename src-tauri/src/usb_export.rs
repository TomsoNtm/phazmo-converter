//! Copy to USB: numbered files and a playlist with relative paths in a new folder. The originals and
//! all other files on the drive stay as they are.

use crate::downloader::ffmpeg::{background_ffmpeg, detect_ffmpeg};
use crate::downloader::metadata::{read_existing_tags, update_metadata};
use crate::downloader::sizes::free_space;
use crate::downloader::workfiles::work_path;
use crate::library_export::m3u8;
use crate::models::LibraryTrack;
use crate::soundcloud::api::sanitize_filename;
use crate::temp_files::TempFile;
use crate::universal::cancelled;
use serde::{Deserialize, Serialize};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};

/// What to do with OPUS files, which the format tables of Pioneer players do not list.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum OpusTo {
    #[default]
    Keep,
    Mp3,
    Aiff,
    Wav,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UsbCopyRequest {
    /// Folder chosen by the user. A new folder is made inside it.
    pub dest_dir: String,
    /// Name of the new folder and the playlist
    pub name: String,
    /// In playlist order
    pub tracks: Vec<LibraryTrack>,
    #[serde(default)]
    pub opus_to: OpusTo,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UsbCopyEstimate {
    pub needed_bytes: u64,
    /// Missing when the drive does not tell
    pub free_bytes: Option<u64>,
    /// Always false when the folder does not exist
    pub fits: bool,
    /// False when the folder is gone, for example because the drive was pulled out
    pub dest_exists: bool,
    pub files: usize,
    pub opus_files: usize,
    pub missing_files: usize,
    /// For example `FAT32`, `exFAT` or `NTFS`; missing when Windows does not tell
    pub file_system: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UsbCopyProgress {
    /// "converting" | "copying"
    pub stage: &'static str,
    /// Finished files, copied or failed
    pub done: usize,
    pub total: usize,
    pub failed: usize,
    pub title: String,
    pub copied_bytes: u64,
    pub needed_bytes: u64,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UsbCopyReport {
    pub folder: String,
    pub playlist: Option<String>,
    pub copied: usize,
    pub failed: usize,
    pub cancelled: bool,
    pub first_error: Option<String>,
    pub errors: Vec<UsbCopyError>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UsbCopyError {
    pub path: String,
    pub error: String,
}

fn is_opus(track: &LibraryTrack) -> bool {
    Path::new(&track.path).extension().is_some_and(|e| e.eq_ignore_ascii_case("opus") || e.eq_ignore_ascii_case("ogg"))
}

/// Disk blocks and folder entries take more than the plain file size.
const PER_FILE: u64 = 64 * 1024;

fn size_on_drive(track: &LibraryTrack, opus_to: OpusTo) -> Option<u64> {
    let size = std::fs::metadata(&track.path).ok().filter(|m| m.is_file())?.len();
    let seconds = track.duration_sec + 1;
    // Covers are copied too, so add the whole source file for them
    Some(PER_FILE + match opus_to {
        OpusTo::Mp3 if is_opus(track) => seconds * 40_000 + size / 4,
        OpusTo::Aiff | OpusTo::Wav if is_opus(track) => seconds * 192_000 + size / 4,
        _ => size,
    })
}

fn estimate(req: &UsbCopyRequest) -> UsbCopyEstimate {
    let sizes: Vec<_> = req.tracks.iter().map(|t| size_on_drive(t, req.opus_to)).collect();
    let needed_bytes = sizes.iter().flatten().sum::<u64>() + 1024 * 1024;
    let dest = Path::new(req.dest_dir.trim());
    let dest_exists = dest.is_dir();
    // Without the folder this would be the space of some other folder above it
    let free_bytes = dest_exists.then(|| free_space(dest)).flatten();
    UsbCopyEstimate {
        needed_bytes,
        free_bytes,
        fits: dest_exists && free_bytes.is_none_or(|free| free >= needed_bytes),
        dest_exists,
        files: sizes.iter().flatten().count(),
        opus_files: req.tracks.iter().filter(|t| is_opus(t)).count(),
        missing_files: sizes.iter().filter(|s| s.is_none()).count(),
        file_system: if dest_exists { file_system(dest) } else { None },
    }
}

/// Older players read only FAT32 drives, so the window warns about others.
#[cfg(target_os = "windows")]
fn file_system(path: &Path) -> Option<String> {
    use windows::core::{HSTRING, PCWSTR};
    use windows::Win32::Storage::FileSystem::{GetVolumeInformationW, GetVolumePathNameW};
    let (mut root, mut name) = ([0u16; 512], [0u16; 64]);
    unsafe {
        GetVolumePathNameW(&HSTRING::from(path.as_os_str()), &mut root).ok()?;
        GetVolumeInformationW(PCWSTR(root.as_ptr()), None, None, None, None, Some(&mut name)).ok()?;
    }
    let end = name.iter().position(|c| *c == 0)?;
    Some(String::from_utf16_lossy(&name[..end])).filter(|n| !n.is_empty())
}

#[cfg(not(target_os = "windows"))]
fn file_system(_: &Path) -> Option<String> {
    None
}

/// Make a new folder; one that exists is never reused, so nothing in it can be replaced.
fn new_folder(parent: &Path, name: &str) -> Result<PathBuf, String> {
    let name: String = sanitize_filename(if name.trim().is_empty() { "Phazmo" } else { name }).chars().take(80).collect();
    let name = name.trim_end_matches([' ', '.']);
    for n in 1..1000 {
        let folder = parent.join(if n == 1 { name.to_string() } else { format!("{name} ({n})") });
        match std::fs::create_dir(&folder) {
            Ok(()) => return Ok(folder),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {}
            Err(e) => return Err(format!("Could not make a folder on the drive: {e}")),
        }
    }
    Err("Could not make a folder on the drive.".into())
}

const CANCELLED: &str = "Cancelled";

/// Copy through a work name, check the size, then give the final name.
fn copy_checked(from: &Path, to: &Path, cancel: &AtomicBool, mut copied: impl FnMut(u64)) -> Result<(), String> {
    let dir = to.parent().unwrap_or(Path::new("."));
    let work = TempFile::new(work_path(dir, "part"));
    let text = |e: std::io::Error| e.to_string();
    let mut source = std::fs::File::open(from).map_err(text)?;
    let expected = source.metadata().map_err(text)?.len();
    let mut target = std::fs::OpenOptions::new().write(true).create_new(true).open(work.path()).map_err(text)?;
    let mut buffer = vec![0u8; 1024 * 1024];
    loop {
        if cancel.load(Ordering::Relaxed) {
            return Err(CANCELLED.into());
        }
        let n = source.read(&mut buffer).map_err(text)?;
        if n == 0 {
            break;
        }
        target.write_all(&buffer[..n]).map_err(text)?;
        copied(n as u64);
    }
    // Wait for the drive itself, not only for the cache of Windows
    target.sync_all().map_err(text)?;
    drop(target);
    let size = std::fs::metadata(work.path()).map_err(text)?.len();
    if size != expected {
        return Err(format!("The copy has {size} bytes instead of {expected}."));
    }
    if to.exists() {
        return Err("A file with this name already exists.".into());
    }
    std::fs::rename(work.path(), to).map_err(text)
}

/// Make a player-friendly copy of an OPUS file with its tags and cover in the temp folder.
async fn convert(ffmpeg: &str, from: &Path, to: &Path, cancel: &AtomicBool) -> Result<(), String> {
    let mut cmd = background_ffmpeg(ffmpeg);
    cmd.args(["-y", "-loglevel", "error", "-i"])
        .arg(from)
        .args(["-vn", "-sn", "-dn", "-map", "0:a:0", "-map_metadata", "-1", "-ar", "48000"]);
    match to.extension().and_then(|e| e.to_str()) {
        Some("mp3") => cmd.args(["-c:a", "libmp3lame", "-b:a", "320k"]),
        Some("aiff") => cmd.args(["-c:a", "pcm_s16be"]),
        _ => cmd.args(["-c:a", "pcm_s16le"]),
    };
    let out = tokio::select! {
        out = crate::child_job::output(cmd.arg(to)) => out.map_err(|e| e.to_string())?,
        _ = cancelled(cancel) => {
            return Err(CANCELLED.into());
        }
    };
    if !out.status.success() {
        return Err(format!("FFmpeg: {}", String::from_utf8_lossy(&out.stderr).trim()));
    }
    let (from, to) = (from.to_path_buf(), to.to_path_buf());
    tokio::task::spawn_blocking(move || {
        let tags = read_existing_tags(&from);
        update_metadata(&to, &tags.track, tags.artwork.as_deref()).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// A drive that is slow or was pulled out can keep Windows busy for seconds, so nothing asks it on an async thread.
async fn blocking<T: Send + 'static>(work: impl FnOnce() -> T + Send + 'static) -> Result<T, String> {
    tokio::task::spawn_blocking(work).await.map_err(|e| e.to_string())
}

async fn run(
    req: UsbCopyRequest,
    ffmpeg: Option<String>,
    cancel: &'static AtomicBool,
    progress: impl Fn(UsbCopyProgress) + Send + Sync + Clone + 'static,
) -> Result<UsbCopyReport, String> {
    if req.tracks.is_empty() {
        return Err("No tracks to copy.".into());
    }
    let dest = PathBuf::from(req.dest_dir.trim());
    let (req, plan) = blocking(move || {
        let plan = estimate(&req);
        (req, plan)
    })
    .await?;
    if !plan.dest_exists {
        return Err("The chosen folder does not exist.".into());
    }
    if !plan.fits {
        let mb = |b: u64| b.div_ceil(1024 * 1024);
        let free = plan.free_bytes.unwrap_or(0);
        return Err(format!("Not enough space on the drive: {} MB needed, {} MB free.", mb(plan.needed_bytes), free / (1024 * 1024)));
    }
    let converts = req.opus_to != OpusTo::Keep && plan.opus_files > 0;
    if converts && ffmpeg.is_none() {
        return Err("FFmpeg is required to convert OPUS files.".into());
    }
    let folder = blocking({
        let name = req.name.clone();
        move || new_folder(&dest, &name)
    })
    .await??;

    let total = req.tracks.len();
    let width = total.to_string().len().max(3);
    let mut report = UsbCopyReport { folder: folder.to_string_lossy().into_owned(), ..Default::default() };
    let mut listed: Vec<(LibraryTrack, String)> = Vec::new();
    let mut copied_bytes = 0u64;
    for (index, track) in req.tracks.iter().enumerate() {
        if cancel.load(Ordering::Relaxed) {
            report.cancelled = true;
            break;
        }
        let state = UsbCopyProgress {
            stage: "copying",
            done: index,
            total,
            failed: report.failed,
            title: track.title.clone(),
            copied_bytes,
            needed_bytes: plan.needed_bytes,
        };
        let source = PathBuf::from(&track.path);
        let convert_to = match req.opus_to {
            _ if !is_opus(track) => None,
            OpusTo::Keep => None,
            OpusTo::Mp3 => Some("mp3"),
            OpusTo::Aiff => Some("aiff"),
            OpusTo::Wav => Some("wav"),
        };
        let part = |p: Option<&std::ffi::OsStr>| p.map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
        let stem: String = part(source.file_stem()).chars().take(180).collect();
        let ext = convert_to.map_or_else(|| part(source.extension()), str::to_string);
        let name = format!("{:0width$} {}.{}", index + 1, stem.trim_end(), ext);
        let target = folder.join(&name);

        let temp = convert_to.map(|ext| TempFile::in_temp_dir("usb", ext)).transpose().map_err(|e| e.to_string())?;
        let mut result = Ok(copied_bytes);
        if let (Some(temp), Some(ffmpeg)) = (&temp, &ffmpeg) {
            progress(UsbCopyProgress { stage: "converting", ..state.clone() });
            result = convert(ffmpeg, &source, temp.path(), cancel).await.map(|()| copied_bytes);
        }
        if result.is_ok() {
            progress(state.clone());
            let (from, to, progress) = (temp.as_ref().map_or(source, |t| t.path().to_path_buf()), target, progress.clone());
            result = tokio::task::spawn_blocking(move || {
                let mut last = Instant::now();
                let mut now = state;
                copy_checked(&from, &to, cancel, |n| {
                    now.copied_bytes += n;
                    if last.elapsed() > Duration::from_millis(200) {
                        last = Instant::now();
                        progress(now.clone());
                    }
                })
                .map(|()| now.copied_bytes)
            })
            .await
            .map_err(|e| e.to_string())
            .and_then(|r| r);
        }
        drop(temp);
        match result {
            Ok(bytes) => {
                copied_bytes = bytes;
                report.copied += 1;
                listed.push((track.clone(), name));
            }
            Err(e) if e == CANCELLED => {
                report.cancelled = true;
                break;
            }
            Err(error) => {
                report.failed += 1;
                report.first_error.get_or_insert_with(|| error.clone());
                report.errors.push(UsbCopyError { path: track.path.clone(), error });
                let made = folder.clone();
                if !blocking(move || made.is_dir()).await? {
                    report.first_error = Some("The drive was removed.".into());
                    report.failed = total - report.copied;
                    return Ok(report);
                }
            }
        }
        progress(UsbCopyProgress {
            stage: "copying",
            done: index + 1,
            total,
            failed: report.failed,
            title: track.title.clone(),
            copied_bytes,
            needed_bytes: plan.needed_bytes,
        });
    }

    if listed.is_empty() {
        let _ = blocking(move || std::fs::remove_dir(&folder)).await; // only works while it is empty
        return Ok(report);
    }
    let stem = part_name(&folder);
    let playlist = folder.join(format!("{stem}.m3u8"));
    let text = m3u8(listed.iter().map(|(track, name)| (track, name.clone())));
    let file = playlist.clone();
    match blocking(move || std::fs::write(&file, text)).await? {
        Ok(()) => report.playlist = Some(playlist.to_string_lossy().into_owned()),
        Err(e) => {
            report.first_error.get_or_insert_with(|| format!("Could not save the playlist: {e}"));
        }
    }
    Ok(report)
}

fn part_name(folder: &Path) -> String {
    folder.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| "Phazmo".into())
}

static CANCEL: AtomicBool = AtomicBool::new(false);
static RUNNING: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

/// Space check for the dialog, before anything is written.
#[tauri::command]
pub async fn estimate_usb_copy(request: UsbCopyRequest) -> Result<UsbCopyEstimate, String> {
    tokio::task::spawn_blocking(move || estimate(&request)).await.map_err(|e| e.to_string())
}

/// Copy tracks to a new folder on a drive. Sends `usb-copy-progress`.
#[tauri::command]
pub async fn copy_to_usb(app: AppHandle, request: UsbCopyRequest) -> Result<UsbCopyReport, String> {
    let _only = RUNNING.try_lock().map_err(|_| "Another copy is still running.".to_string())?;
    CANCEL.store(false, Ordering::Relaxed);
    let ffmpeg = detect_ffmpeg().await.path;
    run(request, ffmpeg, &CANCEL, move |event| {
        let _ = app.emit("usb-copy-progress", event);
    })
    .await
}

#[tauri::command]
pub fn cancel_usb_copy() {
    CANCEL.store(true, Ordering::Relaxed);
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::downloader::metadata::{edit_tags, tests::make_sine, TagEdit};
    use crate::library_export::tests::track;

    fn flag(value: bool) -> &'static AtomicBool {
        Box::leak(Box::new(AtomicBool::new(value)))
    }

    fn request(dest: &Path, files: &[&Path], opus_to: OpusTo) -> UsbCopyRequest {
        let tracks = files.iter().map(|p| track(&p.to_string_lossy(), &part_name(p))).collect();
        UsbCopyRequest { dest_dir: dest.to_string_lossy().into(), name: "My: Set".into(), tracks, opus_to }
    }

    fn list(dir: &Path) -> Vec<String> {
        let mut names: Vec<_> = std::fs::read_dir(dir).unwrap().flatten().map(|e| part_name(&e.path())).collect();
        names.sort();
        names
    }

    #[tokio::test]
    async fn copies_are_numbered_and_nothing_is_replaced() {
        let (music, usb) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let (z, a) = (music.path().join("Zulu.mp3"), music.path().join("Alpha ż.flac"));
        std::fs::write(&z, vec![7u8; 3_000_000]).unwrap();
        std::fs::write(&a, b"abc").unwrap();
        let taken = usb.path().join("My_ Set");
        std::fs::create_dir(&taken).unwrap();
        std::fs::write(taken.join("001 Zulu.mp3"), b"other").unwrap();

        let events = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
        let seen = events.clone();
        let missing = music.path().join("gone.mp3");
        let req = request(usb.path(), &[&z, &missing, &a, &z], OpusTo::Keep);
        let report = run(req, None, flag(false), move |e| seen.lock().unwrap().push(e)).await.unwrap();
        assert_eq!((report.copied, report.failed, report.cancelled), (3, 1, false), "{report:?}");
        assert_eq!(report.errors[0].path, missing.to_string_lossy());
        assert_eq!(list(usb.path()), ["My_ Set", "My_ Set (2)"]);
        assert_eq!(std::fs::read(taken.join("001 Zulu.mp3")).unwrap(), b"other");
        let folder = usb.path().join("My_ Set (2)");
        assert_eq!(list(&folder), ["001 Zulu.mp3", "003 Alpha ż.flac", "004 Zulu.mp3", "My_ Set (2).m3u8"]);
        assert_eq!(std::fs::read(folder.join("001 Zulu.mp3")).unwrap(), std::fs::read(&z).unwrap());
        assert_eq!(std::fs::read(&a).unwrap(), b"abc");
        let playlist = std::fs::read_to_string(report.playlist.unwrap()).unwrap();
        let entries: Vec<_> = playlist.lines().filter(|l| !l.starts_with('#')).collect();
        assert_eq!(entries, ["001 Zulu.mp3", "003 Alpha ż.flac", "004 Zulu.mp3"]);
        let events = events.lock().unwrap();
        let last = events.last().unwrap();
        assert_eq!((last.done, last.total, last.failed, last.copied_bytes), (4, 4, 1, 6_000_003));
    }

    #[tokio::test]
    async fn cancel_and_wrong_folders_leave_nothing() {
        let (music, usb) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let song = music.path().join("a.mp3");
        std::fs::write(&song, b"abc").unwrap();
        let report = run(request(usb.path(), &[&song], OpusTo::Keep), None, flag(true), |_| {}).await.unwrap();
        assert!(report.cancelled && report.copied == 0 && report.playlist.is_none());
        assert!(list(usb.path()).is_empty());
        assert_eq!(copy_checked(&song, &usb.path().join("b.mp3"), flag(true), |_| {}).unwrap_err(), CANCELLED);
        std::fs::write(usb.path().join("c.mp3"), b"other").unwrap();
        assert!(copy_checked(&song, &usb.path().join("c.mp3"), flag(false), |_| {}).is_err());
        assert_eq!(list(usb.path()), ["c.mp3"]);
        assert_eq!(std::fs::read(usb.path().join("c.mp3")).unwrap(), b"other");
        let gone = usb.path().join("no such folder");
        assert!(run(request(&gone, &[&song], OpusTo::Keep), None, flag(false), |_| {}).await.is_err());
    }

    #[test]
    fn a_full_drive_is_noticed_before_the_copy() {
        let dir = tempfile::tempdir().unwrap();
        let song = dir.path().join("a.opus");
        std::fs::write(&song, b"abc").unwrap();
        let mut req = request(dir.path(), &[&song], OpusTo::Wav);
        assert!(estimate(&req).fits);
        assert!(estimate(&req).file_system.is_some() || cfg!(not(target_os = "windows")));
        req.tracks[0].duration_sec = 1 << 40;
        let plan = estimate(&req);
        assert!(!plan.fits && plan.opus_files == 1 && plan.missing_files == 0);
    }

    #[test]
    fn nothing_fits_in_a_folder_that_is_gone() {
        let dir = tempfile::tempdir().unwrap();
        let song = dir.path().join("a.mp3");
        std::fs::write(&song, b"abc").unwrap();
        let plan = estimate(&request(dir.path(), &[&song], OpusTo::Keep));
        assert!(plan.dest_exists && plan.fits);
        assert_eq!(serde_json::to_value(&plan).unwrap()["destExists"], true);
        // A file is not a folder either
        for gone in [dir.path().join("gone"), song.clone(), PathBuf::new()] {
            let plan = estimate(&request(&gone, &[&song], OpusTo::Keep));
            assert!(!plan.dest_exists && !plan.fits && plan.files == 1, "{plan:?}");
            assert_eq!((plan.free_bytes, plan.file_system), (None, None));
        }
    }

    #[tokio::test]
    async fn opus_becomes_a_tagged_file_for_players() {
        let (music, usb) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let song = music.path().join("Song.opus");
        if !make_sine(&song, &["-c:a", "libopus"]) {
            return;
        }
        let cover = crate::downloader::metadata::tests::small_jpeg(1);
        let edit = TagEdit {
            title: Some("Tytuł".into()),
            artist: Some("Artist".into()),
            year: Some(1999),
            bpm: Some(127.5),
            initial_key: Some("Am".into()),
            cover: Some(cover.clone()),
            ..Default::default()
        };
        edit_tags(&song, &edit).unwrap();
        let before = std::fs::read(&song).unwrap();
        let ff = detect_ffmpeg().await.path;
        for (to, ext) in [(OpusTo::Mp3, "mp3"), (OpusTo::Aiff, "aiff"), (OpusTo::Wav, "wav"), (OpusTo::Keep, "opus")] {
            let report = run(request(usb.path(), &[&song], to), ff.clone(), flag(false), |_| {}).await.unwrap();
            assert_eq!((report.copied, report.failed), (1, 0), "{report:?}");
            let copy = Path::new(&report.folder).join(format!("001 Song.{ext}"));
            let tags = read_existing_tags(&copy);
            assert_eq!((tags.track.title.as_str(), tags.track.artist.as_str()), ("Tytuł", "Artist"), "{ext}");
            assert_eq!((tags.track.year, tags.track.bpm), (Some(1999), Some(127.5)), "{ext}");
            assert_eq!(tags.track.initial_key.as_deref(), Some("Am"), "{ext}");
            assert_eq!(tags.artwork.as_deref(), Some(cover.as_slice()), "{ext}");
            assert!((0.9..1.2).contains(&tags.duration_sec), "{ext}: {}", tags.duration_sec);
        }
        assert_eq!(std::fs::read(&song).unwrap(), before);
    }
}
