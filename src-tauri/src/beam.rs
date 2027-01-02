use crate::lan;
use crate::local_media::{parse_range, ByteRange};
use crate::lyrics_store::LyricsStore;
use crate::report;
use crate::storage::{config::app_config_dir, json_file};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeSet, HashMap, HashSet};
use std::future::Future;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex as StdMutex, MutexGuard};
use std::time::{Duration, Instant, SystemTime};
use tauri::{AppHandle, Emitter};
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
/// Longest address the phone may send to the PC, in bytes.
const MAX_LINK_BYTES: usize = 2048;
/// The same with the JSON around it, even when every byte is escaped.
const MAX_LINK_BODY: usize = 2 * MAX_LINK_BYTES + 64;
/// A body up to here is read to its end, or closing the connection would lose the answer that says why.
const MAX_DRAINED_BODY: u64 = 64 * 1024;
/// A phone that asked for nothing for so long has probably left.
const PHONE_GONE_AFTER: Duration = Duration::from_secs(45);
/// Tauri event with a link from the phone.
const INCOMING_URL_EVENT: &str = "beam-incoming-url";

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
    /// The phone asked for something a moment ago, or gets something right now.
    pub connected: bool,
    /// A file or the ZIP is on its way right now.
    pub sending: bool,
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
    /// What "only new" remembers
    key: String,
}

impl BeamFile {
    /// `None` when there is no such file.
    fn new(path: String) -> Option<Self> {
        let path = PathBuf::from(path);
        let meta = std::fs::metadata(&path).ok().filter(|m| m.is_file())?;
        let filename = path.file_name().and_then(|n| n.to_str()).unwrap_or("track.mp3").to_string();
        let key = sent_key(&path, &meta);
        Some(Self { filename, path, size_bytes: meta.len(), key })
    }
}

fn modified_nanos(meta: &std::fs::Metadata) -> u128 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map_or(0, |d| d.as_nanos())
}

/// A track is the same one until its path, size or time of change differs.
fn sent_key(path: &Path, meta: &std::fs::Metadata) -> String {
    format!("{}|{}|{}", path.display(), meta.len(), modified_nanos(meta))
}

/// Every track that reached a phone, kept between runs for "only new".
struct SentHistory {
    path: PathBuf,
    keys: StdMutex<BTreeSet<String>>,
    writing: StdMutex<()>,
    is_unsaved: AtomicBool,
}

impl SentHistory {
    fn load(path: PathBuf) -> Self {
        let keys = json_file::load_json(&path).value().unwrap_or_default();
        Self { path, keys: StdMutex::new(keys), writing: StdMutex::new(()), is_unsaved: AtomicBool::new(false) }
    }

    fn contains(&self, key: &str) -> bool {
        lock(&self.keys).contains(key)
    }

    fn record(self: &Arc<Self>, keys: impl IntoIterator<Item = String>) {
        let mut added = false;
        {
            let mut known = lock(&self.keys);
            for key in keys {
                added |= known.insert(key);
            }
        }
        if !added {
            return;
        }
        self.is_unsaved.store(true, Ordering::Release);
        let history = self.clone();
        tokio::task::spawn_blocking(move || history.save_pending());
    }

    /// Returns when everything recorded so far is on the disk.
    fn save_pending(&self) {
        let _writing = lock(&self.writing);
        // Taken only now, so the last one to write has everything
        if self.is_unsaved.swap(false, Ordering::AcqRel) {
            let keys = lock(&self.keys).clone();
            // When it cannot be saved, the tracks only count as new again after a restart
            let _ = json_file::save_atomic(&self.path, &keys, false);
        }
    }
}

/// Where a link from the phone goes.
type LinkReceiver = Arc<dyn Fn(String) + Send + Sync>;

struct Session {
    files: Vec<BeamFile>,
    pin: String,
    wrong_pins: StdMutex<u32>,
    /// Last sign of a phone with the right PIN
    last_seen: StdMutex<Option<Instant>>,
    /// Downloads that run right now
    transfers: AtomicUsize,
    progress: StdMutex<Vec<Progress>>,
    shutdown: watch::Sender<bool>,
    history: Arc<SentHistory>,
    lyrics: LyricsStore,
    /// `None` when nothing on the PC takes links.
    receiver: Option<LinkReceiver>,
}

/// How much of a file was sent without gaps, possibly over several resumed downloads.
#[derive(Clone, Copy, Default)]
struct Progress {
    bytes: u64,
    done: bool,
}

/// Counts as a running download until it is dropped, also when the phone breaks it off.
struct Transfer<'a>(&'a Session);

impl Drop for Transfer<'_> {
    fn drop(&mut self) {
        // The time to be gone starts at the end of a long download, not at its start
        self.0.saw_phone();
        self.0.transfers.fetch_sub(1, Ordering::Relaxed);
    }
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

/// Takes equally long wherever the first difference is, so the time of an answer tells nothing about the PIN.
fn is_same_secret(given: &str, secret: &str) -> bool {
    let (given, secret) = (given.as_bytes(), secret.as_bytes());
    let differences = secret.iter().enumerate().fold(0u8, |sum, (i, byte)| sum | (byte ^ given.get(i).copied().unwrap_or(0)));
    std::hint::black_box(differences) == 0 && given.len() == secret.len()
}

