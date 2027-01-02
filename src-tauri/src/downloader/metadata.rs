use crate::models::{AudioFormat, DuplicateStatus, TrackInfo};
use lofty::config::{ParseOptions, WriteOptions};
use crate::audio_undo::path_key;
use crate::downloader::musical_key::MusicalKey;
use crate::downloader::workfiles::work_path;
use crate::library::is_library_file;
use crate::local_media::check_local_path;
use crate::temp_files::TempFile;
use crate::AppState;
use lofty::aac::AacFile;
use lofty::file::{FileType, TaggedFile};
use lofty::id3::v2::{AttachedPictureFrame, Frame, FrameId, Id3v2Tag, TextInformationFrame, TimestampFrame};
use lofty::iff::aiff::AiffFile;
use lofty::iff::wav::WavFile;
use lofty::mp4::{Atom, AtomData, AtomIdent, DataType, Ilst, Mp4File};
use lofty::mpeg::MpegFile;
use lofty::picture::{MimeType, Picture, PictureType};
use lofty::prelude::*;
use lofty::probe::Probe;
use lofty::tag::items::Timestamp;
use lofty::tag::{ItemKey, ItemValue, Tag, TagItem, TagType};
use lofty::TextEncoding;
use crate::universal::read_body;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use std::borrow::Cow;
use std::collections::BTreeSet;
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::{Condvar, Mutex};
use std::time::Duration;
use tauri::State;
use thiserror::Error;

#[derive(Debug, Error)]
pub enum MetadataError {
    #[error("Could not read or write tags: {0}")]
    Lofty(#[from] lofty::error::LoftyError),
    #[error("File error while tagging: {0}")]
    Io(#[from] std::io::Error),
    #[error("This file type cannot hold tags.")]
    Unsupported,
}

/// Read from the header only, so that square covers are never decoded.
fn is_wide_artwork(bytes: &[u8]) -> bool {
    let size = image::ImageReader::new(std::io::Cursor::new(bytes)).with_guessed_format().ok().and_then(|r| r.into_dimensions().ok());
    size.is_some_and(|(w, h)| w > 0 && h > 0 && w as f32 / h as f32 > 1.12)
}

/// Center-crop wide 16:9 / 4:3 HTTP thumbnails (e.g. YouTube `maxresdefault` / `hqdefault` with
/// top/bottom black letterbox bars) into a clean 1:1 square cover for Spotify/library aesthetics.
/// Only for covers that `is_wide_artwork`; square ones (Spotify 640x640, SoundCloud 500x500) stay untouched.
fn crop_wide_artwork_to_square(bytes: Vec<u8>) -> Vec<u8> {
    let Ok(img) = image::load_from_memory(&bytes) else {
        return bytes;
    };
    let (w, h) = (img.width(), img.height());
    let rgb = img.into_rgb8();
    // Trim near-black letterbox bars from top & bottom (classic YouTube hqdefault 480x360 has 45px bars)
    let row_is_black = |y: u32| -> bool {
        let step = (w / 24).max(1);
        let mut x = 0;
        while x < w {
            let p = rgb.get_pixel(x, y);
            if p[0] > 18 || p[1] > 18 || p[2] > 18 {
                return false;
            }
            x += step;
        }
        true
    };
    let mut top = 0u32;
    let max_trim = h / 4;
    while top < max_trim && row_is_black(top) {
        top += 1;
    }
    let mut bottom = h;
    while bottom > h.saturating_sub(max_trim) && bottom > top + 32 && row_is_black(bottom - 1) {
        bottom -= 1;
    }
    let inner_h = bottom.saturating_sub(top).max(1);
    let side = w.min(inner_h);
    let x0 = (w.saturating_sub(side)) / 2;
    let y0 = top + (inner_h.saturating_sub(side)) / 2;
    let cropped = image::imageops::crop_imm(&rgb, x0, y0, side, side).to_image();

    let mut out = Vec::with_capacity(bytes.len());
    let mut enc = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, 92);
    if enc.encode_image(&cropped).is_ok() && !out.is_empty() {
        out
    } else {
        bytes
    }
}

/// Spotify mobile sync rejects larger ones.
pub(crate) const MAX_COVER_BYTES: usize = 8 * 1024 * 1024;

/// Fetch best available cover artwork bytes (supports local custom covers `local::<path>` and HTTP/HTTPS URLs).
pub async fn fetch_artwork_bytes(http: &Client, track: &TrackInfo) -> Option<Vec<u8>> {
    let urls = [
        track.artwork_url_hi_res.as_deref(),
        track.artwork_url.as_deref(),
    ];

    for url in urls.into_iter().flatten().map(str::trim) {
        if let Some(local_path) = url.strip_prefix("local::") {
            let size = tokio::fs::metadata(local_path).await.map_or(0, |m| m.len());
            if (1..=MAX_COVER_BYTES as u64).contains(&size) {
                if let Ok(bytes) = tokio::fs::read(local_path).await {
                    return Some(bytes);
                }
            }
            continue;
        }
        if let Some(cover) = fetch_cover(http, url).await {
            return Some(cover);
        }
    }
    None
}

/// A picture for the window, exactly as it is in the file.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CoverData {
    pub mime: String,
    pub data_base64: String,
}

const MAX_COVER_BASE64: usize = MAX_COVER_BYTES.div_ceil(3) * 4;

/// The front cover in full size. `None` when the song has none.
fn read_cover(path: &Path) -> Result<Option<Vec<u8>>, String> {
    check_local_path(path)?;
    if !path.is_file() || !is_library_file(path) {
        return Err("Audio file not found.".into());
    }
    let (file, _) = open_tagged(path, ParseOptions::new().read_properties(false)).map_err(|e| e.to_string())?;
    let pictures = file.primary_tag().or_else(|| file.first_tag()).map_or(&[][..], |tag| tag.pictures());
    let cover = pictures.iter().find(|p| p.pic_type() == PictureType::CoverFront).or_else(|| pictures.first());
    Ok(cover.map(|p| p.data().to_vec()).filter(|data| !data.is_empty()))
}

fn encode_image(bytes: &[u8], is_png: bool) -> Result<Vec<u8>, String> {
    let picture = image::load_from_memory(bytes).map_err(|_| "This picture cannot be read.")?;
    let mut out = std::io::Cursor::new(Vec::new());
    if is_png {
        picture.write_to(&mut out, image::ImageFormat::Png)
    } else {
        picture.to_rgb8().write_with_encoder(image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, 95))
    }
    .map_err(|e| format!("Could not convert the picture: {e}"))?;
    Ok(out.into_inner())
}

fn export_cover(track: &Path, dest: &Path) -> Result<(), String> {
    check_local_path(dest)?;
    let wanted = match crate::path_ext_lower(dest).as_str() {
        "jpg" | "jpeg" => image::ImageFormat::Jpeg,
        "png" => image::ImageFormat::Png,
        _ => return Err("A cover can be saved as a JPG or PNG file.".into()),
    };
    if !dest.parent().is_some_and(Path::is_dir) {
        return Err("The folder for the cover does not exist.".into());
    }
    let cover = read_cover(track)?.ok_or("This song has no cover.")?;
    // The original bytes when they are in the wanted format already
    let is_wanted = image::guess_format(&cover).is_ok_and(|format| format == wanted);
    let data = if is_wanted { cover } else { encode_image(&cover, wanted == image::ImageFormat::Png)? };
    crate::storage::json_file::write_atomic(dest, data).map_err(|e| format!("Could not save the cover: {e}"))
}

/// A pasted picture as bytes that every player can show.
fn decode_cover(mime: &str, data_base64: &str) -> Result<Vec<u8>, String> {
    use base64::prelude::*;
    const TOO_LARGE: &str = "Cover image must be under 8 MB.";
    const UNREADABLE: &str = "This picture cannot be read. Use a JPG, PNG or WEBP image.";
    if !mime.trim().to_ascii_lowercase().starts_with("image/") {
        return Err(UNREADABLE.into());
    }
    let data = data_base64.trim();
    if data.len() > MAX_COVER_BASE64 {
        return Err(TOO_LARGE.into());
    }
    let bytes = BASE64_STANDARD.decode(data).map_err(|_| UNREADABLE)?;
    // What the bytes are counts, not what `mime` says
    let cover = match image::guess_format(&bytes) {
        Ok(image::ImageFormat::Jpeg | image::ImageFormat::Png) => {
            image::load_from_memory(&bytes).map_err(|_| UNREADABLE)?;
            bytes
        }
        Ok(image::ImageFormat::WebP) => encode_image(&bytes, false)?, // few players know WEBP covers
        _ => return Err(UNREADABLE.into()),
    };
    if cover.len() > MAX_COVER_BYTES { Err(TOO_LARGE.into()) } else { Ok(cover) }
}

fn set_cover(path: &Path, mime: &str, data_base64: &str) -> Result<(), String> {
    check_local_path(path)?;
    if !path.is_file() {
        return Err("Audio file not found.".into());
    }
    let ext = crate::path_ext_lower(path);
    if format_for_ext(&ext).is_none() {
        return Err(format!("Covers are not supported for .{ext} files."));
    }
    let cover = decode_cover(mime, data_base64)?;
    edit_tags(path, &TagEdit { cover: Some(cover), ..Default::default() }).map_err(|e| e.to_string())
}

