//! `phazmo-media` URI scheme: streams local audio files to the WebView with HTTP Range support,
//! so large files are never loaded whole into memory.
//!
//! URL on Windows: `http://phazmo-media.localhost/<encodeURIComponent(path)>?v=<mtimeMs>-<size>`.
//! The optional `v` pins the file version: once the file changes on disk, requests for the old
//! version fail with 409 instead of mixing bytes of two versions.
//!
//! `http://phazmo-media.localhost/thumb?path=<encoded path>&v=<version>` is the small cover of a song. The
//! browser keeps it for good, so `v` has to change with the file.
//!
//! Besides music files it serves the downloaded previews, `%TEMP%/sounddrop_tmp/cache_v2_*.raw`.

use std::fs::{File, Metadata};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Component, Path, PathBuf, Prefix};
use tauri::http::{header, Method, Request, Response, StatusCode};

pub const SCHEME: &str = "phazmo-media";

const PLAYABLE_AUDIO_EXTS: &[&str] = &["m4a", "mp3", "flac", "opus", "ogg", "wav", "aac", "webm", "mp4", "mkv"];
/// Tauri buffers every response in memory, so even `bytes=0-` gets at most this much;
/// the media element then asks for the next part.
const MAX_BODY_BYTES: u64 = 1024 * 1024;
pub(crate) const KEEP_FOREVER: &str = "public, max-age=31536000, immutable";
const APP_ORIGIN: &str = "http://tauri.localhost";
const DEV_ORIGIN: &str = "http://localhost:1420";

pub fn is_playable_ext(ext: &str) -> bool {
    PLAYABLE_AUDIO_EXTS.contains(&ext)
}

/// Only plain paths on a drive of this PC. Call it before the first access to the disk: Windows logs in to the
/// server of a network path (`\\server\share`) as soon as anybody asks about it, which gives away the NTLM hash.
pub fn check_local_path(path: &Path) -> Result<(), String> {
    const REFUSED: &str = "Files from network addresses and paths with \"..\" are not supported.";
    let mut on_drive = false;
    for part in path.components() {
        match part {
            Component::ParentDir => return Err(REFUSED.into()),
            Component::Prefix(prefix) if !matches!(prefix.kind(), Prefix::Disk(_) | Prefix::VerbatimDisk(_)) => return Err(REFUSED.into()),
            Component::Prefix(_) => on_drive = true,
            _ => {}
        }
    }
    // Without a drive Windows also takes `\\server` alone and `\??\UNC\...`
    let is_rooted_elsewhere = !on_drive && (cfg!(windows) && path.has_root() || path.to_string_lossy().starts_with(r"\"));
    if is_rooted_elsewhere { Err(REFUSED.into()) } else { Ok(()) }
}

/// Shared by the streaming scheme and `read_local_audio`.
pub fn validate_playable(path: &Path, meta: &Metadata) -> Result<(), String> {
    check_local_path(path)?;
    if !meta.is_file() {
        return Err("The selected path is not a file.".into());
    }
    let ext = crate::path_ext_lower(path);
    if !is_playable_ext(&ext) {
        return Err(format!("Unsupported audio format (.{})", ext));
    }
    Ok(())
}

/// Audio downloaded for the deck. Its name says nothing about the format.
fn is_preview_cache(path: &Path) -> bool {
    let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("");
    path.parent() == Some(crate::temp_files::temp_dir().as_path())
        && name.starts_with("cache_v2_")
        && name.ends_with(".raw")
}

fn mime_for_head(head: &[u8]) -> &'static str {
    match head {
        [0x1a, 0x45, 0xdf, 0xa3, ..] => "audio/webm",
        [b'O', b'g', b'g', b'S', ..] => "audio/ogg",
        [b'I', b'D', b'3', ..] => "audio/mpeg",
        // The layer bits are empty in raw AAC
        [0xff, b, ..] if b & 0xe0 == 0xe0 => if b & 0x06 == 0 { "audio/aac" } else { "audio/mpeg" },
        _ => "audio/mp4",
    }
}

fn mime_for_ext(ext: &str) -> &'static str {
    match ext {
        "mp3" => "audio/mpeg",
        "flac" => "audio/flac",
        "wav" => "audio/wav",
        "opus" | "ogg" => "audio/ogg",
        "aac" => "audio/aac",
        "webm" => "audio/webm",
        "mkv" => "video/x-matroska",
        _ => "audio/mp4",
    }
}

