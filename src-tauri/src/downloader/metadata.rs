use crate::models::{AudioFormat, DuplicateStatus, TrackInfo};
use lofty::config::{ParseOptions, WriteOptions};
use lofty::id3::v2::{AttachedPictureFrame, Frame, FrameId, Id3v2Tag, TextInformationFrame};
use lofty::mpeg::MpegFile;
use lofty::picture::{MimeType, Picture, PictureType};
use lofty::prelude::*;
use lofty::probe::Probe;
use lofty::tag::{ItemKey, Tag, TagType};
use lofty::TextEncoding;
use reqwest::Client;
use std::path::Path;
use thiserror::Error;

#[derive(Debug, Error)]
pub enum MetadataError {
    #[error("Could not read or write tags: {0}")]
    Lofty(#[from] lofty::error::LoftyError),
    #[error("File error while tagging: {0}")]
    Io(#[from] std::io::Error),
}

/// Center-crop wide 16:9 / 4:3 HTTP thumbnails (e.g. YouTube `maxresdefault` / `hqdefault` with
/// top/bottom black letterbox bars) into a clean 1:1 square cover for Spotify/library aesthetics.
/// Already-square covers (Spotify 640x640, SoundCloud 500x500) are returned untouched.
fn crop_wide_artwork_to_square(bytes: Vec<u8>) -> Vec<u8> {
    let Ok(img) = image::load_from_memory(&bytes) else {
        return bytes;
    };
    let (w, h) = (img.width(), img.height());
    if w == 0 || h == 0 || (w as f32 / h as f32) <= 1.12 {
        return bytes;
    }
    let rgb = img.to_rgb8();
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

/// Fetch best available cover artwork bytes (supports local custom covers `local::<path>` and HTTP/HTTPS URLs).
pub async fn fetch_artwork_bytes(http: &Client, track: &TrackInfo) -> Option<Vec<u8>> {
    let urls = [
        track.artwork_url_hi_res.as_deref(),
        track.artwork_url.as_deref(),
    ];

    for url_opt in urls {
        let Some(raw) = url_opt else { continue };
        let url = raw.trim();
        if url.is_empty() {
            continue;
        }
        if let Some(local_path) = url.strip_prefix("local::") {
            if let Ok(bytes) = tokio::fs::read(local_path).await {
                if !bytes.is_empty() && bytes.len() <= 8 * 1024 * 1024 {
                    return Some(bytes);
                }
            }
            continue;
        }
        if !url.starts_with("http://") && !url.starts_with("https://") {
            continue;
        }
        if let Ok(resp) = http.get(url).send().await {
            if resp.status().is_success() {
                if let Ok(bytes) = resp.bytes().await {
                    // Keep artwork under 8 MB so Spotify mobile sync doesn't reject it
                    if !bytes.is_empty() && bytes.len() <= 8 * 1024 * 1024 {
                        let raw_vec = bytes.to_vec();
                        let cropped = tokio::task::spawn_blocking(move || crop_wide_artwork_to_square(raw_vec))
                            .await
                            .unwrap_or_else(|_| bytes.to_vec());
                        return Some(cropped);
                    }
                }
            }
        }
    }
    None
}

fn detect_mime_type(bytes: &[u8]) -> MimeType {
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
    write_tags(path, format, track, embed_metadata, embed_artwork, artwork_bytes, false)
}

/// Update tags of a file the user already owns. Frames Phazmo does not manage (album artist,
/// lyrics, Serato/Traktor cue data, extra pictures...) are preserved.
pub fn update_metadata(
    path: &Path,
    format: &AudioFormat,
    track: &TrackInfo,
    artwork_bytes: Option<&[u8]>,
) -> Result<(), MetadataError> {
    write_tags(path, format, track, true, artwork_bytes.is_some(), artwork_bytes, true)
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

/// BPM (sane range only) and musical key stored in a tag.
pub fn musical_tags(tag: &Tag) -> (Option<u32>, Option<String>) {
    let bpm = tag
        .get_string(&ItemKey::Bpm)
        .and_then(|s| s.trim().parse::<f32>().ok())
        .filter(|v| (40.0..=260.0).contains(v))
        .map(|v| v.round() as u32);
    let key = tag
        .get_string(&ItemKey::InitialKey)
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    (bpm, key)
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
    let Ok(file) = Probe::open(path)
        .and_then(|p| Ok(p.guess_file_type()?))
        .and_then(|p| p.read())
    else {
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
        t.track_number = tag.track();
        t.track_total = tag.track_total();
        (t.bpm, t.initial_key) = musical_tags(tag);
        out.artwork = tag
            .pictures()
            .first()
            .map(|pic| pic.data().to_vec())
            .filter(|data| !data.is_empty());
    }
    out
}

/// Page link saved by `build_track_comment`. The comment may come from another program,
/// so the caller decides whether the address is one it wants to open.
pub fn read_source_link(path: &Path) -> Option<String> {
    read_source_info(path).link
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
    let Some(file) = Probe::open(path)
        .ok()
        .and_then(|p| p.options(ParseOptions::new().read_properties(false).read_cover_art(false)).read().ok())
    else {
        return SourceInfo::default();
    };
    let Some(tag) = file.primary_tag().or_else(|| file.first_tag()) else {
        return SourceInfo::default();
    };
    let link = tag.comment().and_then(|comment| {
        let link = comment.split(" | ").next()?.trim();
        let is_link = link.starts_with("https://") || link.starts_with("http://");
        (is_link && !link.contains(char::is_whitespace)).then(|| link.to_string())
    });
    let comment = tag.comment().unwrap_or_default().into_owned();
    let part = |mark: &str| comment.split(" | ").skip(1).find_map(|p| p.trim().strip_prefix(mark)).map(str::to_string);
    SourceInfo {
        audio: part(SOURCE_MARK).filter(|u| u.starts_with("https://")),
        sc_id: part("sc_id:").and_then(|id| id.parse().ok()),
        link,
        artist: tag.artist().unwrap_or_default().into_owned(),
        title: tag.title().unwrap_or_default().into_owned(),
    }
}

/// Small square-ish JPEG preview of a file's embedded cover.
pub fn read_cover_thumbnail(path: &Path, max_side: u32) -> Option<Vec<u8>> {
    let file = Probe::open(path)
        .ok()?
        .options(ParseOptions::new().read_properties(false))
        .read()
        .ok()?;
    let tag = file.primary_tag().or_else(|| file.first_tag())?;
    let img = image::load_from_memory(tag.pictures().first()?.data()).ok()?;
    let mut out = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, 85)
        .encode_image(&img.thumbnail(max_side, max_side).to_rgb8())
        .ok()?;
    Some(out)
}

/// FFmpeg drops ID3 frames it does not know when re-encoding. Copy the source tag first so cue
/// points and other DJ data survive; loudness tags are dropped because the audio level changed.
pub fn carry_over_id3v2(src: &Path, dst: &Path) -> Result<(), MetadataError> {
    if let Some(mut tag) = read_id3v2(src) {
        tag.retain(|frame| match frame {
            Frame::UserText(t) => !t.description.to_ascii_lowercase().starts_with("replaygain"),
            other => !matches!(other.id_str(), "RVA2" | "RVAD" | "RGAD"),
        });
        tag.save_to_path(dst, WriteOptions::new().use_id3v23(true))?;
    }
    Ok(())
}

fn read_id3v2(path: &Path) -> Option<Id3v2Tag> {
    let mut file = std::fs::File::open(path).ok()?;
    MpegFile::read_from(&mut file, ParseOptions::new())
        .ok()?
        .id3v2()
        .cloned()
}

/// Lofty 0.22 overwrites the first audio frame of FLAC files whose last metadata block is not
/// PADDING, so append a padding block to such files before it touches them.
fn ensure_flac_padding(path: &Path) -> std::io::Result<()> {
    let mut data = std::fs::read(path)?;
    let mut pos = match data.get(..10) {
        // Skip a prepended ID3v2 tag (syncsafe size)
        Some(h) if h.starts_with(b"ID3") => h[6..10].iter().fold(0, |n, b| (n << 7) | *b as usize) + 10,
        _ => 0,
    };
    if data.get(pos..pos + 4) != Some(b"fLaC".as_slice()) {
        return Ok(());
    }
    pos += 4;
    while let Some(&[head, a, b, c]) = data.get(pos..pos + 4) {
        let end = pos + 4 + u32::from_be_bytes([0, a, b, c]) as usize;
        if head & 0x80 == 0 {
            pos = end;
            continue;
        }
        if head & 0x7F != 1 && end <= data.len() {
            data[pos] = head & 0x7F;
            let mut padding = vec![0u8; 4 + 1024];
            padding[..4].copy_from_slice(&[0x81, 0, 4, 0]);
            data.splice(end..end, padding);
            let tmp = path.with_extension(format!("{}.tmp", uuid::Uuid::new_v4()));
            return std::fs::write(&tmp, &data)
                .and_then(|_| std::fs::rename(&tmp, path))
                .inspect_err(|_| {
                    let _ = std::fs::remove_file(&tmp);
                });
        }
        break;
    }
    Ok(())
}

fn write_tags(
    path: &Path,
    format: &AudioFormat,
    track: &TrackInfo,
    embed_metadata: bool,
    embed_artwork: bool,
    artwork_bytes: Option<&[u8]>,
    preserve_existing: bool,
) -> Result<(), MetadataError> {
    if !embed_metadata && !embed_artwork {
        return Ok(());
    }
    // For MP3, build a dedicated ID3v2.3 tag with an explicit Latin-1 APIC frame.
    // Lofty 0.22's generic Tag -> ID3v2.3 conversion encodes APIC with UTF-16 (0x01)
    // and a single-byte 0x00 description terminator, corrupting the JPEG BOM (0xFF)
    // for FFmpeg, Windows Explorer, Spotify, and Lofty's own reader.
    if *format == AudioFormat::Mp3 {
        let mut id3 = if preserve_existing {
            read_id3v2(path).unwrap_or_default()
        } else {
            Id3v2Tag::default()
        };
        let mut kept_pictures: Vec<Picture> = Vec::new();
        id3.retain(|frame| match frame {
            Frame::Picture(apic) => {
                kept_pictures.push(apic.picture.clone());
                false
            }
            _ => true,
        });
        if embed_metadata {
            id3.remove_album();
            id3.remove_genre();
            id3.remove_year();
            id3.set_title(track.title.clone());
            id3.set_artist(track.artist.clone());
            if let Some(ref album) = track.album {
                if !album.trim().is_empty() {
                    id3.set_album(album.clone());
                }
            }
            if let Some(ref genre) = track.genre {
                if !genre.trim().is_empty() {
                    id3.set_genre(genre.clone());
                }
            }
            if let Some(year) = track.year {
                id3.set_year(year);
            }
            if let Some(num) = track.track_number {
                id3.set_track(num);
            }
            if let Some(total) = track.track_total {
                id3.set_track_total(total);
            }
            if let Some(comment) = build_track_comment(track) {
                id3.set_comment(comment);
            }
            if let Some(bpm) = track.bpm {
                if bpm > 0 {
                    id3.insert(Frame::Text(TextInformationFrame::new(
                        FrameId::Valid(std::borrow::Cow::Borrowed("TBPM")),
                        TextEncoding::Latin1,
                        bpm.to_string(),
                    )));
                }
            }
            if let Some(ref key) = track.initial_key {
                if !key.trim().is_empty() {
                    id3.insert(Frame::Text(TextInformationFrame::new(
                        FrameId::Valid(std::borrow::Cow::Borrowed("TKEY")),
                        TextEncoding::Latin1,
                        key.trim().to_string(),
                    )));
                }
            }
        }

        if embed_artwork {
            if let Some(bytes) = artwork_bytes {
                // An unchanged cover is already in `kept_pictures`; only a new one replaces it.
                if !kept_pictures.iter().any(|p| p.data() == bytes) {
                    kept_pictures.retain(|p| {
                        !matches!(p.pic_type(), PictureType::CoverFront | PictureType::Other)
                    });
                    kept_pictures.insert(
                        0,
                        Picture::new_unchecked(
                            PictureType::CoverFront,
                            Some(detect_mime_type(bytes)),
                            Some(String::new()),
                            bytes.to_vec(),
                        ),
                    );
                }
            }
        }
        for mut picture in kept_pictures {
            if picture.description().is_some_and(|d| !d.is_ascii()) {
                picture.set_description(None);
            }
            let apic = AttachedPictureFrame::new(TextEncoding::Latin1, picture);
            id3.insert(Frame::Picture(apic));
        }

        id3.save_to_path(path, WriteOptions::new().use_id3v23(true))?;
        return Ok(());
    }

    let mut tagged_file = Probe::open(path)?.guess_file_type()?.read()?;

    let ext_lower = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_lowercase())
        .unwrap_or_default();

    let tag_type = if ext_lower == "wav" {
        TagType::Id3v2
    } else if ext_lower == "ogg" {
        TagType::VorbisComments
    } else {
        match format {
            AudioFormat::M4a => TagType::Mp4Ilst,
            AudioFormat::Flac | AudioFormat::Opus => TagType::VorbisComments,
            AudioFormat::Mp3 | AudioFormat::Wav => return Ok(()),
        }
    };

    if tagged_file.tag(tag_type).is_none() {
        tagged_file.insert_tag(Tag::new(tag_type));
    }

    if let Some(tag) = tagged_file.tag_mut(tag_type) {
        if embed_metadata {
            tag.set_title(track.title.clone());
            tag.set_artist(track.artist.clone());
            match track.album.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                Some(album) => tag.set_album(album.to_string()),
                None => tag.remove_album(),
            }
            match track.genre.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                Some(genre) => tag.set_genre(genre.to_string()),
                None => tag.remove_genre(),
            }
            match track.year {
                Some(year) => tag.set_year(year),
                None => tag.remove_year(),
            }
            if let Some(num) = track.track_number {
                tag.set_track(num);
            }
            if let Some(total) = track.track_total {
                tag.set_track_total(total);
            }
            if let Some(comment) = build_track_comment(track) {
                tag.insert_text(ItemKey::Comment, comment);
            }
            if let Some(bpm) = track.bpm {
                if bpm > 0 {
                    tag.insert_text(ItemKey::Bpm, bpm.to_string());
                }
            }
            if let Some(ref key) = track.initial_key {
                if !key.trim().is_empty() {
                    tag.insert_text(ItemKey::InitialKey, key.trim().to_string());
                }
            }
        }

        if embed_artwork {
            if let Some(bytes) = artwork_bytes {
                let mime = detect_mime_type(bytes);
                let picture = Picture::new_unchecked(
                    PictureType::CoverFront,
                    Some(mime),
                    None,
                    bytes.to_vec(),
                );
                tag.remove_picture_type(PictureType::CoverFront);
                tag.push_picture(picture);
            }
        }
    }