async fn blocking<T: Send + 'static>(work: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tokio::task::spawn_blocking(work).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn read_track_cover_base64(path: String) -> Result<Option<CoverData>, String> {
    blocking(move || {
        let cover = read_cover(Path::new(&path))?;
        Ok(cover.map(|data| CoverData { mime: detect_mime_type(&data).to_string(), data_base64: crate::encode_base64(&data) }))
    })
    .await
}

/// The ending of `dest_path` decides between JPG and PNG.
#[tauri::command]
pub async fn export_track_cover(track_path: String, dest_path: String) -> Result<(), String> {
    blocking(move || export_cover(Path::new(&track_path), Path::new(&dest_path))).await
}

/// Put a pasted picture into the file. All other tags stay.
#[tauri::command]
pub async fn set_track_cover_base64(state: State<'_, AppState>, path: String, mime: String, data_base64: String) -> Result<(), String> {
    let file = path.clone();
    blocking(move || set_cover(Path::new(&file), &mime, &data_base64)).await?;
    state.forget_library_entries(&[path]).await;
    Ok(())
}

/// A cover from the web, cut to a square.
pub async fn fetch_cover(http: &Client, url: &str) -> Option<Vec<u8>> {
    if !url.starts_with("http://") && !url.starts_with("https://") {
        return None;
    }
    let resp = http.get(url).send().await.ok().filter(|r| r.status().is_success())?;
    let bytes = read_body(resp, MAX_COVER_BYTES).await.ok().filter(|b| !b.is_empty())?;
    if !is_wide_artwork(&bytes) {
        return Some(bytes);
    }
    let raw = bytes.clone();
    Some(tokio::task::spawn_blocking(move || crop_wide_artwork_to_square(raw)).await.unwrap_or(bytes))
}

pub(crate) fn detect_mime_type(bytes: &[u8]) -> MimeType {
    if bytes.starts_with(&[0x89, 0x50, 0x4E, 0x47]) {
        MimeType::Png
    } else if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        MimeType::Unknown("image/webp".to_string())
    } else {
        MimeType::Jpeg
    }
}

/// Precedes the address of the recording that was used.
const SOURCE_MARK: &str = "audio:";

fn build_track_comment(track: &TrackInfo) -> Option<String> {
    if track.best_stream.as_ref().is_some_and(|s| s.url.starts_with("local::")) {
        // The address of a local file is its path, which would tell others the name of the Windows account
        return track.source_url.clone();
    }
    let url = track.permalink_url.trim();
    let mut parts = Vec::new();
    if !url.is_empty() {
        parts.push(url.to_string());
    }
    if track.id > 0 {
        parts.push(format!("sc_id:{}", track.id));
    }
    if let Some(source) = track.source_url.as_deref().filter(|s| *s != url && !parts.is_empty()) {
        parts.push(format!("{SOURCE_MARK}{source}"));
    }
    (!parts.is_empty()).then(|| parts.join(" | "))
}

/// Write Spotify-compatible metadata tags and embedded cover art to a freshly downloaded file.
pub fn write_metadata(
    path: &Path,
    format: &AudioFormat,
    track: &TrackInfo,
    embed_metadata: bool,
    embed_artwork: bool,
    artwork_bytes: Option<&[u8]>,
) -> Result<(), MetadataError> {
    // WAV 24-bit exports are kept pure PCM + optional RIFF cue markers for DAWs/Premiere
    if *format == AudioFormat::Wav {
        return Ok(());
    }
    let mut edit = if embed_metadata { TagEdit::from_track(track) } else { TagEdit::default() };
    // The key comes from the app in its display form
    if let Some(key) = edit.initial_key.as_deref().and_then(MusicalKey::parse) {
        edit.initial_key = Some(key.tag_text());
    }
    if embed_artwork {
        edit.cover = artwork_bytes.map(<[u8]>::to_vec);
    }
    if !embed_metadata && !embed_artwork {
        return Ok(());
    }
    apply_edit(path, &edit, *format != AudioFormat::Mp3)
}

/// Update tags of a file the user already owns. Frames Phazmo does not manage (album artist,
/// lyrics, Serato/Traktor cue data, extra pictures...) are preserved.
pub fn update_metadata(path: &Path, track: &TrackInfo, artwork_bytes: Option<&[u8]>) -> Result<(), MetadataError> {
    let mut edit = TagEdit::from_track(track);
    edit.cover = artwork_bytes.map(<[u8]>::to_vec);
    apply_edit(path, &edit, true)
}

/// Fields to change in a file. `None` leaves a field alone, an empty text or a zero removes it.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct TagEdit {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub artist: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub album: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub genre: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub comment: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub year: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub track_number: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub track_total: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bpm: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub initial_key: Option<String>,
    #[serde(skip)]
    pub cover: Option<Vec<u8>>,
}

impl TagEdit {
    pub(crate) fn from_track(track: &TrackInfo) -> Self {
        let text = |v: &Option<String>| Some(v.as_deref().unwrap_or_default().trim().to_string());
        Self {
            title: Some(track.title.clone()),
            artist: Some(track.artist.clone()),
            album: text(&track.album),
            genre: text(&track.genre),
            comment: build_track_comment(track),
            year: Some(track.year.unwrap_or(0)),
            track_number: track.track_number,
            track_total: track.track_total,
            bpm: track.bpm.filter(|b| *b > 0.0),
            initial_key: track.initial_key.as_deref().map(str::trim).filter(|k| !k.is_empty()).map(str::to_string),
            cover: None,
        }
    }
}

/// Change only the given fields of a file and nothing else.
pub fn edit_tags(path: &Path, edit: &TagEdit) -> Result<(), MetadataError> {
    lock_tags(path).edit(edit)
}

/// Files somebody changes at the moment, by `path_key`.
static LOCKED: Mutex<BTreeSet<String>> = Mutex::new(BTreeSet::new());
static UNLOCKED: Condvar = Condvar::new();

/// The only right to change a file, for as long as it lives. Hold it from reading old values to writing new ones,
/// and take it after `tag_journal::lock`, never before.
pub struct TagLock {
    path: PathBuf,
    key: String,
}

/// Waits until nobody else changes this file. A thread that already holds the lock would wait forever.
pub fn lock_tags(path: &Path) -> TagLock {
    let key = path_key(&path.to_string_lossy());
    let mut locked = LOCKED.lock().unwrap_or_else(|e| e.into_inner());
    while !locked.insert(key.clone()) {
        locked = UNLOCKED.wait(locked).unwrap_or_else(|e| e.into_inner());
    }
    TagLock { path: path.to_path_buf(), key }
}

impl Drop for TagLock {
    fn drop(&mut self) {
        LOCKED.lock().unwrap_or_else(|e| e.into_inner()).remove(&self.key);
        UNLOCKED.notify_all();
    }
}

impl TagLock {
    /// The tags are changed in a copy that then takes the place of the file, so a crash or a full disk never
    /// damages the song.
    pub fn edit(&self, edit: &TagEdit) -> Result<(), MetadataError> {
        let state = |path: &Path| std::fs::metadata(path).map(|m| (m.len(), m.modified().ok(), m.permissions().readonly()));
        let dir = self.path.parent().unwrap_or(Path::new(""));
        let ext = self.path.extension().map_or("tmp".into(), |e| e.to_string_lossy());
        for _ in 0..3 {
            let before = state(&self.path)?;
            if before.2 {
                return Err(std::io::Error::new(std::io::ErrorKind::PermissionDenied, "The file is read-only.").into());
            }
            let work = TempFile::new(work_path(dir, &ext));
            std::fs::copy(&self.path, work.path())?;
            apply_edit(work.path(), edit, true)?;
            std::fs::OpenOptions::new().write(true).open(work.path())?.sync_all()?;
            // Undo, a move or a delete in the meantime wins: an old copy must not come back
            if state(&self.path)? == before {
                return Ok(replace_patiently(work.path(), &self.path)?);
            }
        }
        Err(std::io::Error::other("The file is being changed by something else. Try again.").into())
    }
}

/// A player, FFmpeg or an antivirus may hold the old file for a moment.
fn replace_patiently(work: &Path, target: &Path) -> std::io::Result<()> {
    let mut attempt = 0;
    loop {
        match std::fs::rename(work, target) {
            Err(_) if attempt < 5 && work.exists() && target.exists() => {
                attempt += 1;
                std::thread::sleep(Duration::from_millis(200 * attempt));
            }
            res => return res,
        }
    }
}

/// `128`, `127.5` or `127.52`
pub fn bpm_text(bpm: f64) -> String {
    format!("{}", (bpm * 100.0).round() / 100.0)
}

/// Everything Phazmo manages in an existing file's tags, ready to be edited and written back.
pub struct ExistingTags {
    pub track: TrackInfo,
    pub artwork: Option<Vec<u8>>,
    pub duration_sec: f64,
}

/// Tag container used by files with this (lowercase) extension.
pub fn format_for_ext(ext: &str) -> Option<AudioFormat> {
    match ext {
        "mp3" => Some(AudioFormat::Mp3),
        "flac" => Some(AudioFormat::Flac),
        "opus" | "ogg" => Some(AudioFormat::Opus),
        "m4a" | "mp4" | "aac" => Some(AudioFormat::M4a),
        "wav" => Some(AudioFormat::Wav),
        _ => None,
    }
}

const MP4_TEMPO: AtomIdent<'static> = AtomIdent::Fourcc(*b"tmpo");

