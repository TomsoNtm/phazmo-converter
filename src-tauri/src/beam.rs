use crate::lan;
use crate::local_media::{parse_range, ByteRange};
use serde::Serialize;
use std::collections::HashSet;
use std::future::Future;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex as StdMutex, MutexGuard};
use std::time::{Duration, SystemTime};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncSeekExt, AsyncWriteExt, BufReader};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{watch, Mutex, Semaphore};
use unicode_normalization::UnicodeNormalization;

/// Guessing a 6-digit PIN needs far more tries than anyone mistypes.
const MAX_WRONG_PINS: u32 = 20;
const MAX_REQUEST_HEAD: u64 = 16 * 1024;
/// A phone opens a few at once; anybody in the network can open thousands.
const MAX_CONNECTIONS: usize = 64;
/// A phone that takes nothing for this long is gone, and must not keep its connection slot.
const WRITE_TIMEOUT: Duration = Duration::from_secs(30);

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BeamAddress {
    /// "Wi-Fi", "Ethernet" or "Hotspot"
    pub label: String,
    pub url: String,
    pub qr_svg: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BeamSessionInfo {
    /// The best address first; a second one only when the PC is in two networks.
    pub addresses: Vec<BeamAddress>,
    pub pin: String,
    pub track_count: usize,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BeamStatus {
    pub connected: bool,
    pub sent: usize,
    pub total: usize,
    /// Closed after too many wrong PINs.
    pub locked: bool,
}

#[derive(Clone)]
struct BeamFile {
    filename: String,
    path: PathBuf,
    size_bytes: u64,
}

impl BeamFile {
    /// `None` when there is no such file.
    fn new(path: String) -> Option<Self> {
        let path = PathBuf::from(path);
        let meta = std::fs::metadata(&path).ok().filter(|m| m.is_file())?;
        let filename = path.file_name().and_then(|n| n.to_str()).unwrap_or("track.mp3").to_string();
        Some(Self { filename, path, size_bytes: meta.len() })
    }
}

struct Session {
    files: Vec<BeamFile>,
    pin: String,
    wrong_pins: StdMutex<u32>,
    connected: AtomicBool,
    progress: StdMutex<Vec<Progress>>,
    shutdown: watch::Sender<bool>,
}

/// How much of a file was sent without gaps, possibly over several resumed downloads.
#[derive(Clone, Copy, Default)]
struct Progress {
    bytes: u64,
    done: bool,
}

enum Access {
    Granted,
    NoPin,
    WrongPin,
    Locked,
}

fn lock<T>(mutex: &StdMutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|e| e.into_inner())
}

impl Session {
    fn check(&self, token: Option<&str>) -> Access {
        let mut wrong = lock(&self.wrong_pins);
        if *wrong >= MAX_WRONG_PINS {
            return Access::Locked;
        }
        match token {
            None => Access::NoPin,
            Some(pin) if pin == self.pin => Access::Granted,
            Some(_) => {
                *wrong += 1;
                if *wrong >= MAX_WRONG_PINS {
                    let _ = self.shutdown.send(true);
                    return Access::Locked;
                }
                Access::WrongPin
            }
        }
    }

    fn add_sent(&self, idx: usize, start: u64, end: u64, size: u64) {
        let mut progress = lock(&self.progress);
        if start <= progress[idx].bytes {
            progress[idx].bytes = progress[idx].bytes.max(end);
        }
        progress[idx].done |= progress[idx].bytes >= size;
    }

    fn status(&self) -> BeamStatus {
        BeamStatus {
            connected: self.connected.load(Ordering::Relaxed),
            sent: lock(&self.progress).iter().filter(|p| p.done).count(),
            total: self.files.len(),
            locked: *lock(&self.wrong_pins) >= MAX_WRONG_PINS,
        }
    }
}

#[derive(Default)]
pub struct BeamServerState {
    session: Mutex<Option<Arc<Session>>>,
}

impl BeamServerState {
    pub async fn stop(&self) {
        self.replace(None).await;
    }

    /// None when Beam is not running.
    pub async fn status(&self) -> Option<BeamStatus> {
        self.session.lock().await.as_ref().map(|s| s.status())
    }

    pub async fn start(&self, paths: Vec<String>) -> Result<BeamSessionInfo, String> {
        self.stop().await;

        let files: Vec<BeamFile> = tokio::task::spawn_blocking(|| paths.into_iter().filter_map(BeamFile::new).collect())
            .await
            .map_err(|e| e.to_string())?;
        if files.is_empty() {
            return Err("No valid audio files to beam.".into());
        }

        let adapters = lan::reachable_adapters();
        if adapters.is_empty() {
            return Err("No Wi-Fi network found. Connect this PC to Wi-Fi or a network cable and try again.".into());
        }
        let (port, session) = serve(files).await?;
        let addresses = adapters
            .iter()
            .map(|a| {
                let url = format!("http://{}:{}/?token={}", a.ip, port, session.pin);
                BeamAddress {
                    label: a.label().into(),
                    qr_svg: qr_svg(&url),
                    url,
                }
            })
            .collect();
        let info = BeamSessionInfo {
            addresses,
            pin: session.pin.clone(),
            track_count: session.files.len(),
        };
        self.replace(Some(session)).await;
        Ok(info)
    }

    /// Only one session may run: the one before is closed.
    async fn replace(&self, session: Option<Arc<Session>>) {
        if let Some(old) = std::mem::replace(&mut *self.session.lock().await, session) {
            let _ = old.shutdown.send(true);
        }
    }
}

/// Dark on light, as the standard says: some scanners cannot read inverted codes.
fn qr_svg(url: &str) -> String {
    qrcode::QrCode::new(url.as_bytes())
        .map(|code| {
            code.render::<qrcode::render::svg::Color>()
                .min_dimensions(200, 200)
                .dark_color(qrcode::render::svg::Color("#121116"))
                .light_color(qrcode::render::svg::Color("#f4f2ef"))
                .build()
        })
        .unwrap_or_default()
}

async fn serve(files: Vec<BeamFile>) -> Result<(u16, Arc<Session>), String> {
    let listener = TcpListener::bind("0.0.0.0:0")
        .await
        .map_err(|e| format!("Failed to start Beam LAN server: {}", e))?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    let (tx, mut rx) = watch::channel(false);
    let session = Arc::new(Session {
        pin: format!("{:06}", (uuid::Uuid::new_v4().as_u128() % 900_000) + 100_000),
        wrong_pins: StdMutex::new(0),
        connected: AtomicBool::new(false),
        progress: StdMutex::new(vec![Progress::default(); files.len()]),
        shutdown: tx,
        files,
    });

    let session_task = session.clone();
    let slots = Arc::new(Semaphore::new(MAX_CONNECTIONS));
    tokio::spawn(async move {
        loop {
            tokio::select! {
                _ = rx.changed() => {
                    if *rx.borrow() {
                        break;
                    }
                }
                accept_res = listener.accept() => {
                    let Ok((stream, _)) = accept_res else {
                        // Out of sockets, for example: do not ask again at full speed
                        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
                        continue;
                    };
                    let Ok(slot) = slots.clone().try_acquire_owned() else { continue };
                    let session = session_task.clone();
                    tokio::spawn(async move {
                        let _slot = slot;
                        let _ = handle_beam_conn(stream, session).await;
                    });
                }
            }
        }
    });
    Ok((port, session))
}

fn html_escape(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

/// `filename*` carries the real name; the plain one is only for clients that do not know it.
fn content_disposition(kind: &str, name: &str) -> String {
    let plain: String = name
        .nfkd()
        .filter(|c| !unicode_normalization::char::is_combining_mark(*c))
        .map(|c| match c {
            'ł' => 'l',
            'Ł' => 'L',
            '"' | '\\' | '%' => '_',
            c if c == ' ' || c.is_ascii_graphic() => c,
            _ => '_',
        })
        .collect();
    let encoded: String = name
        .bytes()
        .map(|b| match b {
            b'0'..=b'9' | b'A'..=b'Z' | b'a'..=b'z' | b'-' | b'.' | b'_' | b'~' => (b as char).to_string(),
            _ => format!("%{:02X}", b),
        })
        .collect();
    format!("{kind}; filename=\"{plain}\"; filename*=UTF-8''{encoded}")
}

struct Request {
    path: String,
    query: String,
    is_head: bool,
    range: Option<String>,
    if_range: Option<String>,
}

impl Request {
    fn has(&self, pair: &str) -> bool {
        self.query.split('&').any(|kv| kv == pair)
    }
}

fn audio_type(name: &str) -> &'static str {
    match crate::path_ext_lower(Path::new(name)).as_str() {
        "mp3" => "audio/mpeg",
        "m4a" | "mp4" => "audio/mp4",
        "aac" => "audio/aac",
        "wav" => "audio/wav",
        "flac" => "audio/flac",
        "opus" | "ogg" => "audio/ogg",
        "webm" => "audio/webm",
        _ => "application/octet-stream",
    }
}

async fn read_request(stream: &mut TcpStream) -> Option<Request> {
    let mut reader = BufReader::new(stream).take(MAX_REQUEST_HEAD);
    let read = async {
        let mut line = String::new();
        reader.read_line(&mut line).await.ok().filter(|n| *n > 0)?;
        let mut words = line.split_whitespace();
        let is_head = words.next() == Some("HEAD");
        let target = words.next().unwrap_or("/");
        let (path, query) = target.split_once('?').unwrap_or((target, ""));
        let mut request = Request { path: path.into(), query: query.into(), is_head, range: None, if_range: None };
        for _ in 0..64 {
            let mut header = String::new();
            let n = reader.read_line(&mut header).await.ok()?;
            if n == 0 || header.trim().is_empty() {
                break;
            }
            let Some((name, value)) = header.split_once(':') else { continue };
            match name.to_ascii_lowercase().as_str() {
                "range" => request.range = Some(value.trim().into()),
                "if-range" => request.if_range = Some(value.trim().into()),
                _ => {}
            }
        }
        Some(request)
    };
    tokio::time::timeout(std::time::Duration::from_secs(5), read).await.ok()?
}

async fn write_all(stream: &mut TcpStream, bytes: &[u8]) -> std::io::Result<()> {
    tokio::time::timeout(WRITE_TIMEOUT, stream.write_all(bytes))
        .await
        .map_err(|_| std::io::Error::from(std::io::ErrorKind::TimedOut))?
}

/// Stops the transfer, and with it the connection, when Beam is closed.
async fn until_closed(session: &Session, transfer: impl Future<Output = std::io::Result<()>>) -> std::io::Result<()> {
    let mut closed = session.shutdown.subscribe();
    tokio::select! {
        biased;
        _ = async { let _ = closed.wait_for(|closed| *closed).await; } => Ok(()),
        done = transfer => done,
    }
}

async fn respond(
    stream: &mut TcpStream,
    request: &Request,
    status: &str,
    content_type: &str,
    extra_headers: &str,
    body: &str,
) -> std::io::Result<()> {
    let head = format!(
        "HTTP/1.1 {status}\r\nContent-Type: {content_type}\r\n{extra_headers}Cache-Control: no-store\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        body.len()
    );
    write_all(stream, head.as_bytes()).await?;
    if !request.is_head {
        write_all(stream, body.as_bytes()).await?;
    }
    stream.shutdown().await
}

const HTML: &str = "text/html; charset=utf-8";
const TEXT: &str = "text/plain; charset=utf-8";

async fn handle_beam_conn(mut stream: TcpStream, session: Arc<Session>) -> std::io::Result<()> {
    let Some(request) = read_request(&mut stream).await else { return Ok(()) };

    let token = request.query.split('&').find_map(|kv| kv.strip_prefix("token=")).filter(|t| !t.is_empty());
    let denied = match session.check(token) {
        Access::Granted => None,
        Access::NoPin if request.path == "/" => Some(("200 OK", HTML, pin_page(""))),
        Access::WrongPin if request.path == "/" => Some(("403 Forbidden", HTML, pin_page("Wrong PIN. Try again."))),
        Access::NoPin | Access::WrongPin => Some(("403 Forbidden", TEXT, "Unauthorized (invalid Beam PIN)".to_string())),
        Access::Locked => Some(("403 Forbidden", TEXT, "Beam closed after too many wrong PINs. Open it again on the PC.".to_string())),
    };
    if let Some((status, content_type, body)) = denied {
        return respond(&mut stream, &request, status, content_type, "", &body).await;
    }
    // Only now is it known that this is the phone, not somebody else in the network
    session.connected.store(true, Ordering::Relaxed);

    if request.path == "/api/manifest" {
        let items: Vec<serde_json::Value> = session
            .files
            .iter()
            .enumerate()
            .map(|(i, f)| {
                serde_json::json!({
                    "id": i,
                    "filename": f.filename,
                    "sizeBytes": f.size_bytes,
                    "downloadPath": format!("/file/{}?token={}", i, session.pin),
                })
            })
            .collect();
        let body = serde_json::json!({
            "app": "Phazmo Beam",
            "count": session.files.len(),
            "files": items,
        })
        .to_string();
        return respond(&mut stream, &request, "200 OK", "application/json; charset=utf-8", "", &body).await;
    }

    if let Some(id) = request.path.strip_prefix("/file/") {
        if let Some(idx) = id.parse::<usize>().ok().filter(|i| *i < session.files.len()) {
            if let Ok(file) = tokio::fs::File::open(&session.files[idx].path).await {
                return until_closed(&session, send_file(&mut stream, &request, &session, idx, file)).await;
            }
        }
        return respond(&mut stream, &request, "404 Not Found", TEXT, "", "File not found").await;
    }

    if request.path == "/all.zip" {
        return until_closed(&session, send_zip(&mut stream, &request, &session)).await;
    }

    // Default "/" mobile web page (works on Android, iPhone, iPad, any Wi-Fi device!)
    respond(&mut stream, &request, "200 OK", HTML, "", &list_page(&session)).await
}

async fn send_file(
    stream: &mut TcpStream,
    request: &Request,
    session: &Session,
    idx: usize,
    mut file: tokio::fs::File,
) -> std::io::Result<()> {
    let meta = file.metadata().await?;
    let size = meta.len();
    let modified = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map_or(0, |d| d.as_nanos());
    // Lets a browser check that the rest it asks for belongs to the same file
    let etag = format!("\"{:x}-{:x}\"", size, modified);
    let same_file = request.if_range.as_ref().is_none_or(|tag| *tag == etag);
    let range = parse_range(request.range.as_deref().filter(|_| same_file), size);
    let (status, start, end, content_range) = match range {
        ByteRange::Whole => ("200 OK", 0, size, String::new()),
        ByteRange::Part(first, last) => {
            ("206 Partial Content", first, last + 1, format!("Content-Range: bytes {first}-{last}/{size}\r\n"))
        }
        ByteRange::Unsatisfiable => {
            let header = format!("Accept-Ranges: bytes\r\nContent-Range: bytes */{}\r\n", size);
            return respond(stream, request, "416 Range Not Satisfiable", TEXT, &header, "").await;
        }
    };
    // The player on the page: a browser only plays what has an audio type
    let inline = request.has("inline=1");
    let filename = &session.files[idx].filename;
    let (kind, content_type) = if inline { ("inline", audio_type(filename)) } else { ("attachment", "application/octet-stream") };
    let head = format!(
        "HTTP/1.1 {status}\r\nContent-Type: {content_type}\r\nContent-Disposition: {}\r\nAccept-Ranges: bytes\r\nETag: {etag}\r\n{content_range}Content-Length: {}\r\nConnection: close\r\n\r\n",
        content_disposition(kind, filename),
        end - start
    );
    write_all(stream, head.as_bytes()).await?;
    if request.is_head {
        return stream.shutdown().await;
    }

    file.seek(std::io::SeekFrom::Start(start)).await?;
    let mut buffer = vec![0u8; 64 * 1024];
    let mut position = start;
    while position < end {
        let want = buffer.len().min((end - position) as usize);
        let n = file.read(&mut buffer[..want]).await?;
        if n == 0 {
            break;
        }
        write_all(stream, &buffer[..n]).await?;
        position += n as u64;
        // Listening is not saving
        if !inline {
            session.add_sent(idx, start, position, size);
        }
    }
    if size == 0 && !inline {
        session.add_sent(idx, 0, 0, 0);
    }
    stream.shutdown().await
}

// The ZIP is made while it is sent. Nothing is compressed (audio does not shrink) and there is no
// temporary file. Each file is read twice: the checksum goes before the data, because some
// unpackers on Android refuse stored files that carry it behind.

/// Sizes and places from here on need the 64-bit fields of ZIP64.
const ZIP64_FROM: u64 = u32::MAX as u64;
/// UTF-8 names
const ZIP_FLAGS: u16 = 0x0800;

struct ZipEntry {
    idx: usize,
    name: String,
    size: u64,
    offset: u64,
    /// MS-DOS time and date
    modified: (u16, u16),
}

const CRC_TABLE: [u32; 256] = {
    let mut table = [0u32; 256];
    let mut i = 0;
    while i < 256 {
        let mut c = i as u32;
        let mut bit = 0;
        while bit < 8 {
            c = if c & 1 == 1 { 0xEDB8_8320 ^ (c >> 1) } else { c >> 1 };
            bit += 1;
        }
        table[i] = c;
        i += 1;
    }
    table
};

/// Starts with `u32::MAX`; the checksum is the inverse of the last value.
fn crc_add(crc: u32, bytes: &[u8]) -> u32 {
    bytes.iter().fold(crc, |c, b| CRC_TABLE[((c ^ *b as u32) & 0xFF) as usize] ^ (c >> 8))
}

/// UTC, as far as the format goes: it starts in 1980.
fn dos_time(time: SystemTime) -> (u16, u16) {
    let secs = time.duration_since(SystemTime::UNIX_EPOCH).map_or(0, |d| d.as_secs());
    // Days since 1970 to a calendar date (Howard Hinnant, "civil_from_days")
    let z = (secs / 86_400) as i64 + 719_468;
    let era = z / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    if !(1980..=2107).contains(&year) {
        return (0, 0x21);
    }
    let time = ((secs % 86_400 / 3600) << 11) | ((secs % 3600 / 60) << 5) | (secs % 60 / 2);
    (time as u16, (((year - 1980) << 9) | (month << 5) | day) as u16)
}

/// Two files of the same name from two folders would overwrite each other on the phone.
fn unique_name(name: &str, taken: &mut HashSet<String>) -> String {
    let (stem, ext) = match name.rfind('.') {
        Some(dot) if dot > 0 => name.split_at(dot),
        _ => (name, ""),
    };
    let mut candidate = name.to_string();
    let mut n = 1;
    while !taken.insert(candidate.to_lowercase()) {
        n += 1;
        candidate = format!("{stem} ({n}){ext}");
    }
    candidate
}

fn put16(out: &mut Vec<u8>, value: u16) {
    out.extend_from_slice(&value.to_le_bytes());
}

fn put32(out: &mut Vec<u8>, value: u32) {
    out.extend_from_slice(&value.to_le_bytes());
}

fn put64(out: &mut Vec<u8>, value: u64) {
    out.extend_from_slice(&value.to_le_bytes());
}

/// A value that does not fit is all ones, and the real one is in the ZIP64 part.
fn capped(value: u64) -> u32 {
    value.min(ZIP64_FROM) as u32
}

/// The fields that the local and the central header share.
fn zip_fields(out: &mut Vec<u8>, entry: &ZipEntry, crc: u32, version: u16, extra_len: usize) {
    for value in [version, ZIP_FLAGS, 0, entry.modified.0, entry.modified.1] {
        put16(out, value);
    }
    put32(out, crc);
    put32(out, capped(entry.size));
    put32(out, capped(entry.size));
    put16(out, entry.name.len() as u16);
    put16(out, extra_len as u16);
}

fn local_header(entry: &ZipEntry, crc: u32) -> Vec<u8> {
    let large = entry.size >= ZIP64_FROM;
    let mut out = Vec::new();
    put32(&mut out, 0x0403_4b50);
    zip_fields(&mut out, entry, crc, if large { 45 } else { 20 }, if large { 20 } else { 0 });
    out.extend_from_slice(entry.name.as_bytes());
    if large {
        put16(&mut out, 1);
        put16(&mut out, 16);
        put64(&mut out, entry.size);
        put64(&mut out, entry.size);
    }
    out
}

fn central_header(entry: &ZipEntry, crc: u32) -> Vec<u8> {
    let mut extra = Vec::new();
    if entry.size >= ZIP64_FROM {
        put64(&mut extra, entry.size);
        put64(&mut extra, entry.size);
    }
    if entry.offset >= ZIP64_FROM {
        put64(&mut extra, entry.offset);
    }
    let version = if extra.is_empty() { 20 } else { 45 };
    let mut out = Vec::new();
    put32(&mut out, 0x0201_4b50);
    put16(&mut out, version);
    zip_fields(&mut out, entry, crc, version, if extra.is_empty() { 0 } else { extra.len() + 4 });
    // Comment length, disk, internal and external attributes
    for value in [0, 0, 0] {
        put16(&mut out, value);
    }
    put32(&mut out, 0);
    put32(&mut out, capped(entry.offset));
    out.extend_from_slice(entry.name.as_bytes());
    if !extra.is_empty() {
        put16(&mut out, 1);
        put16(&mut out, extra.len() as u16);
        out.extend_from_slice(&extra);
    }
    out
}

fn zip_end(count: usize, directory_start: u64, directory_size: u64) -> Vec<u8> {
    let mut out = Vec::new();
    if count >= u16::MAX as usize || directory_start >= ZIP64_FROM || directory_size >= ZIP64_FROM {
        put32(&mut out, 0x0606_4b50);
        put64(&mut out, 44);
        put16(&mut out, 45);
        put16(&mut out, 45);
        put32(&mut out, 0);
        put32(&mut out, 0);
        put64(&mut out, count as u64);
        put64(&mut out, count as u64);
        put64(&mut out, directory_size);
        put64(&mut out, directory_start);
        // Where the record above is
        put32(&mut out, 0x0706_4b50);
        put32(&mut out, 0);
        put64(&mut out, directory_start + directory_size);
        put32(&mut out, 1);
    }
    let count = count.min(u16::MAX as usize) as u16;
    put32(&mut out, 0x0605_4b50);
    put16(&mut out, 0);
    put16(&mut out, 0);
    put16(&mut out, count);
    put16(&mut out, count);
    put32(&mut out, capped(directory_size));
    put32(&mut out, capped(directory_start));
    put16(&mut out, 0);
    out
}

/// Reads exactly `size` bytes, sends them when there is a `stream`, and returns their checksum.
async fn pass_file(path: &Path, size: u64, mut stream: Option<&mut TcpStream>) -> std::io::Result<u32> {
    let mut file = tokio::fs::File::open(path).await?;
    let mut buffer = vec![0u8; 64 * 1024];
    let mut crc = u32::MAX;
    let mut left = size;
    while left > 0 {
        let want = buffer.len().min(usize::try_from(left).unwrap_or(usize::MAX));
        let n = file.read(&mut buffer[..want]).await?;
        if n == 0 {
            return Err(std::io::ErrorKind::UnexpectedEof.into());
        }
        crc = crc_add(crc, &buffer[..n]);
        if let Some(stream) = stream.as_deref_mut() {
            write_all(stream, &buffer[..n]).await?;
        }
        left -= n as u64;
    }
    Ok(!crc)
}

/// Every file of the session in one download.
async fn send_zip(stream: &mut TcpStream, request: &Request, session: &Session) -> std::io::Result<()> {
    let mut taken = HashSet::new();
    let mut entries = Vec::new();
    let mut offset = 0;
    for (idx, file) in session.files.iter().enumerate() {
        // A file deleted since Beam was opened is left out
        let Some(meta) = tokio::fs::metadata(&file.path).await.ok().filter(|m| m.is_file()) else { continue };
        let entry = ZipEntry {
            idx,
            name: unique_name(&file.filename, &mut taken),
            size: meta.len(),
            offset,
            modified: dos_time(meta.modified().unwrap_or(SystemTime::UNIX_EPOCH)),
        };
        offset += local_header(&entry, 0).len() as u64 + entry.size;
        entries.push(entry);
    }
    if entries.is_empty() {
        return respond(stream, request, "404 Not Found", TEXT, "", "File not found").await;
    }
    // The length is known before anything is read, so the phone can show the progress
    let directory_size: u64 = entries.iter().map(|e| central_header(e, 0).len() as u64).sum();
    let length = offset + directory_size + zip_end(entries.len(), offset, directory_size).len() as u64;
    let head = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: application/zip\r\nContent-Disposition: {}\r\nCache-Control: no-store\r\nContent-Length: {length}\r\nConnection: close\r\n\r\n",
        content_disposition("attachment", "Phazmo Beam.zip")
    );
    write_all(stream, head.as_bytes()).await?;
    if request.is_head {
        return stream.shutdown().await;
    }

    let mut directory = Vec::new();
    for entry in &entries {
        let path = &session.files[entry.idx].path;
        let crc = pass_file(path, entry.size, None).await?;
        write_all(stream, &local_header(entry, crc)).await?;
        if pass_file(path, entry.size, Some(&mut *stream)).await? != crc {
            // Changed in between: a broken download is better than a damaged track
            return Err(std::io::ErrorKind::InvalidData.into());
        }
        directory.extend(central_header(entry, crc));
    }
    directory.extend(zip_end(entries.len(), offset, directory_size));
    write_all(stream, &directory).await?;
    // Without its end the ZIP cannot be opened, so only now are the tracks on the phone
    for entry in &entries {
        session.add_sent(entry.idx, 0, entry.size, entry.size);
    }
    stream.shutdown().await
}