#[derive(Debug, PartialEq)]
pub enum ByteRange {
    /// No usable single range: the header must be ignored (RFC 9110)
    Whole,
    Unsatisfiable,
    /// First and last byte
    Part(u64, u64),
}

pub fn parse_range(value: Option<&str>, len: u64) -> ByteRange {
    let Some((unit, spec)) = value.and_then(|v| v.split_once('=')) else {
        return ByteRange::Whole;
    };
    let Some((start, end)) = spec.trim().split_once('-') else {
        return ByteRange::Whole;
    };
    let (start, end) = (start.trim(), end.trim());
    let is_number = |s: &str| s.bytes().all(|b| b.is_ascii_digit());
    if !unit.trim().eq_ignore_ascii_case("bytes") || !is_number(start) || !is_number(end) {
        return ByteRange::Whole;
    }
    // A number too big for u64 lies past the end of any file
    let number = |s: &str| s.parse::<u64>().unwrap_or(u64::MAX);
    match (start, end) {
        ("", "") => ByteRange::Whole,
        ("", suffix) => match number(suffix).min(len) {
            0 => ByteRange::Unsatisfiable,
            n => ByteRange::Part(len - n, len - 1),
        },
        (start, end) => {
            let first = number(start);
            let last = if end.is_empty() { u64::MAX } else { number(end) };
            if last < first {
                ByteRange::Whole
            } else if first >= len {
                ByteRange::Unsatisfiable
            } else {
                ByteRange::Part(first, last.min(len - 1))
            }
        }
    }
}

/// Decodes one `encodeURIComponent` value. Form decoding differs only in `+` and `&`.
pub fn decode_component(raw: &str) -> String {
    let escaped = format!("n={}", raw.replace('+', "%2B").replace('&', "%26"));
    url::form_urlencoded::parse(escaped.as_bytes())
        .next()
        .map(|(_, v)| v.into_owned())
        .unwrap_or_default()
}

pub fn modified_ms(meta: &Metadata) -> u64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn file_version(meta: &Metadata) -> String {
    format!("{}-{}", modified_ms(meta), meta.len())
}

/// The origin to send back in `Access-Control-Allow-Origin`, or `None` for a foreign origin.
/// Without an Origin header the app's own origin is announced: the browser still blocks others.
pub(crate) fn allowed_origin(origin: Option<&str>, is_dev: bool) -> Option<&'static str> {
    match origin {
        None => Some(if is_dev { DEV_ORIGIN } else { APP_ORIGIN }),
        Some(APP_ORIGIN) => Some(APP_ORIGIN),
        Some(DEV_ORIGIN) if is_dev => Some(DEV_ORIGIN),
        Some(_) => None,
    }
}