impl Session {
    fn check(&self, token: Option<&str>) -> Access {
        let mut wrong = lock(&self.wrong_pins);
        if *wrong >= MAX_WRONG_PINS {
            return Access::Locked;
        }
        match token {
            None => Access::NoPin,
            Some(pin) if is_same_secret(pin, &self.pin) => Access::Granted,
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

    /// True only for the part that completes the file on the phone.
    fn add_sent(&self, idx: usize, start: u64, end: u64, size: u64) -> bool {
        let mut progress = lock(&self.progress);
        if start <= progress[idx].bytes {
            progress[idx].bytes = progress[idx].bytes.max(end);
        }
        let was_done = progress[idx].done;
        progress[idx].done |= progress[idx].bytes >= size;
        !was_done && progress[idx].done
    }

    fn transfer(&self) -> Transfer<'_> {
        self.transfers.fetch_add(1, Ordering::Relaxed);
        Transfer(self)
    }

    fn is_new(&self, idx: usize) -> bool {
        !self.history.contains(&self.files[idx].key)
    }

    fn saw_phone(&self) {
        *lock(&self.last_seen) = Some(Instant::now());
    }

    fn status(&self) -> BeamStatus {
        self.status_at(Instant::now())
    }

    fn status_at(&self, now: Instant) -> BeamStatus {
        let sending = self.transfers.load(Ordering::Relaxed) > 0;
        let is_here = lock(&self.last_seen).is_some_and(|seen| now.saturating_duration_since(seen) <= PHONE_GONE_AFTER);
        BeamStatus {
            connected: sending || is_here,
            sending,
            sent: lock(&self.progress).iter().filter(|p| p.done).count(),
            total: self.files.len(),
            locked: *lock(&self.wrong_pins) >= MAX_WRONG_PINS,
        }
    }
}

#[derive(Default)]
pub struct BeamServerState {
    session: Mutex<Option<Arc<Session>>>,
    history: StdMutex<Option<Arc<SentHistory>>>,
    receiver: StdMutex<Option<LinkReceiver>>,
}

impl BeamServerState {
    /// Lets the phone send links to the window, as the `beam-incoming-url` event.
    /// Without this call the page on the phone does not offer it.
    pub fn connect_window(&self, app: AppHandle) {
        *lock(&self.receiver) = Some(Arc::new(move |url| {
            let _ = app.emit(INCOMING_URL_EVENT, url);
        }));
    }

    /// Before the app closes: finish writing which tracks were sent.
    pub fn save_pending(&self) {
        let history = lock(&self.history).clone();
        if let Some(history) = history {
            history.save_pending();
        }
    }

    pub async fn stop(&self) {
        self.replace(None).await;
    }

    /// None when Beam is not running.
    pub async fn status(&self) -> Option<BeamStatus> {
        self.session.lock().await.as_ref().map(|s| s.status())
    }