const PAGE_STYLE: &str = "body{margin:0;background:#0d0c10;color:#f4f2ef;font-family:system-ui,-apple-system,sans-serif;padding:20px;}h1{font-size:20px;margin:0 0 6px;color:#e78a53;}p{margin:0 0 18px;color:#9a96a0;font-size:13px;}.row{display:flex;justify-content:space-between;align-items:center;gap:12px;padding:13px 14px;margin-bottom:8px;border-radius:12px;background:#16151c;border:1px solid rgba(255,255,255,.08);color:#f4f2ef;text-decoration:none;}.row:active{background:#221d1a;border-color:#e78a53;}.track{margin-bottom:14px;}.track .row{margin-bottom:6px;}audio{display:block;width:100%;height:40px;}.all{display:block;text-align:center;padding:13px 14px;margin-bottom:16px;border-radius:12px;background:#e78a53;color:#121116;font-weight:700;text-decoration:none;}.name{font-size:14px;font-weight:600;word-break:break-word;}.sz{font-family:monospace;font-size:12px;color:#e78a53;white-space:nowrap;}form{display:flex;gap:8px;max-width:320px;}input{flex:1;min-width:0;padding:12px 14px;border-radius:12px;border:1px solid rgba(255,255,255,.14);background:#16151c;color:#f4f2ef;font:600 18px monospace;letter-spacing:4px;}button{padding:12px 20px;border:0;border-radius:12px;background:#e78a53;color:#121116;font-size:15px;font-weight:700;}";