/// Open a file for reading. The second value is the MP4 tempo atom, a number that lofty's general
/// tag leaves out.
pub fn open_tagged(path: &Path, options: ParseOptions) -> Result<(TaggedFile, Option<f64>), MetadataError> {
    let probe = Probe::open(path)?.guess_file_type()?.options(options);
    if probe.file_type() != Some(FileType::Mp4) {
        return Ok((probe.read()?, None));
    }
    let mp4 = Mp4File::read_from(&mut probe.into_inner(), options)?;
    let tempo = mp4.ilst().and_then(|t| t.get(&MP4_TEMPO)).and_then(|atom| match atom.data().next()? {
        AtomData::SignedInteger(n) => Some(*n as f64),
        AtomData::UnsignedInteger(n) => Some(*n as f64),
        AtomData::Unknown { data, .. } if data.len() <= 4 => Some(data.iter().fold(0u32, |n, b| n << 8 | *b as u32) as f64),
        AtomData::UTF8(text) => text.trim().parse().ok(),
        _ => None,
    });
    Ok((mp4.into(), tempo))
}

/// BPM (sane range only) and the musical key as written in the file.
pub fn musical_tags(tag: &Tag, mp4_tempo: Option<f64>) -> (Option<f64>, Option<String>) {
    let number = |key: ItemKey| tag.get_string(&key).and_then(|s| s.trim().replace(',', ".").parse::<f64>().ok());
    let whole = number(ItemKey::IntegerBpm).or(mp4_tempo).filter(|b| *b > 0.0);
    let precise = number(ItemKey::Bpm).or_else(|| number(ItemKey::Unknown("BPM".into()))).filter(|b| *b > 0.0);
    let bpm = match (whole, precise) {
        // Another program changed only the standard field
        (Some(w), Some(p)) if (w - p).abs() > 1.0 => Some(w),
        (w, p) => p.or(w),
    };
    let key = tag
        .get_string(&ItemKey::InitialKey)
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    (bpm.filter(|b| (20.0..=400.0).contains(b)).map(|b| (b * 100.0).round() / 100.0), key)
}

/// Track number and total; Vorbis files may hold both in one field (`5/12`).
fn track_position(tag: &Tag) -> (Option<u32>, Option<u32>) {
    let text = tag.get_string(&ItemKey::TrackNumber).unwrap_or_default();
    let (number, total) = text.split_once('/').unwrap_or((text, ""));
    (number.trim().parse().ok(), tag.track_total().or_else(|| total.trim().parse().ok()))
}

/// Read a file's tags once. A missing title falls back to the file name.
pub fn read_existing_tags(path: &Path) -> ExistingTags {
    let stem = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("Untitled")
        .to_string();
    let mut out = ExistingTags {
        track: TrackInfo {
            id: 0,
            title: stem.clone(),
            raw_title: stem.clone(),
            artist: String::new(),
            uploader: String::new(),
            album: None,
            genre: None,
            year: None,
            duration_ms: 0,
            playback_count: None,
            permalink_url: String::new(),
            artwork_url: None,
            artwork_url_hi_res: None,
            waveform_url: None,
            track_number: None,
            track_total: None,
            best_stream: None,
            streams: vec![],
            duplicate_status: DuplicateStatus::None,
            suggested_filename: stem,
            bpm: None,
            initial_key: None,
            source_url: None,
        },
        artwork: None,
        duration_sec: 0.0,
    };
    let Ok((file, mp4_tempo)) = open_tagged(path, ParseOptions::new()) else {
        return out;
    };
    out.duration_sec = file.properties().duration().as_secs_f64();
    if let Some(tag) = file.primary_tag().or_else(|| file.first_tag()) {
        let t = &mut out.track;
        if let Some(title) = tag.title().filter(|s| !s.trim().is_empty()) {
            t.title = title.into_owned();
        }
        t.artist = tag.artist().map(|s| s.into_owned()).unwrap_or_default();
        t.uploader = t.artist.clone();
        t.album = tag.album().map(|s| s.into_owned());
        t.genre = tag.genre().map(|s| s.into_owned());
        t.year = tag.year();
        (t.track_number, t.track_total) = track_position(tag);
        (t.bpm, t.initial_key) = musical_tags(tag, mp4_tempo);
        out.artwork = tag
            .pictures()
            .first()
            .map(|pic| pic.data().to_vec())
            .filter(|data| !data.is_empty());
    }
    out
}

/// The fields that batch tools change, exactly as stored: an empty text or a zero means no value.
pub fn read_tag_values(path: &Path) -> Result<TagEdit, MetadataError> {
    let (file, _) = open_tagged(path, ParseOptions::new().read_properties(false).read_cover_art(false))?;
    let tag = file.primary_tag().or_else(|| file.first_tag());
    let text = |v: Option<Cow<'_, str>>| Some(v.map(Cow::into_owned).unwrap_or_default());
    Ok(TagEdit {
        title: text(tag.and_then(|t| t.title())),
        artist: text(tag.and_then(|t| t.artist())),
        album: text(tag.and_then(|t| t.album())),
        year: Some(tag.and_then(|t| t.year()).unwrap_or(0)),
        track_number: Some(tag.and_then(|t| track_position(t).0).unwrap_or(0)),
        ..Default::default()
    })
}

/// Page link saved by `build_track_comment`. The comment may come from another program,
/// so the caller decides whether the address is one it wants to open.
pub fn read_source_link(path: &Path) -> Option<String> {
    read_source_info(path).link
}

pub fn link_in_comment(comment: &str) -> Option<&str> {
    let link = comment.split(" | ").next()?.trim();
    let is_link = link.starts_with("https://") || link.starts_with("http://");
    (is_link && !link.contains(char::is_whitespace)).then_some(link)
}

/// Split a comment into what `build_track_comment` wrote and the user's own text after it.
pub fn split_comment(comment: &str) -> (Vec<&str>, String) {
    let parts: Vec<&str> = comment.split(" | ").collect();
    let is_ours = |(i, part): (usize, &&str)| {
        let part = part.trim();
        (i == 0 && link_in_comment(part).is_some()) || part.starts_with("sc_id:") || part.starts_with(SOURCE_MARK)
    };
    let ours = parts.iter().enumerate().take_while(|p| is_ours((p.0, p.1))).count();
    (parts[..ours].to_vec(), parts[ours..].join(" | "))
}

/// The comment with another text from the user. The link to the source always stays.
pub fn comment_with_note(comment: &str, note: &str) -> String {
    let (mut parts, _) = split_comment(comment);
    let note = note.trim();
    if !note.is_empty() {
        parts.push(note);
    }
    parts.join(" | ")
}

pub fn read_comment(path: &Path) -> String {
    let opened = open_tagged(path, ParseOptions::new().read_properties(false).read_cover_art(false));
    let comment = opened.ok().and_then(|(file, _)| {
        let tag = file.primary_tag().or_else(|| file.first_tag())?;
        tag.comment().map(Cow::into_owned)
    });
    comment.unwrap_or_default()
}

#[derive(Debug, Default)]
pub struct SourceInfo {
    pub link: Option<String>,
    /// Address of the recording that was used, when it differs from `link`.
    pub audio: Option<String>,
    pub sc_id: Option<u64>,
    pub artist: String,
    pub title: String,
}

pub fn read_source_info(path: &Path) -> SourceInfo {
    let Ok((file, _)) = open_tagged(path, ParseOptions::new().read_properties(false).read_cover_art(false)) else {
        return SourceInfo::default();
    };
    let Some(tag) = file.primary_tag().or_else(|| file.first_tag()) else {
        return SourceInfo::default();
    };
    let comment = tag.comment().unwrap_or_default().into_owned();
    let link = link_in_comment(&comment).map(str::to_string);
    let part = |mark: &str| comment.split(" | ").skip(1).find_map(|p| p.trim().strip_prefix(mark)).map(str::to_string);
    SourceInfo {
        audio: part(SOURCE_MARK).filter(|u| u.starts_with("https://")),
        sc_id: part("sc_id:").and_then(|id| id.parse().ok()),
        link,
        artist: tag.artist().unwrap_or_default().into_owned(),
        title: tag.title().unwrap_or_default().into_owned(),
    }
}

/// Small square-ish baseline JPEG of a file's embedded cover, without EXIF or ICC data.
pub fn read_cover_thumbnail(path: &Path, max_side: u32, quality: u8) -> Option<Vec<u8>> {
    let (file, _) = open_tagged(path, ParseOptions::new().read_properties(false)).ok()?;
    let tag = file.primary_tag().or_else(|| file.first_tag())?;
    let img = image::load_from_memory(tag.pictures().first()?.data()).ok()?;
    let mut out = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, quality)
        .encode_image(&fit_in_square(&img.into_rgb8(), max_side)?)
        .ok()?;
    Some(out)
}

/// The picture with its longer side as long as `side`.
fn fit_in_square(img: &image::RgbImage, side: u32) -> Option<image::RgbImage> {
    use fast_image_resize::{images::{Image, ImageRef}, FilterType, PixelType, ResizeAlg, ResizeOptions, Resizer};
    let (w, h) = img.dimensions();
    let scaled = |length: u32| ((length as f64 * side as f64 / w.max(h) as f64).round() as u32).max(1);
    let src = ImageRef::new(w, h, img.as_raw(), PixelType::U8x3).ok()?;
    let mut small = Image::new(scaled(w), scaled(h), PixelType::U8x3);
    let how = ResizeOptions::new().resize_alg(ResizeAlg::Convolution(FilterType::Bilinear));
    Resizer::new().resize(&src, &mut small, &how).ok()?;
    image::RgbImage::from_raw(small.width(), small.height(), small.into_vec())
}