    pub async fn start(&self, paths: Vec<String>) -> Result<BeamSessionInfo, String> {
        self.stop().await;

        let loaded = lock(&self.history).clone();
        let (files, history) = tokio::task::spawn_blocking(move || {
            let files: Vec<BeamFile> = paths.into_iter().filter_map(BeamFile::new).collect();
            let history = loaded.unwrap_or_else(|| Arc::new(SentHistory::load(app_config_dir().join("beam_sent.json"))));
            (files, history)
        })
        .await
        .map_err(|e| e.to_string())?;
        // One that another program holds is read again next time
        *lock(&self.history) = (!json_file::is_unread(&history.path)).then(|| history.clone());
        if files.is_empty() {
            return Err("No valid audio files to beam.".into());
        }

        let adapters = lan::reachable_adapters();
        if adapters.is_empty() {
            return Err("No Wi-Fi network found. Connect this PC to Wi-Fi or a network cable and try again.".into());
        }
        let receiver = lock(&self.receiver).clone();
        let (port, session) = serve(files, history, LyricsStore::app(), receiver).await?;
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

async fn serve(
    files: Vec<BeamFile>,
    history: Arc<SentHistory>,
    lyrics: LyricsStore,
    receiver: Option<LinkReceiver>,
) -> Result<(u16, Arc<Session>), String> {
    let listener = TcpListener::bind("0.0.0.0:0")
        .await
        .map_err(|e| format!("Failed to start Beam LAN server: {}", e))?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    let (tx, mut rx) = watch::channel(false);
    let session = Arc::new(Session {
        pin: format!("{:06}", (uuid::Uuid::new_v4().as_u128() % 900_000) + 100_000),
        wrong_pins: StdMutex::new(0),
        last_seen: StdMutex::new(None),
        transfers: AtomicUsize::new(0),
        progress: StdMutex::new(vec![Progress::default(); files.len()]),
        shutdown: tx,
        history,
        lyrics,
        receiver,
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
                    let Ok((stream, peer)) = accept_res else {
                        // Out of sockets, for example: do not ask again at full speed
                        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
                        continue;
                    };
                    if !lan::is_local_peer(peer.ip()) {
                        continue;
                    }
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
    is_post: bool,
    range: Option<String>,
    if_range: Option<String>,
    /// Only of a link sent to the PC. Never written to disk.
    body: Vec<u8>,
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
        let method = words.next().unwrap_or("");
        let target = words.next().unwrap_or("/");
        let (path, query) = target.split_once('?').unwrap_or((target, ""));
        let mut request = Request {
            path: path.into(),
            query: query.into(),
            is_head: method == "HEAD",
            is_post: method == "POST",
            range: None,
            if_range: None,
            body: Vec::new(),
        };
        let mut content_length = 0u64;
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
                "content-length" => content_length = value.trim().parse().unwrap_or(0),
                _ => {}
            }
        }
        if request.is_post && request.path == "/api/beam-in" {
            reader.set_limit(content_length.min(MAX_DRAINED_BODY));
            reader.read_to_end(&mut request.body).await.ok()?;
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
const JSON: &str = "application/json; charset=utf-8";

/// The address in `{"url": "..."}`. Only a web address is ever handed on.
fn incoming_url(body: &[u8]) -> Option<String> {
    #[derive(Deserialize)]
    struct Incoming {
        url: String,
    }
    let incoming: Incoming = serde_json::from_slice(body).ok()?;
    let link = incoming.url.trim();
    if link.len() > MAX_LINK_BYTES || link.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return None;
    }
    let lower = link.to_ascii_lowercase();
    if !lower.starts_with("http://") && !lower.starts_with("https://") {
        return None;
    }
    let parsed = url::Url::parse(link).ok()?;
    parsed.has_host().then(|| parsed.into())
}

/// "Send link to PC". Returns status, content type and body of the answer.
fn take_link(request: &Request, session: &Session) -> (&'static str, &'static str, &'static str) {
    if !request.is_post {
        return ("405 Method Not Allowed", TEXT, "Send the link with POST");
    }
    if request.body.len() > MAX_LINK_BODY {
        return ("413 Content Too Large", TEXT, "This link is too long");
    }
    let Some(url) = incoming_url(&request.body) else {
        return ("400 Bad Request", TEXT, "Send one link that starts with http:// or https://");
    };
    let Some(receiver) = &session.receiver else {
        return ("503 Service Unavailable", TEXT, "Phazmo on the PC cannot take links");
    };
    receiver(url);
    ("200 OK", JSON, r#"{"ok":true}"#)
}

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
    session.saw_phone();

    if request.path == "/api/manifest" {
        let reader = session.clone();
        let has_lyrics = tokio::task::spawn_blocking(move || {
            let songs: Vec<&Path> = reader.files.iter().map(|f| f.path.as_path()).collect();
            reader.lyrics.which_have(&songs)
        })
        .await
        .unwrap_or_default();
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
                    "lyricsPath": format!("/lyrics/{}?token={}", i, session.pin),
                    "hasLyrics": has_lyrics.get(i).copied().unwrap_or(false),
                })
            })
            .collect();
        let body = serde_json::json!({
            "app": "Phazmo Beam",
            "count": session.files.len(),
            "files": items,
        })
        .to_string();
        return respond(&mut stream, &request, "200 OK", JSON, "", &body).await;
    }

    if request.path == "/api/beam-in" {
        let (status, content_type, body) = take_link(&request, &session);
        return respond(&mut stream, &request, status, content_type, "", body).await;
    }

    if let Some(id) = request.path.strip_prefix("/file/") {
        if let Some(idx) = id.parse::<usize>().ok().filter(|i| *i < session.files.len()) {
            if let Ok(file) = tokio::fs::File::open(&session.files[idx].path).await {
                return until_closed(&session, send_file(&mut stream, &request, &session, idx, file)).await;
            }
        }
        return respond(&mut stream, &request, "404 Not Found", TEXT, "", "File not found").await;
    }

    if let Some(id) = request.path.strip_prefix("/lyrics/") {
        let reader = session.clone();
        let idx = id.parse::<usize>().ok().filter(|i| *i < session.files.len());
        let text = match idx {
            Some(idx) => tokio::task::spawn_blocking(move || reader.lyrics.read(&reader.files[idx].path)).await.ok().flatten(),
            None => None,
        };
        let (status, body) = text.as_deref().map_or(("404 Not Found", "No lyrics"), |text| ("200 OK", text));
        return respond(&mut stream, &request, status, TEXT, "", body).await;
    }

    if request.path == "/all.zip" {
        return until_closed(&session, send_zip(&mut stream, &request, &session)).await;
    }

    // Default "/" mobile web page (works on Android, iPhone, iPad, any Wi-Fi device!)
    respond(&mut stream, &request, "200 OK", HTML, "", &list_page(&session, request.has("only_new=1"))).await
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
    // Lets a browser check that the rest it asks for belongs to the same file
    let etag = format!("\"{:x}-{:x}\"", size, modified_nanos(&meta));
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

