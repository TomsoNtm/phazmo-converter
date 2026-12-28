use crate::lan;
use serde::Serialize;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex as StdMutex, MutexGuard};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncSeekExt, AsyncWriteExt, BufReader};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{watch, Mutex};
use unicode_normalization::UnicodeNormalization;

/// Guessing a 6-digit PIN needs far more tries than anyone mistypes.
const MAX_WRONG_PINS: u32 = 20;
const MAX_REQUEST_HEAD: u64 = 16 * 1024;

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

pub struct BeamServerState {
    session: Mutex<Option<Arc<Session>>>,
}

impl BeamServerState {
    pub fn new() -> Self {
        Self {
            session: Mutex::new(None),
        }
    }

    pub async fn stop(&self) {
        if let Some(session) = self.session.lock().await.take() {
            let _ = session.shutdown.send(true);
        }
    }

    /// None when Beam is not running.
    pub async fn status(&self) -> Option<BeamStatus> {
        self.session.lock().await.as_ref().map(|s| s.status())
    }

    pub async fn start(&self, paths: Vec<String>) -> Result<BeamSessionInfo, String> {
        self.stop().await;

        let mut files = Vec::new();
        for raw in paths {
            let p = PathBuf::from(&raw);
            if let Ok(meta) = std::fs::metadata(&p) {
                if meta.is_file() {
                    let fname = p
                        .file_name()
                        .and_then(|n| n.to_str())
                        .unwrap_or("track.mp3")
                        .to_string();
                    files.push(BeamFile {
                        filename: fname,
                        path: p,
                        size_bytes: meta.len(),
                    });
                }
            }
        }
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
        *self.session.lock().await = Some(session);
        Ok(info)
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
    tokio::spawn(async move {
        loop {
            tokio::select! {
                _ = rx.changed() => {
                    if *rx.borrow() {
                        break;
                    }
                }
                accept_res = listener.accept() => {
                    let Ok((stream, _)) = accept_res else { continue };
                    let session = session_task.clone();
                    tokio::spawn(async move {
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
fn content_disposition(name: &str) -> String {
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
    format!("attachment; filename=\"{plain}\"; filename*=UTF-8''{encoded}")
}

#[derive(Debug, PartialEq)]
enum ByteRange {
    Whole,
    /// First byte and the one after the last.
    Part(u64, u64),
    OutOfFile,
}

/// Only single ranges; anything unusual gets the whole file, as the standard allows.
fn parse_range(header: Option<&str>, size: u64) -> ByteRange {
    let digits = |s: &str| s.bytes().all(|b| b.is_ascii_digit()).then(|| s.parse::<u64>().ok()).flatten();
    let Some((first, last)) = header
        .and_then(|h| h.trim().split_once('='))
        .filter(|(unit, _)| unit.trim().eq_ignore_ascii_case("bytes"))
        .and_then(|(_, spec)| spec.trim().split_once('-'))
    else {
        return ByteRange::Whole;
    };
    let (first, last) = (first.trim(), last.trim());
    let (start, end) = match (digits(first), digits(last)) {
        (Some(start), None) if last.is_empty() => (start, size),
        (Some(start), Some(last)) if start <= last => (start, last.saturating_add(1).min(size)),
        (None, Some(count)) if first.is_empty() => (if count == 0 { size } else { size.saturating_sub(count) }, size),
        _ => return ByteRange::Whole,
    };
    if start >= size {
        ByteRange::OutOfFile
    } else {
        ByteRange::Part(start, end)
    }
}

struct Request {
    path: String,
    query: String,
    is_head: bool,
    range: Option<String>,
    if_range: Option<String>,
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
    stream.write_all(head.as_bytes()).await?;
    if !request.is_head {
        stream.write_all(body.as_bytes()).await?;
    }
    stream.shutdown().await
}

const HTML: &str = "text/html; charset=utf-8";
const TEXT: &str = "text/plain; charset=utf-8";

async fn handle_beam_conn(mut stream: TcpStream, session: Arc<Session>) -> std::io::Result<()> {
    let Some(request) = read_request(&mut stream).await else { return Ok(()) };
    session.connected.store(true, Ordering::Relaxed);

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
        let cors = "Access-Control-Allow-Origin: *\r\n";
        return respond(&mut stream, &request, "200 OK", "application/json; charset=utf-8", cors, &body).await;
    }

    if let Some(id) = request.path.strip_prefix("/file/") {
        if let Some(idx) = id.parse::<usize>().ok().filter(|i| *i < session.files.len()) {
            if let Ok(file) = tokio::fs::File::open(&session.files[idx].path).await {
                return send_file(&mut stream, &request, &session, idx, file).await;
            }
        }
        return respond(&mut stream, &request, "404 Not Found", TEXT, "", "File not found").await;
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
        ByteRange::Part(start, end) => {
            ("206 Partial Content", start, end, format!("Content-Range: bytes {}-{}/{}\r\n", start, end - 1, size))
        }
        ByteRange::OutOfFile => {
            let header = format!("Accept-Ranges: bytes\r\nContent-Range: bytes */{}\r\n", size);
            return respond(stream, request, "416 Range Not Satisfiable", TEXT, &header, "").await;
        }
    };
    let head = format!(
        "HTTP/1.1 {status}\r\nContent-Type: application/octet-stream\r\nContent-Disposition: {}\r\nAccept-Ranges: bytes\r\nETag: {etag}\r\n{content_range}Content-Length: {}\r\nConnection: close\r\n\r\n",
        content_disposition(&session.files[idx].filename),
        end - start
    );
    stream.write_all(head.as_bytes()).await?;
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
        stream.write_all(&buffer[..n]).await?;
        position += n as u64;
        session.add_sent(idx, start, position, size);
    }
    if size == 0 {
        session.add_sent(idx, 0, 0, 0);
    }
    stream.shutdown().await
}

const PAGE_STYLE: &str = "body{margin:0;background:#0d0c10;color:#f4f2ef;font-family:system-ui,-apple-system,sans-serif;padding:20px;}h1{font-size:20px;margin:0 0 6px;color:#e78a53;}p{margin:0 0 18px;color:#9a96a0;font-size:13px;}.row{display:flex;justify-content:space-between;align-items:center;gap:12px;padding:13px 14px;margin-bottom:8px;border-radius:12px;background:#16151c;border:1px solid rgba(255,255,255,.08);color:#f4f2ef;text-decoration:none;}.row:active{background:#221d1a;border-color:#e78a53;}.name{font-size:14px;font-weight:600;word-break:break-word;}.sz{font-family:monospace;font-size:12px;color:#e78a53;white-space:nowrap;}form{display:flex;gap:8px;max-width:320px;}input{flex:1;min-width:0;padding:12px 14px;border-radius:12px;border:1px solid rgba(255,255,255,.14);background:#16151c;color:#f4f2ef;font:600 18px monospace;letter-spacing:4px;}button{padding:12px 20px;border:0;border-radius:12px;background:#e78a53;color:#121116;font-size:15px;font-weight:700;}";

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

fn list_page(session: &Session) -> String {
    let mut rows = String::new();
    for (i, f) in session.files.iter().enumerate() {
        let mb = f.size_bytes as f64 / 1_048_576.0;
        rows.push_str(&format!(
            "<a class='row' href='/file/{}?token={}' download><span class='name'>{}</span><span class='sz'>{:.1} MB ↓</span></a>",
            i,
            session.pin,
            html_escape(&f.filename),
            mb
        ));
    }
    let count = session.files.len();
    page(&format!(
        "<p>{} {} ready over local Wi-Fi. Tap any track to save.</p>{}",
        count,
        if count == 1 { "track" } else { "tracks" },
        rows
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
    fn range_header_is_checked_against_the_file() {
        use ByteRange::*;
        for (range, wanted) in [
            ("bytes=0-", Part(0, 100)),
            ("bytes=40-", Part(40, 100)),
            ("bytes=40-49", Part(40, 50)),
            ("bytes=40-9999", Part(40, 100)),
            ("bytes=-10", Part(90, 100)),
            ("bytes=-500", Part(0, 100)),
            ("bytes=99-", Part(99, 100)),
            ("bytes=100-", OutOfFile),
            ("bytes=-0", OutOfFile),
            ("bytes=50-40", Whole),
            ("bytes=0-1,5-6", Whole),
            ("bytes=99999999999999999999999-", Whole),
            ("bytes=+5-", Whole),
            ("bytes=-", Whole),
            ("items=5-", Whole),
        ] {
            assert_eq!(parse_range(Some(range), 100), wanted, "{range}");
        }
        assert_eq!(parse_range(None, 100), Whole);
        assert_eq!(parse_range(Some("bytes=0-"), 0), OutOfFile);
    }

    #[test]
    fn file_names_are_safe_in_the_header() {
        let value = content_disposition("Żółć\r\nX: 1\" ąę.mp3");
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