/// Blocking: call it off the main thread. The file is open only while this runs.
pub fn respond(request: &Request<Vec<u8>>, is_dev: bool) -> Response<Vec<u8>> {
    let header_str = |name| request.headers().get(name).map(|v| v.to_str().unwrap_or(""));
    let Some(origin) = allowed_origin(header_str(header::ORIGIN), is_dev) else {
        return reply(Response::builder().status(StatusCode::FORBIDDEN), Vec::new());
    };
    let base = Response::builder()
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, origin)
        .header(
            header::ACCESS_CONTROL_EXPOSE_HEADERS,
            "Accept-Ranges, Content-Length, Content-Range",
        )
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::CACHE_CONTROL, "no-store");
    let is_head = request.method() == Method::HEAD;
    if !is_head && request.method() != Method::GET {
        let resp = base.status(StatusCode::METHOD_NOT_ALLOWED).header(header::ALLOW, "GET, HEAD");
        return reply(resp, Vec::new());
    }

    let uri = request.uri();
    if uri.path() == "/thumb" {
        return respond_thumbnail(base, uri.query().unwrap_or(""), is_head);
    }
    let path = PathBuf::from(decode_component(uri.path().trim_start_matches('/')));
    let is_preview = is_preview_cache(&path);
    if !is_preview && check_local_path(&path).is_err() {
        return reply(base.status(StatusCode::FORBIDDEN), Vec::new());
    }
    // Checked before opening: File::open fails with a misleading error on directories
    let checked = std::fs::metadata(&path)
        .map_err(|_| StatusCode::NOT_FOUND)
        .and_then(|m| if is_preview { Ok(()) } else { validate_playable(&path, &m).map_err(|_| StatusCode::FORBIDDEN) })
        .and_then(|_| File::open(&path).map_err(|_| StatusCode::NOT_FOUND))
        .and_then(|f| f.metadata().map(|m| (f, m)).map_err(|_| StatusCode::NOT_FOUND));
    let (mut file, meta) = match checked {
        Ok(opened) => opened,
        Err(status) => return reply(base.status(status), Vec::new()),
    };
    let wanted_version = uri.query().and_then(|q| q.split('&').find_map(|p| p.strip_prefix("v=")));
    if wanted_version.is_some_and(|v| v != file_version(&meta)) {
        return reply(base.status(StatusCode::CONFLICT), Vec::new());
    }

    let len = meta.len();
    let mime = if is_preview {
        let mut head = [0u8; 4];
        let _ = file.read(&mut head);
        mime_for_head(&head)
    } else {
        mime_for_ext(&crate::path_ext_lower(&path))
    };
    let base = base.header(header::CONTENT_TYPE, mime);
    if is_head {
        return reply(base.header(header::CONTENT_LENGTH, len), Vec::new());
    }
    let (resp, start, count) = match parse_range(header_str(header::RANGE), len) {
        ByteRange::Unsatisfiable => {
            let resp = base
                .status(StatusCode::RANGE_NOT_SATISFIABLE)
                .header(header::CONTENT_RANGE, format!("bytes */{}", len));
            return reply(resp, Vec::new());
        }
        // A 200 must carry the whole file, so a large one is only served in ranges
        ByteRange::Whole if len > MAX_BODY_BYTES => {
            return reply(base.status(StatusCode::BAD_REQUEST), Vec::new());
        }
        ByteRange::Whole => (base, 0, len),
        ByteRange::Part(first, last) => {
            let last = last.min(first + (MAX_BODY_BYTES - 1));
            let resp = base
                .status(StatusCode::PARTIAL_CONTENT)
                .header(header::CONTENT_RANGE, format!("bytes {}-{}/{}", first, last, len));
            (resp, first, last - first + 1)
        }
    };
    let mut body = Vec::with_capacity(count as usize);
    let read = file
        .seek(SeekFrom::Start(start))
        .and_then(|_| file.take(count).read_to_end(&mut body));
    if read.is_err() || body.len() as u64 != count {
        // Truncated or replaced while it was being read
        return reply(Response::builder().status(StatusCode::CONFLICT), Vec::new());
    }
    reply(resp.header(header::CONTENT_LENGTH, count), body)
}

/// The small cover of the song in `path=<encoded path>`; 404 when it has none. Blocking.
pub(crate) fn thumbnail_for(query: &str) -> Result<Vec<u8>, StatusCode> {
    let value = |wanted: &str| url::form_urlencoded::parse(query.as_bytes()).find(|(name, _)| name == wanted).map(|(_, value)| value);
    let path = value("path").map(|path| PathBuf::from(path.into_owned())).unwrap_or_default();
    check_local_path(&path).map_err(|_| StatusCode::FORBIDDEN)?;
    let meta = std::fs::metadata(&path).map_err(|_| StatusCode::NOT_FOUND)?;
    validate_playable(&path, &meta).map_err(|_| StatusCode::FORBIDDEN)?;
    crate::library::cover_thumbnail(&path, value("s").as_deref() == Some("128")).ok_or(StatusCode::NOT_FOUND)
}