/// FFmpeg drops ID3 frames it does not know when re-encoding. Copy the source tag first so cue
/// points and other DJ data survive; loudness tags are dropped because the audio level changed.
pub fn carry_over_id3v2(src: &Path, dst: &Path) -> Result<(), MetadataError> {
    if let Some(mut tag) = load_id3v2(src, FileType::Mpeg)? {
        tag.retain(|frame| match frame {
            Frame::UserText(t) => !t.description.to_ascii_lowercase().starts_with("replaygain"),
            other => !matches!(other.id_str(), "RVA2" | "RVAD" | "RGAD"),
        });
        save_id3v23(&mut tag, dst)?;
    }
    Ok(())
}

fn load_id3v2(path: &Path, kind: FileType) -> Result<Option<Id3v2Tag>, MetadataError> {
    let options = ParseOptions::new().read_properties(false);
    let file = &mut std::fs::File::open(path)?;
    let own = match kind {
        FileType::Mpeg => MpegFile::read_from(file, options)?.id3v2().cloned(),
        FileType::Aac => AacFile::read_from(file, options)?.id3v2().cloned(),
        FileType::Wav => WavFile::read_from(file, options)?.id3v2().cloned(),
        FileType::Aiff => AiffFile::read_from(file, options)?.id3v2().cloned(),
        _ => None,
    };
    if own.is_some() {
        return Ok(own);
    }
    // Only an older kind of tag (ID3v1, RIFF INFO...): start from it, because the new tag will hide it
    let (tagged, _) = open_tagged(path, options)?;
    Ok(tagged.first_tag().cloned().map(|mut tag| {
        // ID3v2 knows no separate year
        if let Some(year) = tag.year().filter(|_| tag.get_string(&ItemKey::RecordingDate).is_none()) {
            tag.insert_unchecked(TagItem::new(ItemKey::RecordingDate, ItemValue::Text(year.to_string())));
        }
        tag.re_map(TagType::Id3v2);
        tag.into()
    }))
}

/// Sorting names and other ID3v2.4 frames that lofty refuses to write to ID3v2.3, although iTunes
/// and others do. They travel under a spare name that is corrected in the saved file.
const V24_FRAMES: [(&str, &str); 5] =
    [("TSOP", "TZOP"), ("TSOA", "TZOA"), ("TSOT", "TZOT"), ("TSST", "TZST"), ("TMOO", "TZOO")];

fn save_id3v23(tag: &mut Id3v2Tag, path: &Path) -> Result<(), MetadataError> {
    make_dates_writable(tag);
    let mut renamed = false;
    for (real, spare) in V24_FRAMES {
        if let Some(text) = tag.get_text(&frame_id(real)).map(str::to_string) {
            tag.remove(&frame_id(real)).for_each(drop);
            tag.insert(Frame::Text(TextInformationFrame::new(frame_id(spare), TextEncoding::UTF16, text)));
            renamed = true;
        }
    }
    tag.save_to_path(path, WriteOptions::new().use_id3v23(true))?;
    if renamed {
        restore_frame_names(path)?;
    }
    Ok(())
}

fn restore_frame_names(path: &Path) -> std::io::Result<()> {
    let mut file = std::fs::OpenOptions::new().read(true).write(true).open(path)?;
    let mut head = [0u8; 10];
    file.read_exact(&mut head)?;
    if &head[..3] != b"ID3" {
        return Ok(());
    }
    let end = 10 + head[6..10].iter().fold(0u64, |n, b| (n << 7) | *b as u64);
    let mut pos = 10;
    while pos + 10 <= end {
        file.seek(SeekFrom::Start(pos))?;
        file.read_exact(&mut head)?;
        if head[0] == 0 {
            break;
        }
        if let Some((real, _)) = V24_FRAMES.iter().find(|(_, spare)| spare.as_bytes() == &head[..4]) {
            file.seek(SeekFrom::Start(pos))?;
            file.write_all(real.as_bytes())?;
        }
        pos += 10 + u32::from_be_bytes([head[4], head[5], head[6], head[7]]) as u64;
    }
    Ok(())
}

const fn frame_id(id: &'static str) -> FrameId<'static> {
    FrameId::Valid(Cow::Borrowed(id))
}

/// Lofty stores a new year as plain text, which it later drops when saving ID3v2.3 (TYER).
fn make_dates_writable(tag: &mut Id3v2Tag) {
    for id in ["TDRC", "TDOR"] {
        if let Some(Ok(date)) = tag.get_text(&frame_id(id)).map(|t| t.trim().parse::<Timestamp>()) {
            tag.remove(&frame_id(id)).for_each(drop);
            tag.insert(Frame::Timestamp(TimestampFrame::new(frame_id(id), TextEncoding::Latin1, date)));
        }
    }
}

/// Lofty 0.22 overwrites the first audio frame of FLAC files whose last metadata block is not
/// PADDING, so append a padding block to such files before it touches them.
fn ensure_flac_padding(path: &Path) -> std::io::Result<()> {
    let mut file = std::fs::File::open(path)?;
    let len = file.metadata()?.len();
    let Some((last, end)) = last_flac_block(&mut file)? else { return Ok(()) };
    let mut head = [0u8; 1];
    file.seek(SeekFrom::Start(last))?;
    file.read_exact(&mut head)?;
    if head[0] & 0x7F == 1 || end > len {
        return Ok(());
    }
    let mut padding = [0u8; 4 + 1024];
    padding[..4].copy_from_slice(&[0x81, 0, 4, 0]);
    let work = TempFile::new(work_path(path.parent().unwrap_or(Path::new("")), "flac"));
    let mut out = std::io::BufWriter::with_capacity(64 * 1024, std::fs::File::create(work.path())?);
    file.rewind()?;
    std::io::copy(&mut (&mut file).take(end), &mut out)?;
    out.write_all(&padding)?;
    std::io::copy(&mut file, &mut out)?;
    // The old last block is no longer the last one
    out.seek(SeekFrom::Start(last))?;
    out.write_all(&[head[0] & 0x7F])?;
    out.flush()?;
    drop((out, file));
    std::fs::rename(work.path(), path)
}

/// Start and end of the last metadata block, read from the headers only. `None` when it is not FLAC.
fn last_flac_block(file: &mut std::fs::File) -> std::io::Result<Option<(u64, u64)>> {
    let mut read_at = |pos: u64, buf: &mut [u8]| {
        file.seek(SeekFrom::Start(pos))?;
        match file.read_exact(buf) {
            Err(e) if e.kind() == std::io::ErrorKind::UnexpectedEof => Ok(false),
            res => res.map(|_| true),
        }
    };
    let (mut id3, mut head, mut pos) = ([0u8; 10], [0u8; 4], 0);
    if read_at(0, &mut id3)? && id3.starts_with(b"ID3") {
        // Skip a prepended ID3v2 tag (syncsafe size)
        pos = id3[6..10].iter().fold(0, |n, b| (n << 7) | *b as u64) + 10;
    }
    if !read_at(pos, &mut head)? || &head != b"fLaC" {
        return Ok(None);
    }
    pos += 4;
    while read_at(pos, &mut head)? {
        let end = pos + 4 + u32::from_be_bytes([0, head[1], head[2], head[3]]) as u64;
        if head[0] & 0x80 != 0 {
            return Ok(Some((pos, end)));
        }
        pos = end;
    }
    Ok(None)
}

fn apply_edit(path: &Path, edit: &TagEdit, keep_existing: bool) -> Result<(), MetadataError> {
    let is_mp3 = path.extension().is_some_and(|e| e.eq_ignore_ascii_case("mp3"));
    let kind = if is_mp3 { Some(FileType::Mpeg) } else { Probe::open(path)?.guess_file_type()?.file_type() };
    match kind {
        Some(kind @ (FileType::Mpeg | FileType::Aac | FileType::Wav | FileType::Aiff)) => {
            let mut tag = if keep_existing { load_id3v2(path, kind)?.unwrap_or_default() } else { Id3v2Tag::default() };
            edit_id3v2(&mut tag, edit);
            if kind == FileType::Wav {
                make_dates_writable(&mut tag);
                tag.save_to_path(path, WriteOptions::new())?;
            } else {
                save_id3v23(&mut tag, path)?;
            }
        }
        Some(FileType::Mp4) => {
            let options = ParseOptions::new().read_properties(false);
            let mut tag = Mp4File::read_from(&mut std::fs::File::open(path)?, options)?.ilst().cloned().unwrap_or_default();
            edit_ilst(&mut tag, edit);
            tag.save_to_path(path, WriteOptions::new())?;
        }
        Some(kind @ (FileType::Flac | FileType::Opus | FileType::Vorbis | FileType::Speex)) => {
            let mut file = Probe::open(path)?.guess_file_type()?.read()?;
            if file.tag(TagType::VorbisComments).is_none() {
                file.insert_tag(Tag::new(TagType::VorbisComments));
            }
            if let Some(tag) = file.tag_mut(TagType::VorbisComments) {
                edit_vorbis(tag, edit);
            }
            if kind == FileType::Flac {
                ensure_flac_padding(path)?;
            }
            file.save_to_path(path, WriteOptions::new())?;
        }
        _ => return Err(MetadataError::Unsupported),
    }
    Ok(())
}

/// Fields that all tag kinds handle alike. Unchanged values are not rewritten.
fn edit_common<T: Accessor>(tag: &mut T, edit: &TagEdit) {
    macro_rules! text {
        ($field:ident, $set:ident, $remove:ident) => {
            if let Some(value) = edit.$field.as_deref() {
                if value.trim().is_empty() {
                    tag.$remove();
                } else if tag.$field().as_deref() != Some(value) {
                    tag.$set(value.to_string());
                }
            }
        };
    }
    text!(title, set_title, remove_title);
    text!(artist, set_artist, remove_artist);
    text!(album, set_album, remove_album);
    text!(genre, set_genre, remove_genre);
    text!(comment, set_comment, remove_comment);
    match edit.track_number {
        Some(0) => {
            tag.remove_track_total();
            tag.remove_track();
        }
        Some(n) if tag.track() != Some(n) => tag.set_track(n),
        _ => {}
    }
    match edit.track_total {
        Some(0) => tag.remove_track_total(),
        Some(n) if tag.track_total() != Some(n) => tag.set_track_total(n),
        _ => {}
    }
}

/// The tempo as a whole number for the standard fields, and in full when it has a fraction.
fn bpm_parts(bpm: f64) -> (u32, Option<String>) {
    let full = bpm_text(bpm);
    (bpm.round() as u32, full.contains('.').then_some(full))
}

// An explicit Latin-1 APIC frame is needed in ID3v2.3. Lofty 0.22's own conversion encodes APIC with
// UTF-16 (0x01) and a single-byte 0x00 description terminator, corrupting the JPEG BOM (0xFF)
// for FFmpeg, Windows Explorer, Spotify, and Lofty's own reader.
fn edit_id3v2(tag: &mut Id3v2Tag, edit: &TagEdit) {
    edit_common(tag, edit);
    match edit.year {
        Some(0) => tag.remove_year(),
        // Only a new year is written, so that an unchanged one keeps its month and day
        Some(year) if tag.year() != Some(year) => {
            tag.remove_year();
            tag.set_year(year);
        }
        _ => {}
    }
    let mut set_text = |id: &'static str, value: String| {
        tag.remove(&frame_id(id)).for_each(drop);
        if !value.is_empty() {
            tag.insert(Frame::Text(TextInformationFrame::new(frame_id(id), TextEncoding::Latin1, value)));
        }
    };
    if let Some(ref key) = edit.initial_key {
        set_text("TKEY", key.trim().to_string());
    }
    if let Some(bpm) = edit.bpm {
        // TBPM holds whole numbers only, so a fraction gets a field of its own
        let (whole, full) = bpm_parts(bpm);
        set_text("TBPM", if whole > 0 { whole.to_string() } else { String::new() });
        tag.remove_user_text("BPM");
        if let Some(full) = full {
            tag.insert_user_text("BPM".into(), full);
        }
    }

    let mut pictures: Vec<Picture> = Vec::new();
    tag.retain(|frame| match frame {
        Frame::Picture(apic) => {
            pictures.push(apic.picture.clone());
            false
        }
        _ => true,
    });
    if let Some(ref bytes) = edit.cover {
        replace_front_cover(&mut pictures, bytes);
    }
    for mut picture in pictures {
        if picture.description().is_some_and(|d| !d.is_ascii()) {
            picture.set_description(None);
        }
        tag.insert(Frame::Picture(AttachedPictureFrame::new(TextEncoding::Latin1, picture)));
    }
}