    if ext_lower == "flac" {
        ensure_flac_padding(path)?;
    }
    tagged_file.save_to_path(path, WriteOptions::new())?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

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

    fn make_sine(dest: &Path, codec_args: &[&str]) -> bool {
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

        update_metadata(&mp3, &AudioFormat::Mp3, &edited_track("New", None), Some(&cover)).expect("update");
        let tag = read_id3v2(&mp3).expect("tag");
        assert_eq!(tag.title().as_deref(), Some("New"));
        assert_eq!(tag.album(), None, "a cleared album must be removed");
        assert_eq!(tag.get_text(&id("TPE2")), Some("Album Artist"));
        assert_eq!(tag.get_text(&id("TBPM")), Some("128"));
        assert_eq!(tag.comment().as_deref(), Some("my note"));
        assert!(tag.get(&id("GEOB")).is_some(), "DJ cue data must survive");
        let pictures = |t: &Id3v2Tag| (&*t).into_iter().filter(|f| matches!(f, Frame::Picture(_))).count();
        assert_eq!(pictures(&tag), 2);

        // A new cover replaces only the front cover
        let new_cover = vec![0xFF, 0xD8, 0xFF, 0xE0, 7, 7, 7, 0xFF, 0xD9];
        update_metadata(&mp3, &AudioFormat::Mp3, &edited_track("New", None), Some(&new_cover)).expect("cover");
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
                update_metadata(&flac, &AudioFormat::Flac, &edited_track(title, None), Some(&cover)).expect("update");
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
        tags.track.bpm = Some(128);
        update_metadata(&dst, &AudioFormat::Mp3, &tags.track, None).expect("update");

        let tag = read_id3v2(&dst).expect("tag");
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

        update_metadata(&wav, &AudioFormat::Wav, &edited_track("Tagged", Some("LP")), None).unwrap();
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