    // Listening is not saving
    let _transfer = (!inline).then(|| session.transfer());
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
        session.saw_phone(); // also while it only listens
        position += n as u64;
        if !inline && session.add_sent(idx, start, position, size) {
            session.history.record([session.files[idx].key.clone()]);
        }
    }
    if size == 0 && !inline && session.add_sent(idx, 0, 0, 0) {
        session.history.record([session.files[idx].key.clone()]);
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
    /// The lyrics of the song `idx`; `None` for the song itself.
    lyrics: Option<String>,
    name: String,
    size: u64,
    offset: u64,
    /// MS-DOS time and date
    modified: (u16, u16),
}

/// UTC, as far as the format goes: it starts in 1980.
fn dos_time(time: SystemTime) -> (u16, u16) {
    let secs = time.duration_since(SystemTime::UNIX_EPOCH).map_or(0, |d| d.as_secs());
    let (year, month, day) = report::civil_date((secs / 86_400) as i64);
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
    let mut crc = crc32fast::Hasher::new();
    let mut left = size;
    while left > 0 {
        let want = buffer.len().min(usize::try_from(left).unwrap_or(usize::MAX));
        let n = file.read(&mut buffer[..want]).await?;
        if n == 0 {
            return Err(std::io::ErrorKind::UnexpectedEof.into());
        }
        crc.update(&buffer[..n]);
        if let Some(stream) = stream.as_deref_mut() {
            write_all(stream, &buffer[..n]).await?;
        }
        left -= n as u64;
    }
    Ok(crc.finalize())
}

/// Lyrics by index of their song.
async fn lyrics_of(session: &Arc<Session>, songs: Vec<usize>) -> HashMap<usize, String> {
    let session = session.clone();
    tokio::task::spawn_blocking(move || {
        let paths: Vec<&Path> = songs.iter().map(|&idx| session.files[idx].path.as_path()).collect();
        let has_lyrics = session.lyrics.which_have(&paths);
        let with_lyrics = songs.iter().zip(has_lyrics).filter(|(_, has)| *has);
        with_lyrics.filter_map(|(&idx, _)| Some((idx, session.lyrics.read(&session.files[idx].path)?))).collect()
    })
    .await
    .unwrap_or_default()
}