fn page(content: &str) -> String {
    format!(
        r#"<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Phazmo Beam</title><style>{PAGE_STYLE}</style></head><body><h1>Phazmo Beam</h1>{content}</body></html>"#
    )
}

fn pin_page(error: &str) -> String {
    let text = if error.is_empty() { "Enter the PIN shown in Phazmo on your PC." } else { error };
    page(&format!(
        r#"<p>{text}</p><form method="get" action="/"><input name="token" aria-label="PIN" inputmode="numeric" pattern="[0-9]{{6}}" maxlength="6" autocomplete="off" required autofocus><button>Open</button></form>"#
    ))
}

/// Only one player at a time.
const PLAYER_SCRIPT: &str = "<script>document.addEventListener('play',e=>{for(const a of document.querySelectorAll('audio'))if(a!==e.target)a.pause()},true)</script>";

fn size_text(bytes: u64) -> String {
    let mb = bytes as f64 / 1_048_576.0;
    if mb >= 1024.0 { format!("{:.2} GB", mb / 1024.0) } else { format!("{mb:.1} MB") }
}

fn list_page(session: &Session) -> String {
    let pin = &session.pin;
    let mut rows = String::new();
    for (i, f) in session.files.iter().enumerate() {
        rows.push_str(&format!(
            "<div class='track'><a class='row' href='/file/{i}?token={pin}' download><span class='name'>{}</span><span class='sz'>{} ↓</span></a><audio controls preload='none' src='/file/{i}?token={pin}&amp;inline=1'></audio></div>",
            html_escape(&f.filename),
            size_text(f.size_bytes)
        ));
    }
    let count = session.files.len();
    let total = size_text(session.files.iter().map(|f| f.size_bytes).sum());
    page(&format!(
        "<p>{count} {} ready over local Wi-Fi. Tap a track to save it, or play it here.</p><a class='all' href='/all.zip?token={pin}' download>Download all (.zip) · {total}</a>{rows}{PLAYER_SCRIPT}",
        if count == 1 { "track" } else { "tracks" }
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use reqwest::{Client, Response};

    const NAME: &str = "Żółć \"live\" 100%.mp3";

    struct Beam {
        base: String,
        session: Arc<Session>,
        _dir: tempfile::TempDir,
    }

    impl Beam {
        async fn new() -> Self {
            let dir = tempfile::tempdir().unwrap();
            let mut files = Vec::new();
            for (i, (name, size)) in [(NAME, 200_000usize), ("empty.wav", 0)].into_iter().enumerate() {
                let path = dir.path().join(i.to_string());
                std::fs::write(&path, content(size)).unwrap();
                files.push(BeamFile { filename: name.into(), path, size_bytes: size as u64 });
            }
            let (port, session) = serve(files).await.unwrap();
            Self { base: format!("http://127.0.0.1:{port}"), session, _dir: dir }
        }

        async fn get(&self, path: &str, headers: &[(&str, &str)]) -> Response {
            let mut request = Client::new().get(format!("{}{}", self.base, path));
            for (name, value) in headers {
                request = request.header(*name, *value);
            }
            request.send().await.unwrap()
        }

        fn file(&self, idx: usize) -> String {
            format!("/file/{idx}?token={}", self.session.pin)
        }
    }

    fn content(size: usize) -> Vec<u8> {
        (0..size).map(|i| (i % 251) as u8).collect()
    }

    fn header(res: &Response, name: &str) -> String {
        res.headers().get(name).map(|v| v.to_str().unwrap().to_string()).unwrap_or_default()
    }

    #[test]
    fn file_names_are_safe_in_the_header() {
        let value = content_disposition("attachment", "Żółć\r\nX: 1\" ąę.mp3");
        assert!(value.is_ascii() && !value.contains('\r') && !value.contains('\n'));
        assert_eq!(value, "attachment; filename=\"Zolc__X: 1_ ae.mp3\"; filename*=UTF-8''%C5%BB%C3%B3%C5%82%C4%87%0D%0AX%3A%201%22%20%C4%85%C4%99.mp3");
    }

    #[test]
    fn qr_code_is_dark_on_light() {
        let svg = qr_svg("http://192.168.1.2:5000/?token=123456");
        assert!(svg.contains("<rect x=\"0\" y=\"0\"") && svg.contains("fill=\"#f4f2ef\""));
        assert!(svg.contains("fill=\"#121116\""));
        assert!(svg.find("#f4f2ef") < svg.find("#121116"), "the background comes first");
    }

    #[tokio::test]
    async fn download_can_be_resumed() {
        let beam = Beam::new().await;
        let full = beam.get(&beam.file(0), &[]).await;
        assert_eq!(full.status(), 200);
        assert_eq!(header(&full, "accept-ranges"), "bytes");
        assert!(header(&full, "content-disposition").ends_with("filename*=UTF-8''%C5%BB%C3%B3%C5%82%C4%87%20%22live%22%20100%25.mp3"));
        let etag = header(&full, "etag");
        assert_eq!(full.bytes().await.unwrap(), content(200_000));

        let rest = beam.get(&beam.file(0), &[("Range", "bytes=150000-"), ("If-Range", etag.as_str())]).await;
        assert_eq!(rest.status(), 206);
        assert_eq!(header(&rest, "content-range"), "bytes 150000-199999/200000");
        assert_eq!(header(&rest, "content-length"), "50000");
        assert_eq!(rest.bytes().await.unwrap(), content(200_000)[150_000..]);

        // Another version of the file: start again instead of joining two halves
        let changed = beam.get(&beam.file(0), &[("Range", "bytes=150000-"), ("If-Range", "\"old\"")]).await;
        assert_eq!((changed.status().as_u16(), header(&changed, "content-length")), (200, "200000".into()));

        let past_end = beam.get(&beam.file(0), &[("Range", "bytes=200000-")]).await;
        assert_eq!((past_end.status().as_u16(), header(&past_end, "content-range")), (416, "bytes */200000".into()));
    }

    #[tokio::test]
    async fn status_counts_only_complete_files() {
        let beam = Beam::new().await;
        assert_eq!(beam.session.status(), BeamStatus { connected: false, sent: 0, total: 2, locked: false });

        beam.get(&beam.file(0), &[("Range", "bytes=-10")]).await.bytes().await.unwrap();
        beam.get(&beam.file(0), &[("Range", "bytes=0-99999")]).await.bytes().await.unwrap();
        assert_eq!(beam.session.status(), BeamStatus { connected: true, sent: 0, total: 2, locked: false });
        beam.get(&beam.file(0), &[("Range", "bytes=100000-")]).await.bytes().await.unwrap();
        assert_eq!(beam.session.status().sent, 1);

        beam.get(&beam.file(1), &[]).await.bytes().await.unwrap();
        beam.get(&beam.file(1), &[]).await.bytes().await.unwrap();
        assert_eq!(beam.session.status().sent, 2);
    }

    #[tokio::test]
    async fn pin_can_be_typed_on_the_page() {
        let beam = Beam::new().await;
        let form = beam.get("/", &[]).await;
        assert_eq!(form.status(), 200);
        let form = form.text().await.unwrap();
        assert!(form.contains("name=\"token\"") && !form.contains("/file/"), "the list stays hidden");

        let list = beam.get(&format!("/?token={}", beam.session.pin), &[]).await.text().await.unwrap();
        assert!(list.contains("/file/0?token=") && list.contains("Żółć &quot;live&quot; 100%.mp3"));

        let manifest = beam.get(&format!("/api/manifest?token={}", beam.session.pin), &[]).await;
        let manifest: serde_json::Value = serde_json::from_str(&manifest.text().await.unwrap()).unwrap();
        assert_eq!((manifest["count"].as_u64(), manifest["files"][0]["filename"].as_str()), (Some(2), Some(NAME)));
        assert_eq!(manifest["files"][0]["downloadPath"].as_str(), Some(beam.file(0).as_str()));
        assert_eq!(beam.get(&format!("/file/9?token={}", beam.session.pin), &[]).await.status(), 404);
    }

    #[tokio::test]
    async fn a_new_session_closes_the_old_one() {
        let (first, second) = (Beam::new().await, Beam::new().await);
        let state = BeamServerState::default();
        // Two starts at the same time: both sessions exist before the first one is stored
        state.replace(Some(first.session.clone())).await;
        state.replace(Some(second.session.clone())).await;
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        assert!(Client::new().get(&first.base).send().await.is_err(), "nobody could close it any more");
        assert_eq!(second.get("/", &[]).await.status(), 200);
    }

    #[tokio::test]
    async fn idle_connections_are_limited() {
        let beam = Beam::new().await;
        let address = beam.base.trim_start_matches("http://").to_string();
        let mut idle = Vec::new();
        for _ in 0..MAX_CONNECTIONS {
            idle.push(TcpStream::connect(&address).await.unwrap());
        }
        tokio::time::sleep(std::time::Duration::from_millis(200)).await;
        assert!(Client::new().get(&beam.base).send().await.is_err());
        drop(idle);
        tokio::time::sleep(std::time::Duration::from_millis(200)).await;
        assert_eq!(beam.get("/", &[]).await.status(), 200);
    }

    #[tokio::test]
    async fn a_wrong_pin_is_not_a_connected_phone() {
        let beam = Beam::new().await;
        for path in ["/", "/?token=000000", "/api/manifest", "/file/0?token=000000", "/all.zip?token=000000"] {
            beam.get(path, &[]).await.bytes().await.unwrap();
        }
        assert!(!beam.session.status().connected);
        let manifest = beam.get(&format!("/api/manifest?token={}", beam.session.pin), &[]).await;
        assert_eq!(header(&manifest, "access-control-allow-origin"), "", "no web page may read the list");
        assert!(beam.session.status().connected);
    }

    #[tokio::test]
    async fn a_track_can_be_played_in_the_browser() {
        let beam = Beam::new().await;
        let url = format!("{}&inline=1", beam.file(0));
        let part = beam.get(&url, &[("Range", "bytes=0-1")]).await;
        assert_eq!(part.status(), 206, "Safari asks for two bytes first");
        assert!(header(&part, "content-disposition").starts_with("inline; "));
        assert_eq!(header(&part, "content-type"), "audio/mpeg");
        beam.get(&url, &[]).await.bytes().await.unwrap();
        assert_eq!(beam.session.status().sent, 0, "listening is not saving");

        let saved = beam.get(&beam.file(0), &[]).await;
        assert!(header(&saved, "content-disposition").starts_with("attachment; "));
        assert_eq!(header(&saved, "content-type"), "application/octet-stream");

        let list = beam.get(&format!("/?token={}", beam.session.pin), &[]).await.text().await.unwrap();
        assert!(list.contains("&amp;inline=1'></audio>") && list.contains("Download all (.zip) · 0.2 MB"));
    }

    #[tokio::test]
    async fn everything_comes_as_one_zip() {
        use std::io::Read;
        let beam = Beam::new().await;
        assert_eq!(beam.get("/all.zip", &[]).await.status(), 403);
        let res = beam.get(&format!("/all.zip?token={}", beam.session.pin), &[]).await;
        assert_eq!(res.status(), 200);
        assert_eq!(header(&res, "content-type"), "application/zip");
        assert!(header(&res, "content-disposition").starts_with("attachment; filename=\"Phazmo Beam.zip\""));
        let length: usize = header(&res, "content-length").parse().unwrap();
        let body = res.bytes().await.unwrap();
        assert_eq!((body.len(), &body[..4]), (length, &b"PK\x03\x04"[..]));

        let mut zip = zip::ZipArchive::new(std::io::Cursor::new(body.to_vec())).unwrap();
        assert_eq!(zip.len(), 2);
        for (i, (name, size)) in [(NAME, 200_000), ("empty.wav", 0)].into_iter().enumerate() {
            let mut entry = zip.by_index(i).unwrap();
            assert_eq!((entry.name(), entry.compression()), (name, zip::CompressionMethod::Stored));
            let mut data = Vec::new();
            entry.read_to_end(&mut data).unwrap(); // checks the CRC
            assert_eq!(data, content(size));
        }
        assert_eq!(beam.session.status().sent, 2);
    }

    #[test]
    fn zip_names_and_dates() {
        let mut taken = HashSet::new();
        let names = ["a.mp3", "A.mp3", "a.mp3", "b"].map(|n| unique_name(n, &mut taken));
        assert_eq!(names, ["a.mp3", "A (2).mp3", "a (3).mp3", "b"]);
        assert_eq!(!crc_add(u32::MAX, b"123456789"), 0xCBF4_3926);
        // 2026-12-29 13:45:30 UTC
        let time = SystemTime::UNIX_EPOCH + Duration::from_secs(1_798_551_930);
        assert_eq!(dos_time(time), ((13 << 11) | (45 << 5) | 15, (46 << 9) | (12 << 5) | 29));
        assert_eq!(dos_time(SystemTime::UNIX_EPOCH), (0, 0x21));
    }

    /// Places past 4 GB, without writing 4 GB.
    #[test]
    fn a_large_zip_gets_the_64_bit_records() {
        let entry = ZipEntry { idx: 0, name: "a".into(), size: 10, offset: ZIP64_FROM + 5, modified: (0, 0x21) };
        let central = central_header(&entry, 0);
        assert_eq!(central.len(), 46 + 1 + 12);
        assert_eq!(central[central.len() - 8..], (ZIP64_FROM + 5).to_le_bytes());
        let end = zip_end(1, ZIP64_FROM + 100, central.len() as u64);
        assert_eq!((end.len(), &end[..4], &end[56..60]), (56 + 20 + 22, &b"PK\x06\x06"[..], &b"PK\x06\x07"[..]));
    }

    #[tokio::test]
    async fn closing_beam_stops_a_running_download() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("set.wav");
        // Far more than the network buffers hold
        let size = 64 * 1024 * 1024;
        std::fs::File::create(&path).unwrap().set_len(size).unwrap();
        let file = BeamFile { filename: "set.wav".into(), path, size_bytes: size };

        for url in ["file/0", "all.zip"] {
            let (port, session) = serve(vec![file.clone()]).await.unwrap();
            let state = BeamServerState::default();
            state.replace(Some(session.clone())).await;
            let url = format!("http://127.0.0.1:{port}/{url}?token={}", session.pin);
            let mut res = Client::new().get(&url).send().await.unwrap();
            assert!(res.chunk().await.unwrap().is_some());
            state.stop().await;
            let rest = async {
                while res.chunk().await?.is_some() {}
                Ok::<_, reqwest::Error>(())
            };
            let rest = tokio::time::timeout(Duration::from_secs(10), rest).await.expect("the connection is closed");
            assert!(rest.is_err(), "{url}: the file was not sent to its end");
            assert_eq!(session.status().sent, 0);
        }
    }

    #[tokio::test]
    async fn too_many_wrong_pins_close_beam() {
        let beam = Beam::new().await;
        // Visits without a PIN never count
        for _ in 0..MAX_WRONG_PINS + 5 {
            assert_eq!(beam.get("/", &[]).await.status(), 200);
            assert_eq!(beam.get("/api/manifest", &[]).await.status(), 403);
        }
        for _ in 1..MAX_WRONG_PINS {
            assert_eq!(beam.get("/api/manifest?token=000000", &[]).await.status(), 403);
        }
        assert_eq!(beam.get(&format!("/api/manifest?token={}", beam.session.pin), &[]).await.status(), 200);
        assert!(!beam.session.status().locked);

        assert_eq!(beam.get("/?token=000000", &[]).await.status(), 403);
        assert!(beam.session.status().locked);
        assert!(matches!(beam.session.check(Some(&beam.session.pin)), Access::Locked), "the right PIN no longer works");
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        assert!(Client::new().get(&beam.base).send().await.is_err(), "the port is closed");
    }
}