/// Put a new front cover first. A cover the file already has stays as it is.
fn replace_front_cover(pictures: &mut Vec<Picture>, bytes: &[u8]) -> bool {
    if pictures.iter().any(|p| p.data() == bytes) {
        return false;
    }
    pictures.retain(|p| !matches!(p.pic_type(), PictureType::CoverFront | PictureType::Other));
    let cover = Picture::new_unchecked(PictureType::CoverFront, Some(detect_mime_type(bytes)), Some(String::new()), bytes.to_vec());
    pictures.insert(0, cover);
    true
}

fn edit_ilst(tag: &mut Ilst, edit: &TagEdit) {
    edit_common(tag, edit);
    if let Some(year) = edit.year.filter(|y| tag.year().unwrap_or(0) != *y) {
        // Lofty cannot remove the year of an MP4 tag
        const DAY: AtomIdent<'static> = AtomIdent::Fourcc(*b"\xa9day");
        tag.remove(&DAY).for_each(drop);
        if year > 0 {
            tag.insert(Atom::new(DAY, AtomData::UTF8(year.to_string())));
        }
    }
    let mut set_text = |name: &'static str, value: Option<String>| {
        let ident = AtomIdent::Freeform { mean: "com.apple.iTunes".into(), name: name.into() };
        tag.remove(&ident).for_each(drop);
        if let Some(value) = value.filter(|v| !v.is_empty()) {
            tag.insert(Atom::new(ident, AtomData::UTF8(value)));
        }
    };
    if let Some(ref key) = edit.initial_key {
        set_text("initialkey", Some(key.trim().to_string()));
    }
    if let Some(bpm) = edit.bpm {
        let (whole, full) = bpm_parts(bpm);
        set_text("BPM", full);
        tag.remove(&MP4_TEMPO).for_each(drop);
        if whole > 0 {
            let data = (whole.min(u16::MAX as u32) as u16).to_be_bytes().to_vec();
            tag.insert(Atom::new(MP4_TEMPO, AtomData::Unknown { code: DataType::BeSignedInteger, data }));
        }
    }
    if let Some(ref bytes) = edit.cover {
        let mut pictures: Vec<Picture> = tag.pictures().into_iter().flatten().cloned().collect();
        if replace_front_cover(&mut pictures, bytes) {
            tag.remove_pictures();
            pictures.into_iter().for_each(|p| tag.insert_picture(p));
        }
    }
}

fn edit_vorbis(tag: &mut Tag, edit: &TagEdit) {
    // Split a combined `5/12` first, otherwise lofty does not see the number
    if tag.get_string(&ItemKey::TrackNumber).is_some_and(|t| t.contains('/')) && edit.track_number.is_some() {
        let (number, total) = track_position(tag);
        number.into_iter().for_each(|n| tag.set_track(n));
        total.into_iter().for_each(|n| tag.set_track_total(n));
    }
    edit_common(tag, edit);
    match edit.year {
        Some(0) => tag.remove_year(),
        Some(year) if tag.year() != Some(year) => {
            // YEAR and DATE may both exist; DATE is the standard one
            if tag.get_string(&ItemKey::Year).is_some() {
                tag.insert_text(ItemKey::Year, year.to_string());
            }
            tag.insert_text(ItemKey::RecordingDate, year.to_string());
        }
        _ => {}
    }
    let mut set_text = |key: ItemKey, value: String| {
        tag.remove_key(&key);
        if !value.is_empty() {
            tag.insert_text(key, value);
        }
    };
    if let Some(ref key) = edit.initial_key {
        set_text(ItemKey::InitialKey, key.trim().to_string());
    }
    if let Some(bpm) = edit.bpm {
        set_text(ItemKey::Bpm, if bpm > 0.0 { bpm_text(bpm) } else { String::new() });
    }
    if let Some(ref bytes) = edit.cover {
        let mut pictures = tag.pictures().to_vec();
        if replace_front_cover(&mut pictures, bytes) {
            while tag.picture_count() > 0 {
                tag.remove_picture(0);
            }
            pictures.into_iter().for_each(|p| tag.push_picture(p));
        }
    }
}

#[cfg(test)]
pub mod tests {
    use super::*;