/// Every file of the session in one download, or with `only_new=1` those no phone has yet. Songs with lyrics get
/// them in a `.lrc` file of the same name, where players on the phone look for them.
async fn send_zip(stream: &mut TcpStream, request: &Request, session: &Arc<Session>) -> std::io::Result<()> {
    let mut taken = HashSet::new();
    let mut entries = Vec::new();
    let mut offset = 0;
    let only_new = request.has("only_new=1");
    let songs: Vec<usize> = (0..session.files.len()).filter(|&idx| !only_new || session.is_new(idx)).collect();
    let mut lyrics = lyrics_of(session, songs.clone()).await;
    for idx in songs {
        let file = &session.files[idx];
        // A file deleted since Beam was opened is left out
        let Some(meta) = tokio::fs::metadata(&file.path).await.ok().filter(|m| m.is_file()) else { continue };
        let modified = dos_time(meta.modified().unwrap_or(SystemTime::UNIX_EPOCH));
        let name = unique_name(&file.filename, &mut taken);
        let lrc_name = Path::new(&name).with_extension("lrc").to_string_lossy().into_owned();
        let mut add = |name: String, size: u64, lyrics: Option<String>| {
            let entry = ZipEntry { idx, lyrics, name, size, offset, modified };
            offset += local_header(&entry, 0).len() as u64 + entry.size;
            entries.push(entry);
        };
        add(name, meta.len(), None);
        if let Some(text) = lyrics.remove(&idx) {
            add(unique_name(&lrc_name, &mut taken), text.len() as u64, Some(text));
        }
    }
    if entries.is_empty() {
        let reason = if only_new { "Nothing new since last time" } else { "File not found" };
        return respond(stream, request, "404 Not Found", TEXT, "", reason).await;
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

    let _transfer = session.transfer();
    let mut directory = Vec::new();
    for entry in &entries {
        if let Some(text) = &entry.lyrics {
            let crc = crc32fast::hash(text.as_bytes());
            write_all(stream, &local_header(entry, crc)).await?;
            write_all(stream, text.as_bytes()).await?;
            directory.extend(central_header(entry, crc));
            continue;
        }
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
    for entry in entries.iter().filter(|e| e.lyrics.is_none()) {
        session.add_sent(entry.idx, 0, entry.size, entry.size);
    }
    session.history.record(entries.iter().map(|e| session.files[e.idx].key.clone()));
    stream.shutdown().await
}

const PAGE_STYLE: &str = "body{margin:0;background:#0d0c10;color:#f4f2ef;font-family:system-ui,-apple-system,sans-serif;padding:20px;}h1{font-size:20px;margin:0 0 6px;color:#e78a53;}p{margin:0 0 18px;color:#9a96a0;font-size:13px;}.row{display:flex;justify-content:space-between;align-items:center;gap:12px;padding:13px 14px;margin-bottom:8px;border-radius:12px;background:#16151c;border:1px solid rgba(255,255,255,.08);color:#f4f2ef;text-decoration:none;}.row:active{background:#221d1a;border-color:#e78a53;}.track{display:flex;gap:8px;margin-bottom:8px;}.track .row{flex:1;min-width:0;margin:0;}.play{flex:none;display:flex;align-items:center;justify-content:center;width:48px;padding:0;background:#16151c;border:1px solid rgba(255,255,255,.08);}.play::before{content:'';box-sizing:border-box;width:12px;height:14px;border:solid transparent;border-width:7px 0 7px 12px;border-left-color:#e78a53;}.play[aria-pressed=true]{border-color:#e78a53;}.play[aria-pressed=true]::before{border:solid #e78a53;border-width:0 4px;}audio{display:block;position:sticky;bottom:12px;width:100%;height:44px;}audio[hidden]{display:none;}.all{display:block;text-align:center;padding:13px 14px;margin-bottom:16px;border-radius:12px;background:#e78a53;color:#121116;font-weight:700;text-decoration:none;}.name{font-size:14px;font-weight:600;word-break:break-word;}.sz{font-family:monospace;font-size:12px;color:#e78a53;white-space:nowrap;}form{display:flex;gap:8px;max-width:320px;}input{flex:1;min-width:0;padding:12px 14px;border-radius:12px;border:1px solid rgba(255,255,255,.14);background:#16151c;color:#f4f2ef;font:600 18px monospace;letter-spacing:4px;}button{padding:12px 20px;border:0;border-radius:12px;background:#e78a53;color:#121116;font-size:15px;font-weight:700;}.tabs{display:flex;gap:8px;margin-bottom:12px;}.tabs a{flex:1;text-align:center;padding:9px;border-radius:12px;background:#16151c;border:1px solid rgba(255,255,255,.08);color:#9a96a0;font-size:13px;font-weight:600;text-decoration:none;}.tabs a.on{border-color:#e78a53;color:#f4f2ef;}form.send{max-width:none;margin-bottom:6px;}.send input{font:16px system-ui,sans-serif;letter-spacing:0;}.send button{padding:10px 16px;}#sent{margin-bottom:12px;min-height:16px;}";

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

/// One player for the whole page. It loads a track only when its button is tapped.
const PLAYER: &str = "<audio id='player' controls preload='none' hidden></audio><script>{const p=document.getElementById('player');let b=null;const show=on=>b&&b.setAttribute('aria-pressed',on);document.addEventListener('click',e=>{const t=e.target.closest('.play');if(!t)return;if(t!==b){show(false);b=t;p.src=t.dataset.src;p.hidden=false}else if(!p.paused){p.pause();return}p.play().catch(()=>{})});p.addEventListener('play',()=>show(true));for(const n of ['pause','error'])p.addEventListener(n,()=>show(false))}</script>";

fn size_text(bytes: u64) -> String {
    let mb = bytes as f64 / 1_048_576.0;
    if mb >= 1024.0 { format!("{:.2} GB", mb / 1024.0) } else { format!("{mb:.1} MB") }
}

const SEND_SCRIPT: &str = "<script>document.getElementById('send').addEventListener('submit',async e=>{e.preventDefault();const f=e.target,s=document.getElementById('sent');s.textContent='Sending…';try{const r=await fetch(f.action,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({url:f.url.value.trim()})});if(r.ok)f.reset();s.textContent=r.ok?'Sent to your PC':await r.text()}catch{s.textContent='Not sent. Is Beam still open on the PC?'}})</script>";

fn send_bar(pin: &str) -> String {
    format!(
        "<form id='send' class='send' method='post' action='/api/beam-in?token={pin}'><input type='url' name='url' placeholder='Send link to PC' aria-label='Link to send to the PC' maxlength='{MAX_LINK_BYTES}' autocomplete='off' required><button>Send</button></form><p id='sent' role='status'></p>{SEND_SCRIPT}"
    )
}

fn list_page(session: &Session, only_new: bool) -> String {
    let pin = &session.pin;
    let mut rows = String::new();
    let (mut new_count, mut shown_bytes) = (0, 0);
    for (i, f) in session.files.iter().enumerate() {
        let is_new = session.is_new(i);
        new_count += usize::from(is_new);
        if only_new && !is_new {
            continue;
        }
        shown_bytes += f.size_bytes;
        rows.push_str(&format!(
            "<div class='track'><button type='button' class='play' data-src='/file/{i}?token={pin}&amp;inline=1' aria-label=\"Play {name}\" aria-pressed='false'></button><a class='row' href='/file/{i}?token={pin}' download><span class='name'>{name}</span><span class='sz'>{} ↓</span></a></div>",
            size_text(f.size_bytes),
            name = html_escape(&f.filename),
        ));
    }
    let count = session.files.len();
    let (new_on, all_on) = if only_new { (" class='on'", "") } else { ("", " class='on'") };
    let tabs = format!(
        "<nav class='tabs'><a{new_on} href='/?token={pin}&amp;only_new=1'>New ({new_count})</a><a{all_on} href='/?token={pin}'>All ({count})</a></nav>"
    );
    let download = if only_new && new_count == 0 {
        "<p>Nothing new since last time.</p>".to_string()
    } else {
        let (which, filter) = if only_new { ("new", "&amp;only_new=1") } else { ("all", "") };
        format!("<a class='all' href='/all.zip?token={pin}{filter}' download>Download {which} (.zip) · {}</a>", size_text(shown_bytes))
    };
    let send = session.receiver.as_ref().map(|_| send_bar(pin)).unwrap_or_default();
    page(&format!(
        "<p>{count} {} ready over local Wi-Fi. Tap a track to save it, or play it here.</p>{send}{tabs}{download}{rows}{PLAYER}",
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
        /// Links the phone sent
        received: Arc<StdMutex<Vec<String>>>,
        dir: tempfile::TempDir,
    }

    impl Beam {
        async fn new() -> Self {
            let dir = tempfile::tempdir().unwrap();
            let mut files = Vec::new();
            for (i, (name, size)) in [(NAME, 200_000usize), ("empty.wav", 0)].into_iter().enumerate() {
                let path = dir.path().join(i.to_string());
                std::fs::write(&path, content(size)).unwrap();
                let key = sent_key(&path, &std::fs::metadata(&path).unwrap());
                files.push(BeamFile { filename: name.into(), path, size_bytes: size as u64, key });
            }
            let received = Arc::new(StdMutex::new(Vec::new()));
            let links = received.clone();
            let receiver: LinkReceiver = Arc::new(move |url| lock(&links).push(url));
            let (port, session) = serve(files, history(dir.path()), store(dir.path()), Some(receiver)).await.unwrap();
            Self { base: format!("http://127.0.0.1:{port}"), session, received, dir }
        }

        async fn page(&self, query: &str) -> String {
            self.get(&format!("/?token={}{query}", self.session.pin), &[]).await.text().await.unwrap()
        }

        /// The history is written beside the transfer.
        async fn wait_until_saved(&self, count: usize) {
            let path = self.dir.path().join("beam_sent.json");
            for _ in 0..200 {
                if json_file::load_json::<BTreeSet<String>>(&path).value().is_some_and(|keys| keys.len() == count) {
                    return;
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
            panic!("the history was not saved");
        }

        async fn send_link(&self, token: &str, body: &str) -> u16 {
            let url = format!("{}/api/beam-in?token={token}", self.base);
            Client::new().post(url).body(body.to_string()).send().await.unwrap().status().as_u16()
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

    fn history(dir: &Path) -> Arc<SentHistory> {
        Arc::new(SentHistory::load(dir.join("beam_sent.json")))
    }

    fn store(dir: &Path) -> LyricsStore {
        LyricsStore::in_data_dir(&dir.join("data"))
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
    fn only_the_whole_pin_is_the_pin() {
        assert!(is_same_secret("123456", "123456"));
        for wrong in ["", "123457", "023456", "12345", "1234567", "123456\0", "zażółć"] {
            assert!(!is_same_secret(wrong, "123456"), "{wrong}");
        }
        assert!(!is_same_secret("12345", "12345\0"));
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
        assert_eq!(beam.session.status(), BeamStatus { connected: false, sending: false, sent: 0, total: 2, locked: false });

        beam.get(&beam.file(0), &[("Range", "bytes=-10")]).await.bytes().await.unwrap();
        beam.get(&beam.file(0), &[("Range", "bytes=0-99999")]).await.bytes().await.unwrap();
        assert_eq!(beam.session.status(), BeamStatus { connected: true, sending: false, sent: 0, total: 2, locked: false });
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
    async fn lyrics_go_with_their_songs() {
        let dir = tempfile::tempdir().unwrap();
        let songs = ["kept.mp3", "old.mp3", "none.mp3"].map(|name| dir.path().join(name));
        for song in &songs {
            std::fs::write(song, b"audio").unwrap();
        }
        let words = "[00:01.00]<00:01.00>Zażó<00:01.50>łć <00:02.00>go";
        store(dir.path()).save(&songs[0], words).unwrap();
        std::fs::write(dir.path().join("old.lrc"), "\u{feff}[00:01.00]Hej\r\n").unwrap();
        let files = songs.iter().map(|song| BeamFile::new(song.to_string_lossy().into_owned()).unwrap()).collect();
        let (port, session) = serve(files, history(dir.path()), store(dir.path()), None).await.unwrap();
        let get = |path: String| Client::new().get(format!("http://127.0.0.1:{port}{path}")).send();
        let pin = &session.pin;

        let manifest = get(format!("/api/manifest?token={pin}")).await.unwrap().text().await.unwrap();
        let manifest: serde_json::Value = serde_json::from_str(&manifest).unwrap();
        assert_eq!([0, 1, 2].map(|i| manifest["files"][i]["hasLyrics"].as_bool()), [Some(true), Some(true), Some(false)]);
        assert_eq!(manifest["files"][0]["downloadPath"], format!("/file/0?token={pin}"));
        assert_eq!(manifest["files"][0]["lyricsPath"], format!("/lyrics/0?token={pin}"));

        let kept = get(format!("/lyrics/0?token={pin}")).await.unwrap();
        assert_eq!((kept.status().as_u16(), header(&kept, "content-type").as_str()), (200, TEXT));
        assert_eq!(kept.text().await.unwrap(), words);
        assert_eq!(get(format!("/lyrics/1?token={pin}")).await.unwrap().text().await.unwrap(), "[00:01.00]Hej");
        for missing in ["2", "9", "x", ""] {
            assert_eq!(get(format!("/lyrics/{missing}?token={pin}")).await.unwrap().status(), 404, "{missing}");
        }
        assert_eq!(session.status().sent, 0, "lyrics are not a song");

        let zip = get(format!("/all.zip?token={pin}")).await.unwrap();
        let length: usize = header(&zip, "content-length").parse().unwrap();
        let body = zip.bytes().await.unwrap();
        assert_eq!(body.len(), length);
        let mut zip = zip::ZipArchive::new(std::io::Cursor::new(body.to_vec())).unwrap();
        let mut files = Vec::new();
        for i in 0..zip.len() {
            let mut entry = zip.by_index(i).unwrap();
            let mut text = String::new();
            std::io::Read::read_to_string(&mut entry, &mut text).unwrap(); // checks the CRC
            files.push((entry.name().to_string(), text));
        }
        let expected = [("kept.mp3", "audio"), ("kept.lrc", words), ("old.mp3", "audio"), ("old.lrc", "[00:01.00]Hej"), ("none.mp3", "audio")];
        assert_eq!(files, expected.map(|(name, text)| (name.to_string(), text.to_string())));
        assert_eq!(session.status().sent, 3);

        for denied in ["/lyrics/0", "/lyrics/0?token=000000"] {
            let answer = get(denied.into()).await.unwrap();
            assert_eq!(answer.status(), 403);
            assert!(!answer.text().await.unwrap().contains("go"));
        }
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
    async fn a_phone_that_left_is_not_connected() {
        let beam = Beam::new().await;
        beam.page("").await;
        let connected_after = |from: Instant, seconds: u64| beam.session.status_at(from + Duration::from_secs(seconds)).connected;
        let seen = lock(&beam.session.last_seen).unwrap();
        assert!(connected_after(seen, 0) && connected_after(seen, 45) && !connected_after(seen, 46));

        // Not while a download runs, however long it takes, and the time starts again at its end
        let transfer = beam.session.transfer();
        assert!(connected_after(seen, 3600));
        drop(transfer);
        let seen = lock(&beam.session.last_seen).unwrap();
        assert!(connected_after(seen, 45) && !connected_after(seen, 46));
        beam.page("").await;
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
        assert_eq!((list.matches("<audio").count(), list.matches("&amp;inline=1'").count()), (1, 2), "one player for every track");
        assert!(list.contains("Download all (.zip) · 0.2 MB"));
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
        assert_eq!(crc32fast::hash(b"123456789"), 0xCBF4_3926);
        // 2026-12-29 13:45:30 UTC
        let time = SystemTime::UNIX_EPOCH + Duration::from_secs(1_798_551_930);
        assert_eq!(dos_time(time), ((13 << 11) | (45 << 5) | 15, (46 << 9) | (12 << 5) | 29));
        assert_eq!(dos_time(SystemTime::UNIX_EPOCH), (0, 0x21));
    }

    /// Places past 4 GB, without writing 4 GB.
    #[test]
    fn a_large_zip_gets_the_64_bit_records() {
        let entry = ZipEntry { idx: 0, lyrics: None, name: "a".into(), size: 10, offset: ZIP64_FROM + 5, modified: (0, 0x21) };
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
        let file = BeamFile { filename: "set.wav".into(), path, size_bytes: size, key: "set".into() };

        for url in ["file/0", "all.zip"] {
            let (port, session) = serve(vec![file.clone()], history(dir.path()), store(dir.path()), None).await.unwrap();
            let state = BeamServerState::default();
            state.replace(Some(session.clone())).await;
            let url = format!("http://127.0.0.1:{port}/{url}?token={}", session.pin);
            let mut res = Client::new().get(&url).send().await.unwrap();
            assert!(res.chunk().await.unwrap().is_some());
            assert!(session.status().sending);
            state.stop().await;
            let rest = async {
                while res.chunk().await?.is_some() {}
                Ok::<_, reqwest::Error>(())
            };
            let rest = tokio::time::timeout(Duration::from_secs(10), rest).await.expect("the connection is closed");
            assert!(rest.is_err(), "{url}: the file was not sent to its end");
            assert_eq!((session.status().sent, session.status().sending), (0, false));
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

    async fn zip_names(response: Response) -> Vec<String> {
        let zip = zip::ZipArchive::new(std::io::Cursor::new(response.bytes().await.unwrap().to_vec())).unwrap();
        let mut names: Vec<String> = zip.file_names().map(String::from).collect();
        names.sort();
        names
    }

    #[tokio::test]
    async fn only_new_leaves_out_what_was_sent() {
        let beam = Beam::new().await;
        let new_zip = format!("/all.zip?token={}&only_new=1", beam.session.pin);
        let list = beam.page("").await;
        assert!(list.contains("New (2)</a>") && list.contains("All (2)</a>"));

        // Neither listening nor half a file is having it
        beam.get(&format!("{}&inline=1", beam.file(0)), &[]).await.bytes().await.unwrap();
        beam.get(&beam.file(0), &[("Range", "bytes=0-99")]).await.bytes().await.unwrap();
        assert!(beam.page("").await.contains("New (2)</a>"));

        beam.get(&beam.file(0), &[]).await.bytes().await.unwrap();
        let list = beam.page("&only_new=1").await;
        assert!(list.contains("New (1)</a>") && list.contains("All (2)</a>"));
        assert!(list.contains("empty.wav") && !list.contains("/file/0?"));
        assert!(list.contains("&amp;only_new=1' download>Download new (.zip)"));
        assert_eq!(zip_names(beam.get(&new_zip, &[]).await).await, ["empty.wav"]);

        let list = beam.page("&only_new=1").await;
        assert!(list.contains("New (0)</a>") && list.contains("Nothing new since last time.") && !list.contains("/all.zip"));
        assert_eq!(beam.get(&new_zip, &[]).await.status(), 404);
        let all = beam.get(&format!("/all.zip?token={}", beam.session.pin), &[]).await;
        assert_eq!(zip_names(all).await.len(), 2);

        // Remembered by the next session, until a file changes
        beam.wait_until_saved(2).await;
        let mut files = beam.session.files.clone();
        std::fs::write(&files[1].path, b"changed").unwrap();
        files[1] = BeamFile::new(files[1].path.to_string_lossy().into_owned()).unwrap();
        let (_, next) = serve(files, history(beam.dir.path()), store(beam.dir.path()), None).await.unwrap();
        assert_eq!((next.is_new(0), next.is_new(1)), (false, true));
    }

    #[tokio::test]
    async fn a_zip_remembers_every_track() {
        let beam = Beam::new().await;
        beam.get(&format!("/all.zip?token={}&only_new=1", beam.session.pin), &[]).await.bytes().await.unwrap();
        beam.wait_until_saved(2).await;
        assert_eq!(beam.session.status().sent, 2);
    }

    #[tokio::test]
    async fn the_phone_can_send_a_link() {
        let beam = Beam::new().await;
        let pin = beam.session.pin.clone();
        assert!(beam.page("").await.contains("placeholder='Send link to PC'"));
        assert_eq!(beam.send_link(&pin, r#"{"url":" HTTPS://youtu.be/abc?t=1 "}"#).await, 200);
        assert_eq!(beam.send_link(&pin, r#"{"url":"http://soundcloud.com/a/b"}"#).await, 200);
        assert_eq!(*lock(&beam.received), ["https://youtu.be/abc?t=1", "http://soundcloud.com/a/b"]);
        assert_eq!(beam.get(&format!("/api/beam-in?token={pin}"), &[]).await.status(), 405);
        assert_eq!(std::fs::read_dir(beam.dir.path()).unwrap().count(), 2, "nothing from the phone is stored");
    }

    #[tokio::test]
    async fn only_a_web_address_is_taken() {
        let beam = Beam::new().await;
        let pin = beam.session.pin.clone();
        for body in [
            "",
            "https://youtu.be/abc",
            r#"{"url":5}"#,
            r#"{"url":""}"#,
            r#"{"url":"youtu.be/abc"}"#,
            r#"{"url":"https://"}"#,
            r#"{"url":"file:///C:/Windows/win.ini"}"#,
            r#"{"url":"ftp://example.com/a"}"#,
            r#"{"url":"javascript:alert(1)"}"#,
            r#"{"url":"https://a.com/x y"}"#,
            r#"{"url":"https://a.com/\r\nx"}"#,
        ] {
            assert_eq!(beam.send_link(&pin, body).await, 400, "{body}");
        }
        let link = |len: usize| format!(r#"{{"url":"https://a.com/{}"}}"#, "a".repeat(len - "https://a.com/".len()));
        assert_eq!(beam.send_link(&pin, &link(MAX_LINK_BYTES + 1)).await, 400);
        assert_eq!(beam.send_link(&pin, &link(MAX_LINK_BODY)).await, 413);
        assert!(lock(&beam.received).is_empty());
        assert_eq!(beam.send_link(&pin, &link(MAX_LINK_BYTES)).await, 200);
    }

    #[tokio::test]
    async fn sending_a_link_needs_the_pin() {
        let beam = Beam::new().await;
        let body = r#"{"url":"https://youtu.be/abc"}"#;
        for _ in 1..MAX_WRONG_PINS {
            assert_eq!(beam.send_link("000000", body).await, 403);
        }
        assert_eq!(beam.send_link("", body).await, 403);
        assert!(!beam.session.status().locked && !beam.session.status().connected);
        assert_eq!(beam.send_link("000000", body).await, 403);
        assert!(beam.session.status().locked, "guesses here count like all others");
        assert!(lock(&beam.received).is_empty());
    }

    #[tokio::test]
    async fn without_a_window_no_link_is_offered() {
        let beam = Beam::new().await;
        let (port, session) = serve(beam.session.files.clone(), history(beam.dir.path()), store(beam.dir.path()), None).await.unwrap();
        let base = format!("http://127.0.0.1:{port}");
        let list = Client::new().get(format!("{base}/?token={}", session.pin)).send().await.unwrap();
        assert!(!list.text().await.unwrap().contains("/api/beam-in"));
        let url = format!("{base}/api/beam-in?token={}", session.pin);
        let sent = Client::new().post(url).body(r#"{"url":"https://a.com/"}"#).send().await.unwrap();
        assert_eq!(sent.status(), 503);
    }
}