fn respond_thumbnail(base: tauri::http::response::Builder, query: &str, is_head: bool) -> Response<Vec<u8>> {
    let mut resp = match thumbnail_for(query) {
        Ok(jpeg) => {
            let resp = base.header(header::CONTENT_TYPE, "image/jpeg").header(header::CONTENT_LENGTH, jpeg.len());
            reply(resp, if is_head { Vec::new() } else { jpeg })
        }
        Err(status) => return reply(base.status(status), Vec::new()),
    };
    // Instead of the "no-store" that all other answers have
    resp.headers_mut().insert(header::CACHE_CONTROL, header::HeaderValue::from_static(KEEP_FOREVER));
    resp
}

fn reply(builder: tauri::http::response::Builder, body: Vec<u8>) -> Response<Vec<u8>> {
    builder.body(body).expect("static or numeric headers are always valid")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_deck_cache_is_served_besides_music() {
        let tmp = std::env::temp_dir().join("sounddrop_tmp");
        assert!(is_preview_cache(&tmp.join("cache_v2_12.raw")));
        assert!(!is_preview_cache(&tmp.join("part_v2_12.part")));
        assert!(!is_preview_cache(&tmp.join("..").join("cache_v2_12.raw")));
        assert!(!is_preview_cache(Path::new("C:/other/cache_v2_12.raw")));
        assert_eq!(mime_for_head(&[0x1a, 0x45, 0xdf, 0xa3]), "audio/webm");
        assert_eq!(mime_for_head(&[0, 0, 0, 0x20]), "audio/mp4");
        assert_eq!(mime_for_head(&[0xff, 0xfb, 0x90, 0]), "audio/mpeg");
        assert_eq!(mime_for_head(&[0xff, 0xf1, 0x50, 0]), "audio/aac");
    }

    /// Same escaping as JavaScript's `encodeURIComponent`
    fn encode_component(s: &str) -> String {
        s.bytes()
            .map(|b| match b {
                b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' => (b as char).to_string(),
                b'-' | b'_' | b'.' | b'!' | b'~' | b'*' | b'\'' | b'(' | b')' => (b as char).to_string(),
                _ => format!("%{:02X}", b),
            })
            .collect()
    }

    fn get(path: &Path, query: &str, headers: &[(&str, &str)]) -> Response<Vec<u8>> {
        send("GET", path, query, headers)
    }

    fn send(method: &str, path: &Path, query: &str, headers: &[(&str, &str)]) -> Response<Vec<u8>> {
        let url = format!("{}://localhost/{}{}", SCHEME, encode_component(&path.to_string_lossy()), query);
        let mut req = Request::builder().method(method).uri(url);
        for (k, v) in headers {
            req = req.header(*k, *v);
        }
        respond(&req.body(Vec::new()).unwrap(), false)
    }

    fn head_str<'a>(r: &'a Response<Vec<u8>>, name: &str) -> &'a str {
        r.headers().get(name).map(|v| v.to_str().unwrap()).unwrap_or("")
    }

    #[test]
    fn test_parse_range() {
        use ByteRange::*;
        let cases = [
            (None, Whole),
            (Some("bytes=0-"), Part(0, 999)),
            (Some("bytes=10-19"), Part(10, 19)),
            (Some("Bytes=990-5000"), Part(990, 999)),
            (Some("bytes=999-"), Part(999, 999)),
            (Some("bytes=-100"), Part(900, 999)),
            (Some("bytes=-5000"), Part(0, 999)),
            (Some("bytes=1000-"), Unsatisfiable),
            (Some("bytes=99999999999999999999999-"), Unsatisfiable),
            (Some("bytes=-0"), Unsatisfiable),
            // Malformed, reversed, multi-part and foreign units are ignored
            (Some("bytes=20-10"), Whole),
            (Some("bytes=-"), Whole),
            (Some("bytes=a-b"), Whole),
            (Some("bytes=+1-5"), Whole),
            (Some("bytes=0-1,5-6"), Whole),
            (Some("items=0-5"), Whole),
            (Some("nonsense"), Whole),
        ];
        for (value, expected) in cases {
            assert_eq!(parse_range(value, 1000), expected, "{:?}", value);
        }
        assert_eq!(parse_range(Some("bytes=0-"), 0), Unsatisfiable);
        assert_eq!(parse_range(Some("bytes=-5"), 0), Unsatisfiable);
    }

    #[test]
    fn test_serves_files_with_special_names() {
        let dir = tempfile::tempdir().unwrap();
        for name in ["Zażółć gęślą – 夜.mp3", "100% #1 a+b&c=d %41.mp3", "it's (live) [x];.mp3"] {
            let path = dir.path().join(name);
            std::fs::write(&path, b"0123456789").unwrap();
            let r = get(&path, "", &[("Range", "bytes=2-4")]);
            assert_eq!(r.status(), 206, "{}", name);
            assert_eq!(r.body(), b"234");
            assert_eq!(head_str(&r, "content-range"), "bytes 2-4/10");
            assert_eq!(head_str(&r, "content-type"), "audio/mpeg");
        }
        // `?` cannot be in a Windows file name, but must not be cut off as a query
        assert_eq!(decode_component(&encode_component("C:\\a?b#c%20.mp3")), "C:\\a?b#c%20.mp3");
    }

    #[test]
    fn test_large_file_is_capped_and_reassembles() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("big.wav");
        let data: Vec<u8> = (0..MAX_BODY_BYTES * 2 + 77).map(|i| (i % 251) as u8).collect();
        std::fs::write(&path, &data).unwrap();
        let mut got = Vec::new();
        while got.len() < data.len() {
            let r = get(&path, "", &[("Range", &format!("bytes={}-", got.len()))]);
            assert_eq!(r.status(), 206);
            assert!(r.body().len() as u64 <= MAX_BODY_BYTES);
            assert_eq!(head_str(&r, "content-length"), r.body().len().to_string());
            got.extend_from_slice(r.body());
        }
        assert!(got == data);

        assert_eq!(get(&path, "", &[]).status(), 400, "no truncated 200");
        let r = get(&path, "", &[("Range", "bytes=99999999-")]);
        assert_eq!(r.status(), 416);
        assert_eq!(head_str(&r, "content-range"), format!("bytes */{}", data.len()));
        let r = send("HEAD", &path, "", &[]);
        assert_eq!((r.status().as_u16(), r.body().len()), (200, 0));
        assert_eq!(head_str(&r, "content-length"), data.len().to_string());
        assert_eq!(send("POST", &path, "", &[]).status(), 405);
    }

    #[test]
    fn test_small_file_without_range() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("s.flac");
        std::fs::write(&path, b"abc").unwrap();
        let r = get(&path, "", &[]);
        assert_eq!((r.status().as_u16(), r.body().as_slice()), (200, b"abc".as_slice()));
        assert_eq!(head_str(&r, "accept-ranges"), "bytes");
    }

    #[test]
    fn test_rejects_invalid_paths() {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path().join("folder.mp3");
        std::fs::create_dir(&folder).unwrap();
        let text = dir.path().join("secret.txt");
        std::fs::write(&text, b"x").unwrap();
        assert_eq!(get(&folder, "", &[]).status(), 403);
        assert_eq!(get(&text, "", &[]).status(), 403);
        assert_eq!(get(&dir.path().join("missing.mp3"), "", &[]).status(), 404);
        assert_eq!(get(Path::new(""), "", &[]).status(), 404);
    }

    #[test]
    #[cfg(windows)]
    fn network_paths_and_parent_folders_are_refused() {
        for path in [
            r"\\192.0.2.1\share\x.mp3", "//192.0.2.1/share/x.mp3", r"\\?\UNC\192.0.2.1\share\x.mp3", r"\\.\UNC\192.0.2.1\share\x.mp3",
            r"\??\UNC\192.0.2.1\share\x.mp3", r"/\192.0.2.1/share/x.mp3", r"\\192.0.2.1", r"C:\Music\..\x.mp3", "C:/Music/../x.mp3", r"..\x.mp3",
        ] {
            assert!(check_local_path(Path::new(path)).is_err(), "{path}");
            assert_eq!(get(Path::new(path), "", &[]).status(), 403, "{path}");
            let query = format!("path={}", encode_component(path));
            assert_eq!(thumbnail_for(&query), Err(StatusCode::FORBIDDEN), "{path}");
        }
        for path in [r"C:\Music\a.mp3", "D:/Other folder/a..b.mp3", r"\\?\C:\Music\a.mp3", r"C:\Music\...And Justice.mp3"] {
            assert!(check_local_path(Path::new(path)).is_ok(), "{path}");
        }

        let dir = tempfile::tempdir().unwrap();
        let song = dir.path().join("a.mp3");
        std::fs::write(&song, b"abc").unwrap();
        let meta = std::fs::metadata(&song).unwrap();
        assert!(validate_playable(&song, &meta).is_ok());
        assert!(validate_playable(&dir.path().join("x").join("..").join("a.mp3"), &meta).is_err());
        assert_eq!(get(&song.canonicalize().unwrap(), "", &[]).status(), 200, "the long form of a local path");
    }

    #[test]
    fn covers_are_served_small() {
        use crate::downloader::metadata::{edit_tags, tests::{make_sine, small_jpeg}, TagEdit};
        let dir = tempfile::tempdir().unwrap();
        let thumb = |path: &Path| {
            let url = format!("{}://localhost/thumb?path={}&v=1", SCHEME, encode_component(&path.to_string_lossy()));
            respond(&Request::builder().uri(url).body(Vec::new()).unwrap(), false)
        };
        let text = dir.path().join("secret.txt");
        std::fs::write(&text, b"x").unwrap();
        assert_eq!((thumb(&text).status().as_u16(), thumb(&dir.path().join("missing.mp3")).status().as_u16()), (403, 404));

        let song = dir.path().join("Zażółć a+b & c.flac");
        if !make_sine(&song, &["-c:a", "flac"]) {
            return; // no FFmpeg here
        }
        let r = thumb(&song);
        assert_eq!((r.status().as_u16(), head_str(&r, "cache-control")), (404, "no-store"));
        edit_tags(&song, &TagEdit { cover: Some(small_jpeg(9)), ..Default::default() }).unwrap();
        for _ in 0..2 {
            let r = thumb(&song);
            assert_eq!((r.status().as_u16(), head_str(&r, "content-type")), (200, "image/jpeg"));
            assert_eq!(head_str(&r, "cache-control"), "public, max-age=31536000, immutable");
            assert!(r.body().starts_with(&[0xff, 0xd8]));
        }
    }

    #[test]
    fn test_old_version_is_refused_after_a_change() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("v.mp3");
        std::fs::write(&path, b"first").unwrap();
        let query = format!("?v={}", file_version(&std::fs::metadata(&path).unwrap()));
        assert_eq!(get(&path, &query, &[]).status(), 200);
        std::fs::write(&path, b"second version").unwrap();
        assert_eq!(get(&path, &query, &[]).status(), 409);
        // Nothing stays locked between requests
        std::fs::rename(&path, dir.path().join("renamed.mp3")).unwrap();
    }

    #[test]
    fn test_origins() {
        assert_eq!(allowed_origin(Some(APP_ORIGIN), false), Some(APP_ORIGIN));
        assert_eq!(allowed_origin(Some(DEV_ORIGIN), true), Some(DEV_ORIGIN));
        assert_eq!(allowed_origin(Some(DEV_ORIGIN), false), None);
        assert_eq!(allowed_origin(Some("null"), true), None);
        assert_eq!(allowed_origin(None, false), Some(APP_ORIGIN));

        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("o.mp3");
        std::fs::write(&path, b"abc").unwrap();
        let r = get(&path, "", &[("Origin", APP_ORIGIN)]);
        assert_eq!(head_str(&r, "access-control-allow-origin"), APP_ORIGIN);
        let r = get(&path, "", &[("Origin", "https://evil.example")]);
        assert_eq!((r.status().as_u16(), r.body().len()), (403, 0));
        assert_eq!(head_str(&r, "access-control-allow-origin"), "");
    }
}