    #[test]
    fn edits_at_the_same_time_all_stay_and_leave_no_copies() {
        let dir = tempfile::tempdir().unwrap();
        let song = dir.path().join("a.mp3");
        if !make_sine(&song, &["-c:a", "libmp3lame", "-b:a", "64k"]) {
            return;
        }
        let edits = [
            TagEdit { title: Some("Song".into()), ..Default::default() },
            TagEdit { bpm: Some(128.0), ..Default::default() },
            TagEdit { genre: Some("Techno".into()), ..Default::default() },
        ];
        std::thread::scope(|s| {
            for edit in &edits {
                s.spawn(|| edit_tags(&song, edit).unwrap());
            }
        });
        let track = read_existing_tags(&song).track;
        assert_eq!((track.title.as_str(), track.bpm, track.genre.as_deref()), ("Song", Some(128.0), Some("Techno")));
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1);
    }

    #[test]
    fn a_failed_edit_leaves_the_file_as_it_was() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("a.flac");
        std::fs::write(&file, b"not audio").unwrap();
        assert!(edit_tags(&file, &TagEdit { title: Some("x".into()), ..Default::default() }).is_err());
        assert_eq!(std::fs::read(&file).unwrap(), b"not audio");
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1);
    }

    #[test]
    fn test_mp3_id3v23_artwork_and_metadata_roundtrip() {
        // Generate a tiny valid 1s 320kbps MP3 via ffmpeg if available
        let ff = crate::downloader::ffmpeg::local_ffmpeg_path();
        let ff_bin = if ff.exists() {
            ff.to_string_lossy().to_string()
        } else {
            "ffmpeg".to_string()
        };

        let tmp = tempfile::tempdir().expect("tempdir");
        let mp3_path = tmp.path().join("test_320k.mp3");

        let status = std::process::Command::new(&ff_bin)
            .args([
                "-y",
                "-hide_banner",
                "-loglevel",
                "error",
                "-f",
                "lavfi",
                "-i",
                "sine=frequency=440:sample_rate=48000:duration=1",
                "-c:a",
                "libmp3lame",
                "-b:a",
                "320k",
            ])
            .arg(&mp3_path)
            .status();

        let Ok(st) = status else { return };
        if !st.success() {
            return;
        }

        // Minimal valid JPEG SOI + APP0 + EOI bytes
        let fake_jpeg: Vec<u8> = vec![
            0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, b'J', b'F', b'I', b'F', 0x00, 0x01, 0x01, 0x00,
            0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0xFF, 0xD9,
        ];

        let track = TrackInfo {
            id: 42,
            title: "CO! CO! CO!".into(),
            raw_title: "CO! CO! CO!".into(),
            artist: "WŁODAR, Pedro".into(),
            uploader: "WŁODAR".into(),
            album: Some("CO! CO! CO!".into()),
            genre: Some("Hip-Hop".into()),
            year: Some(2026),
            duration_ms: 1000,
            playback_count: None,
            permalink_url: "https://open.spotify.com/track/test".into(),
            artwork_url: None,
            artwork_url_hi_res: None,
            waveform_url: None,
            track_number: Some(1),
            track_total: Some(1),
            best_stream: None,
            streams: vec![],
            duplicate_status: DuplicateStatus::None,
            suggested_filename: "CO! CO! CO!".into(),
            bpm: None,
            initial_key: None,
            source_url: None,
        };

        write_metadata(
            &mp3_path,
            &AudioFormat::Mp3,
            &track,
            true,
            true,
            Some(&fake_jpeg),
        )
        .expect("write_metadata should succeed for MP3");

        // 1. Lofty MUST be able to re-read the MP3 cleanly with title, artist, cover art, and 320 kbps
        let tagged = Probe::open(&mp3_path)
            .expect("Probe::open")
            .read()
            .expect("Lofty must read MP3 tags without APIC BOM corruption");
        let props = tagged.properties();
        let br = props.audio_bitrate().unwrap_or(0);
        assert!(
            (315..=335).contains(&br),
            "Expected ~320 kbps MP3, got {} kbps",
            br
        );
        assert_eq!(props.sample_rate().unwrap_or(0), 48000, "Expected 48 kHz MP3");
        assert!(props.duration().as_millis() >= 900, "Expected >= 0.9s duration");

        let tag = tagged.primary_tag().expect("Expected primary ID3v2 tag");
        assert_eq!(tag.title().as_deref(), Some("CO! CO! CO!"));
        assert_eq!(tag.artist().as_deref(), Some("WŁODAR, Pedro"));
        assert_eq!(tag.pictures().len(), 1, "Expected 1 embedded cover picture");
        assert_eq!(tag.pictures()[0].data(), fake_jpeg.as_slice());

        // 2. FFmpeg MUST parse the MP3 with zero BOM/picture errors and detect the attached JPEG
        let probe_out = std::process::Command::new(&ff_bin)
            .args(["-hide_banner", "-i"])
            .arg(&mp3_path)
            .output()
            .expect("ffmpeg probe");
        let stderr = String::from_utf8_lossy(&probe_out.stderr);
        assert!(
            !stderr.contains("Incorrect BOM value") && !stderr.contains("Error decoding attached picture"),
            "FFmpeg reported APIC corruption:\n{}",
            stderr
        );
        assert!(
            stderr.contains("Video: mjpeg") || stderr.contains("attached pic"),
            "FFmpeg did not see attached cover art:\n{}",
            stderr
        );
    }

    pub fn make_sine(dest: &Path, codec_args: &[&str]) -> bool {
        let ff = crate::downloader::ffmpeg::local_ffmpeg_path();
        let ff_bin = if ff.exists() { ff.into_os_string() } else { "ffmpeg".into() };
        std::process::Command::new(ff_bin)
            .args(["-y", "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i"])
            .arg("sine=frequency=440:sample_rate=48000:duration=1")
            .args(codec_args)
            .arg(dest)
            .status()
            .is_ok_and(|st| st.success())
    }

    #[test]
    fn a_cover_is_exported_as_it_is_and_a_pasted_one_replaces_it() {
        let dir = tempfile::tempdir().unwrap();
        let file = |name: &str| dir.path().join(name);
        let png = {
            let mut out = std::io::Cursor::new(Vec::new());
            image::RgbaImage::from_pixel(9, 9, image::Rgba([1, 2, 3, 128])).write_to(&mut out, image::ImageFormat::Png).unwrap();
            out.into_inner()
        };
        for (name, codec) in [("a.mp3", "libmp3lame"), ("a.m4a", "aac"), ("a.flac", "flac"), ("a.opus", "libopus"), ("a.wav", "pcm_s16le")] {
            let song = file(name);
            if !make_sine(&song, &["-c:a", codec]) {
                return; // no FFmpeg here
            }
            assert_eq!(read_cover(&song).unwrap(), None);
            assert!(export_cover(&song, &file("none.jpg")).is_err() && !file("none.jpg").exists());
            edit_tags(&song, &TagEdit { title: Some("Żółw".into()), cover: Some(small_jpeg(9)), ..Default::default() }).unwrap();
            export_cover(&song, &file("out.jpg")).unwrap();
            assert_eq!(std::fs::read(file("out.jpg")).unwrap(), small_jpeg(9), "{name}");

            set_cover(&song, "image/png", &crate::encode_base64(&png)).unwrap();
            assert_eq!(read_cover(&song).unwrap().as_ref(), Some(&png), "{name}");
            assert_eq!(read_existing_tags(&song).track.title, "Żółw");
            for (ext, format) in [("png", image::ImageFormat::Png), ("jpeg", image::ImageFormat::Jpeg)] {
                let out = file(&format!("out.{ext}"));
                export_cover(&song, &out).unwrap();
                assert_eq!(image::guess_format(&std::fs::read(out).unwrap()).unwrap(), format);
            }
        }
        // ID3v2.3 with a Latin-1 picture frame, which Spotify needs
        let mp3 = std::fs::read(file("a.mp3")).unwrap();
        assert_eq!(&mp3[..4], b"ID3\x03");
        let apic = mp3.windows(4).position(|w| w == b"APIC").unwrap();
        assert_eq!(&mp3[apic + 10..apic + 21], b"\0image/png\0");
    }

    #[test]
    fn covers_of_wrong_places_and_wrong_data_are_refused() {
        let dir = tempfile::tempdir().unwrap();
        let (song, text) = (dir.path().join("a.mp3"), dir.path().join("a.txt"));
        std::fs::write(&song, b"x").unwrap();
        std::fs::write(&text, b"x").unwrap();
        let sneaky = dir.path().join("x").join("..").join("a.mp3");
        for path in [Path::new(r"\\server\share\a.mp3"), &sneaky, &text, dir.path()] {
            assert!(read_cover(path).is_err(), "{}", path.display());
            assert!(set_cover(path, "image/jpeg", &crate::encode_base64(&small_jpeg(1))).is_err(), "{}", path.display());
        }
        for dest in [Path::new(r"\\server\share\a.jpg"), &dir.path().join("..").join("a.jpg"), &dir.path().join("a.exe"), &song] {
            assert!(export_cover(&song, dest).is_err());
        }
        let jpeg = crate::encode_base64(&small_jpeg(1));
        assert_eq!(decode_cover("image/png", &jpeg).unwrap(), small_jpeg(1));
        for (mime, data) in [("text/html", jpeg.as_str()), ("image/png", "%%%"), ("image/png", "aGVsbG8="), ("image/jpeg", "")] {
            assert!(decode_cover(mime, data).is_err(), "{mime} {data}");
        }
        assert!(decode_cover("image/png", &"A".repeat(MAX_COVER_BASE64 + 4)).unwrap_err().contains("8 MB"));
        assert_eq!(std::fs::read(&song).unwrap(), b"x");
    }

    /// A real picture, because FLAC and OPUS store its size.
    pub fn small_jpeg(shade: u8) -> Vec<u8> {
        let mut out = Vec::new();
        let image = image::RgbImage::from_pixel(8, 8, image::Rgb([shade, 100, 200]));
        image::codecs::jpeg::JpegEncoder::new(&mut out).encode_image(&image).unwrap();
        out
    }

    fn audio_md5(path: &Path) -> String {
        let ff = crate::downloader::ffmpeg::local_ffmpeg_path();
        let ff = if ff.exists() { ff.into_os_string() } else { "ffmpeg".into() };
        let out = std::process::Command::new(ff)
            .args(["-v", "error", "-i"])
            .arg(path)
            .args(["-map", "0:a", "-f", "md5", "-"])
            .output()
            .expect("ffmpeg");
        assert!(out.stderr.is_empty(), "{}: {}", path.display(), String::from_utf8_lossy(&out.stderr));
        String::from_utf8_lossy(&out.stdout).to_string()
    }

    /// One short file of every format the Library shows.
    fn every_format(dir: &Path) -> Option<Vec<std::path::PathBuf>> {
        [
            ("a.mp3", &["-c:a", "libmp3lame"][..]),
            ("a.m4a", &["-c:a", "aac"]),
            ("a.flac", &["-c:a", "flac"]),
            ("a.opus", &["-c:a", "libopus"]),
            ("a.ogg", &["-c:a", "libopus"]),
            ("a.wav", &["-c:a", "pcm_s24le"]),
        ]
        .into_iter()
        .map(|(name, args)| {
            let path = dir.join(name);
            make_sine(&path, args).then_some(path)
        })
        .collect()
    }

    #[test]
    fn test_all_formats_write_and_read_back() {
        let tmp = tempfile::tempdir().unwrap();
        let Some(files) = every_format(tmp.path()) else { return };
        for path in files {
            let name = path.display();
            let audio = audio_md5(&path);
            let first = TagEdit {
                title: Some("Zażółć".into()),
                artist: Some("Artist".into()),
                album: Some("Album".into()),
                genre: Some("House".into()),
                comment: Some("note".into()),
                year: Some(1999),
                track_number: Some(5),
                track_total: Some(12),
                bpm: Some(128.0),
                initial_key: Some("F#m".into()),
                cover: Some(small_jpeg(1)),
            };
            edit_tags(&path, &first).unwrap();
            let check = |edit: &TagEdit| {
                let ExistingTags { track, artwork, .. } = read_existing_tags(&path);
                assert_eq!(Some(track.title), edit.title, "{name}");
                assert_eq!(Some(track.artist), edit.artist, "{name}");
                assert_eq!((track.album, track.genre), (edit.album.clone(), edit.genre.clone()), "{name}");
                assert_eq!((track.year, track.track_number, track.track_total), (edit.year, edit.track_number, edit.track_total), "{name}");
                assert_eq!((track.bpm, track.initial_key), (edit.bpm, edit.initial_key.clone()), "{name}");
                assert_eq!(artwork, edit.cover, "{name}");
                assert_eq!(audio_md5(&path), audio, "{name}: the audio changed");
            };
            check(&first);

            // Writing BPM and key must leave everything else alone, also with a fraction
            for (bpm, key) in [(127.52, "8A"), (64.0, "Am")] {
                edit_tags(&path, &TagEdit { bpm: Some(bpm), initial_key: Some(key.into()), ..Default::default() }).unwrap();
                check(&TagEdit { bpm: Some(bpm), initial_key: Some(key.into()), ..first.clone() });
            }
            let probe = open_tagged(&path, ParseOptions::new()).unwrap().0;
            assert_eq!(probe.primary_tag().unwrap().comment().as_deref(), Some("note"), "{name}");

            // A second full edit, with a new cover instead of the old one
            let mut track = read_existing_tags(&path).track;
            (track.title, track.year) = ("Second".into(), Some(2024));
            for _ in 0..2 {
                update_metadata(&path, &track, Some(&small_jpeg(9))).unwrap();
            }
            check(&TagEdit {
                title: Some("Second".into()),
                year: Some(2024),
                bpm: Some(64.0),
                initial_key: Some("Am".into()),
                cover: Some(small_jpeg(9)),
                ..first.clone()
            });
            assert_eq!(open_tagged(&path, ParseOptions::new()).unwrap().0.primary_tag().unwrap().pictures().len(), 1, "{name}");

            // Empty values remove the fields
            let none = TagEdit { album: Some(String::new()), year: Some(0), track_number: Some(0), bpm: Some(0.0), initial_key: Some(String::new()), ..Default::default() };
            edit_tags(&path, &none).unwrap();
            let left = read_existing_tags(&path).track;
            assert_eq!((left.album, left.year, left.track_number, left.track_total), (None, None, None, None), "{name}");
            assert_eq!((left.bpm, left.initial_key), (None, None), "{name}");
            assert_eq!(left.title, "Second", "{name}");
        }
    }

    #[test]
    fn a_note_in_the_comment_never_replaces_the_source() {
        let source = "https://soundcloud.com/a/b | sc_id:12 | audio:https://youtu.be/x";
        assert_eq!(comment_with_note(source, " my note "), format!("{source} | my note"));
        let noted = format!("{source} | old | text");
        assert_eq!(split_comment(&noted).1, "old | text");
        assert_eq!(comment_with_note(&noted, "new"), format!("{source} | new"));
        assert_eq!(comment_with_note(&noted, ""), source);
        assert_eq!(comment_with_note("just mine", "other"), "other");
        assert_eq!(split_comment("see https://a.b | x"), (vec![], "see https://a.b | x".to_string()));
        assert_eq!(split_comment(""), (vec![], String::new()));
    }

    #[test]
    fn test_mp3_year_and_tempo_use_the_id3v23_fields() {
        let tmp = tempfile::tempdir().unwrap();
        let mp3 = tmp.path().join("a.mp3");
        if !make_sine(&mp3, &["-c:a", "libmp3lame"]) {
            return;
        }
        let raw_has = |id: &[u8]| std::fs::read(&mp3).unwrap()[..2000].windows(4).any(|w| w == id);
        edit_tags(&mp3, &TagEdit { year: Some(1999), ..Default::default() }).unwrap();
        assert!(raw_has(b"TYER") && !raw_has(b"TDRC"));
        assert_eq!(std::fs::read(&mp3).unwrap()[..4], *b"ID3\x03");

        // A full date and frames of ID3v2.4 survive a BPM edit
        let mut seed = Id3v2Tag::default();
        for (id, text) in [("TDRC", "2001-02-03"), ("TSOP", "Beatles, The"), ("TSOA", "Ąlbum"), ("TPE1", "The Beatles")] {
            seed.insert(Frame::Text(TextInformationFrame::new(frame_id(id), TextEncoding::UTF8, text.into())));
        }
        seed.save_to_path(&mp3, WriteOptions::new()).unwrap();
        for bpm in [127.5, 128.0] {
            edit_tags(&mp3, &TagEdit { bpm: Some(bpm), ..Default::default() }).unwrap();
            let tag = own_id3v2(&mp3).unwrap();
            assert_eq!(tag.get_text(&frame_id("TBPM")), Some("128"));
            assert_eq!(tag.get_text(&frame_id("TSOP")), Some("Beatles, The"));
            assert_eq!(tag.get_text(&frame_id("TSOA")), Some("Ąlbum"));
            assert!(matches!(tag.get(&frame_id("TDRC")), Some(Frame::Timestamp(t)) if t.timestamp.to_string() == "2001-02-03"));
            assert_eq!(read_existing_tags(&mp3).track.bpm, Some(bpm));
        }
        // Another program changed only the standard field
        let mut tag = own_id3v2(&mp3).unwrap();
        tag.insert_user_text("BPM".into(), "127.5".into());
        tag.insert(Frame::Text(TextInformationFrame::new(frame_id("TBPM"), TextEncoding::Latin1, "140".into())));
        save_id3v23(&mut tag, &mp3).unwrap();
        assert_eq!(read_existing_tags(&mp3).track.bpm, Some(140.0));
    }

    #[test]
    fn test_old_tag_kinds_are_not_hidden_by_a_new_one() {
        let tmp = tempfile::tempdir().unwrap();
        let (mp3, wav, m4a) = (tmp.path().join("a.mp3"), tmp.path().join("a.wav"), tmp.path().join("a.m4a"));
        let meta = ["-metadata", "title=Old", "-metadata", "artist=Someone", "-metadata", "date=1999"];
        let with = |args: &[&'static str]| [args, &meta[..]].concat();
        if !make_sine(&mp3, &["-c:a", "libmp3lame", "-id3v2_version", "0"])
            || !make_sine(&wav, &with(&["-c:a", "pcm_s16le"]))
            || !make_sine(&m4a, &with(&["-c:a", "aac", "-metadata", "tmpo=124"]))
        {
            return;
        }
        // ID3v1 is a fixed block at the end: title, artist, album (30 each), year, comment, genre
        let mut data = std::fs::read(&mp3).unwrap();
        data.extend(format!("TAG{:\0<30}{:\0<30}{:\0<30}1999{:\0<30}\0", "Old", "Someone", "", "").bytes());
        std::fs::write(&mp3, data).unwrap();
        for path in [&mp3, &wav, &m4a] {
            edit_tags(path, &TagEdit { initial_key: Some("Am".into()), ..Default::default() }).unwrap();
            let track = read_existing_tags(path).track;
            assert_eq!((track.title.as_str(), track.artist.as_str(), track.year), ("Old", "Someone", Some(1999)), "{}", path.display());
            assert_eq!(track.initial_key.as_deref(), Some("Am"));
        }
    }

    #[test]
    fn test_new_downloads_use_the_chosen_key_style() {
        let tmp = tempfile::tempdir().unwrap();
        let mp3 = tmp.path().join("a.mp3");
        if !make_sine(&mp3, &["-c:a", "libmp3lame"]) {
            return;
        }
        let track = edited_track("T", None);
        write_metadata(&mp3, &AudioFormat::Mp3, &track, true, false, None).unwrap();
        assert_eq!(own_id3v2(&mp3).unwrap().get_text(&frame_id("TKEY")), Some("Am"));
        // Editing other fields of an owned file does not rewrite its key
        edit_tags(&mp3, &TagEdit { initial_key: Some("8A (Am)".into()), ..Default::default() }).unwrap();
        update_metadata(&mp3, &read_existing_tags(&mp3).track, None).unwrap();
        assert_eq!(own_id3v2(&mp3).unwrap().get_text(&frame_id("TKEY")), Some("8A (Am)"));
    }

    fn own_id3v2(path: &Path) -> Option<Id3v2Tag> {
        load_id3v2(path, FileType::Mpeg).unwrap()
    }

    fn edited_track(title: &str, album: Option<&str>) -> TrackInfo {
        serde_json::from_value(serde_json::json!({
            "id": 0, "title": title, "rawTitle": title, "artist": "Artist", "uploader": "Artist",
            "album": album, "durationMs": 1000, "permalinkUrl": "", "streams": [],
            "duplicateStatus": "none", "suggestedFilename": title, "bpm": 128, "initialKey": "8A (Am)"
        }))
        .expect("track json")
    }

    #[test]
    fn test_mp3_update_preserves_unmanaged_frames() {
        use lofty::id3::v2::BinaryFrame;
        let tmp = tempfile::tempdir().expect("tempdir");
        let mp3 = tmp.path().join("owned.mp3");
        if !make_sine(&mp3, &["-c:a", "libmp3lame", "-b:a", "128k"]) {
            return;
        }
        let cover = vec![0xFF, 0xD8, 0xFF, 0xE0, 1, 2, 3, 0xFF, 0xD9];
        let id = |v: &'static str| FrameId::Valid(std::borrow::Cow::Borrowed(v));

        let mut seed = Id3v2Tag::default();
        seed.set_title("Old".into());
        seed.set_album("Old Album".into());
        seed.set_comment("my note".into());
        seed.insert(Frame::Text(TextInformationFrame::new(id("TPE2"), TextEncoding::Latin1, "Album Artist".into())));
        seed.insert(Frame::Binary(BinaryFrame::new(id("GEOB"), b"\0\0\0Serato Markers2\0cue-data".to_vec())));
        for (kind, data) in [(PictureType::CoverFront, cover.clone()), (PictureType::CoverBack, vec![0xFF, 0xD8, 9])] {
            let pic = Picture::new_unchecked(kind, Some(MimeType::Jpeg), Some(String::new()), data);
            seed.insert(Frame::Picture(AttachedPictureFrame::new(TextEncoding::Latin1, pic)));
        }
        seed.save_to_path(&mp3, WriteOptions::new().use_id3v23(true)).expect("seed");

        update_metadata(&mp3, &edited_track("New", None), Some(&cover)).expect("update");
        let tag = own_id3v2(&mp3).expect("tag");
        assert_eq!(tag.title().as_deref(), Some("New"));
        assert_eq!(tag.album(), None, "a cleared album must be removed");
        assert_eq!(tag.get_text(&id("TPE2")), Some("Album Artist"));
        assert_eq!(tag.get_text(&id("TBPM")), Some("128"));
        assert_eq!(tag.comment().as_deref(), Some("my note"));
        assert!(tag.get(&id("GEOB")).is_some(), "DJ cue data must survive");
        let pictures = |t: &Id3v2Tag| t.into_iter().filter(|f| matches!(f, Frame::Picture(_))).count();
        assert_eq!(pictures(&tag), 2);

        // A new cover replaces only the front cover
        let new_cover = vec![0xFF, 0xD8, 0xFF, 0xE0, 7, 7, 7, 0xFF, 0xD9];
        update_metadata(&mp3, &edited_track("New", None), Some(&new_cover)).expect("cover");
        let tagged = Probe::open(&mp3).unwrap().read().unwrap();
        let pics = tagged.primary_tag().unwrap().pictures();
        assert_eq!(pics.len(), 2);
        assert!(pics.iter().any(|p| p.data() == new_cover) && !pics.iter().any(|p| p.data() == cover));
    }

    #[test]
    fn test_flac_without_padding_survives_tag_edit() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let ff = crate::downloader::ffmpeg::local_ffmpeg_path();
        let ff_bin = if ff.exists() { ff.into_os_string() } else { "ffmpeg".into() };
        let audio_md5 = |p: &Path| {
            let out = std::process::Command::new(&ff_bin)
                .args(["-v", "error", "-i"])
                .arg(p)
                .args(["-map", "0:a", "-f", "md5", "-"])
                .output()
                .expect("ffmpeg");
            String::from_utf8_lossy(&out.stdout).to_string()
        };
        let flac = tmp.path().join("owned.flac");
        if !make_sine(&flac, &["-c:a", "flac"]) {
            return;
        }
        // Keep only the metadata blocks a minimal encoder would write
        let raw = std::fs::read(&flac).unwrap();
        for keep in [&[0u8][..], &[0, 4]] {
            std::fs::write(&flac, rebuild_flac(&raw, keep)).unwrap();
            let before = audio_md5(&flac);
            assert!(before.starts_with("MD5="));
            for title in ["One", "Two"] {
                let cover = [0xFF, 0xD8, 0xFF, 0xE0, 1, 2, 3, 0xFF, 0xD9];
                update_metadata(&flac, &edited_track(title, None), Some(&cover)).expect("update");
                assert_eq!(audio_md5(&flac), before, "kept blocks {:?}", keep);
                assert_eq!(read_existing_tags(&flac).track.title, title);
            }
        }
    }

    /// Copy of a FLAC file with only the listed metadata block types.
    fn rebuild_flac(raw: &[u8], keep: &[u8]) -> Vec<u8> {
        let (mut pos, mut blocks) = (4usize, Vec::new());
        loop {
            let head = raw[pos];
            let end = pos + 4 + u32::from_be_bytes([0, raw[pos + 1], raw[pos + 2], raw[pos + 3]]) as usize;
            if keep.contains(&(head & 0x7F)) {
                blocks.push(raw[pos..end].to_vec());
            }
            pos = end;
            if head & 0x80 != 0 {
                break;
            }
        }
        let count = blocks.len();
        let mut out = b"fLaC".to_vec();
        for (i, mut block) in blocks.into_iter().enumerate() {
            block[0] = (block[0] & 0x7F) | if i + 1 == count { 0x80 } else { 0 };
            out.extend(block);
        }
        out.extend_from_slice(&raw[pos..]);
        out
    }

    #[test]
    fn test_carry_over_keeps_dj_data_but_drops_replaygain() {
        use lofty::id3::v2::{BinaryFrame, ExtendedTextFrame};
        let tmp = tempfile::tempdir().expect("tempdir");
        let (src, dst) = (tmp.path().join("a.mp3"), tmp.path().join("b.mp3"));
        if !make_sine(&src, &["-c:a", "libmp3lame"]) || !make_sine(&dst, &["-c:a", "libmp3lame"]) {
            return;
        }
        let geob = FrameId::Valid(std::borrow::Cow::Borrowed("GEOB"));
        let mut seed = Id3v2Tag::default();
        seed.set_title("Song".into());
        seed.insert(Frame::Binary(BinaryFrame::new(geob.clone(), b"\0\0\0Serato Markers2\0cue".to_vec())));
        for name in ["REPLAYGAIN_TRACK_GAIN", "MOOD"] {
            seed.insert(Frame::UserText(ExtendedTextFrame::new(TextEncoding::Latin1, name.into(), "x".into())));
        }
        seed.save_to_path(&src, WriteOptions::new().use_id3v23(true)).expect("seed");

        carry_over_id3v2(&src, &dst).expect("carry over");
        let mut tags = read_existing_tags(&src);
        tags.track.bpm = Some(128.0);
        update_metadata(&dst, &tags.track, None).expect("update");

        let tag = own_id3v2(&dst).expect("tag");
        assert_eq!(tag.title().as_deref(), Some("Song"));
        assert!(tag.get(&geob).is_some());
        assert_eq!(tag.get_user_text("MOOD"), Some("x"));
        assert_eq!(tag.get_user_text("REPLAYGAIN_TRACK_GAIN"), None);
    }

    #[test]
    fn test_wav_update_writes_tags_but_export_stays_pure() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let wav = tmp.path().join("owned.wav");
        if !make_sine(&wav, &["-c:a", "pcm_s24le", "-map_metadata", "-1"]) {
            return;
        }
        let before = std::fs::read(&wav).unwrap();
        write_metadata(&wav, &AudioFormat::Wav, &edited_track("T", None), true, false, None).unwrap();
        assert_eq!(std::fs::read(&wav).unwrap(), before);

        update_metadata(&wav, &edited_track("Tagged", Some("LP")), None).unwrap();
        let tagged = Probe::open(&wav).unwrap().read().unwrap();
        let tag = tagged.tag(TagType::Id3v2).expect("ID3v2 chunk in WAV");
        assert_eq!(tag.title().as_deref(), Some("Tagged"));
        assert_eq!(tag.album().as_deref(), Some("LP"));
        assert_eq!(tagged.properties().bit_depth(), Some(24));
    }

    #[tokio::test]
    async fn test_fetch_artwork_bytes_reads_local_custom_cover() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let img_path = tmp.path().join("custom_cover.png");
        let png_bytes = vec![0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 1, 2, 3, 4];
        std::fs::write(&img_path, &png_bytes).expect("write png");

        let track = TrackInfo {
            id: 7,
            title: "Custom Cover Test".into(),
            raw_title: "Custom Cover Test".into(),
            artist: "Tester".into(),
            uploader: "Tester".into(),
            album: None,
            genre: None,
            year: None,
            duration_ms: 1000,
            playback_count: None,
            permalink_url: String::new(),
            artwork_url: Some("data:image/png;base64,AAAA".into()),
            artwork_url_hi_res: Some(format!("local::{}", img_path.to_string_lossy())),
            waveform_url: None,
            track_number: None,
            track_total: None,
            best_stream: None,
            streams: vec![],
            duplicate_status: DuplicateStatus::None,
            suggested_filename: "Custom Cover Test".into(),
            bpm: None,
            initial_key: None,
            source_url: None,
        };

        let http = Client::new();
        let loaded = fetch_artwork_bytes(&http, &track)
            .await
            .expect("Expected local custom cover bytes");
        assert_eq!(loaded, png_bytes);
        assert_eq!(detect_mime_type(&loaded), MimeType::Png);
    }
}
