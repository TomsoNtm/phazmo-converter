use crate::child_job;
use crate::downloader::speed::SpeedMeter;
use crate::trace;
use crate::universal::arch6::{
    download_query_range_streaming, extract_youtube_video_id, Arch6Client, RangeSource, AGE_RESTRICTED, TRY_LATER, UA_VISIONOS,
};
use crate::universal::{cancelled, output_template};
use crate::universal::checksum;
use crate::universal::js_runtime;
use crate::universal::ytdlp::is_ytdlp_fresh;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::{HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, Command};
use tokio::sync::{oneshot, watch, Mutex, RwLock};

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW_LOW_PRIO: u32 = 0x08000000 | 0x00004000; // CREATE_NO_WINDOW | BELOW_NORMAL_PRIORITY_CLASS

/// Without `yt_dlp_ejs` yt-dlp cannot solve YouTube's challenges and every full attempt costs ~9 s for nothing.
const PYTHON_CHECK: &str = "import yt_dlp, yt_dlp_ejs";

const PYTHON_URL: &str = "https://www.python.org/ftp/python/3.12.8/python-3.12.8-embed-amd64.zip";
/// From the SBOM and the Sigstore bundle that python.org publishes next to this file.
const PYTHON_SHA256: &str = "8d3f33be9eb810f23c102f08475af2854e50484b8e4e06275e937be61ce3d2fb";

/// Tells the embedded Python where its modules are.
const PTH_FILE: &str = "python312._pth";

/// The archive from python.org has a `_pth` file too, but only a finished installation names yt_dlp.zip there.
fn is_embedded_complete(dir: &Path) -> bool {
    let has_ytdlp = std::fs::read_to_string(dir.join(PTH_FILE)).is_ok_and(|text| text.contains("yt_dlp.zip"));
    has_ytdlp && dir.join("python.exe").is_file() && dir.join("yt_dlp.zip").is_file()
}

const WORKER_SCRIPT: &str = r#"import sys, os, json, time, threading
from concurrent.futures import ThreadPoolExecutor

# Rust speaks UTF-8; the Windows code page would garble Polish paths and break the reader on characters like a curly quote
sys.stdin.reconfigure(encoding="utf-8")
sys.stdout.reconfigure(encoding="utf-8", errors="replace")

# Reserve original stdout strictly for JSON-RPC; redirect sys.stdout to devnull so yt_dlp can NEVER corrupt the pipe!
_rpc_out = sys.stdout
sys.stdout = open(os.devnull, "w", encoding="utf-8")

import yt_dlp

FMT = "bestaudio[abr>=220]/bestaudio[acodec=opus]/bestaudio[ext=webm]/bestaudio[ext=m4a]/bestaudio/best"
# For an M4A that takes the audio as it is (YouTube itag 140)
AAC_FMT = "bestaudio[ext=m4a]/bestaudio[acodec^=mp4a]/bestaudio/best"
IDLE_SECS = 300
write_lock = threading.Lock()
last_activity = [time.monotonic()]
# Requests that wait or run; the watchdog never stops the worker under them
active_jobs = [0]
jobs_lock = threading.Lock()
_tls = threading.local()

class _NullLogger:
    def debug(self, msg): pass
    def warning(self, msg): pass
    def error(self, msg): pass

def send(obj):
    line = json.dumps(obj, ensure_ascii=False) + "\n"
    with write_lock:
        _rpc_out.write(line)
        _rpc_out.flush()

def idle_watchdog():
    while True:
        time.sleep(15)
        if active_jobs[0] == 0 and time.monotonic() - last_activity[0] > IDLE_SECS:
            os._exit(0)

threading.Thread(target=idle_watchdog, daemon=True).start()

# yt-dlp prefers Node.js and uses QuickJS when Node is missing or too old.
# ejs:github is only fetched when this Python has no yt_dlp_ejs package.
def js_opts(qjs):
    runtimes = {"node": {}}
    if qjs:
        runtimes["quickjs"] = {"path": qjs}
    return {"js_runtimes": runtimes, "remote_components": ["ejs:github"]}

def get_ydl(profile, qjs=None, aac=False):
    key = f"{profile}|{qjs or ''}|{aac}"
    inst = getattr(_tls, key, None)
    if inst is not None:
        return inst
    if profile == "search":
        inst = yt_dlp.YoutubeDL({"quiet": True, "no_warnings": True, "logger": _NullLogger(), "extract_flat": True,
                                 "skip_download": True, "socket_timeout": 10, "source_address": "0.0.0.0"})
        setattr(_tls, key, inst)
        return inst
    base = {
        "format": AAC_FMT if aac else FMT,
        "quiet": True,
        "no_warnings": True,
        "noprogress": True,
        "logger": _NullLogger(),
        "noplaylist": True,
        "skip_download": True,
        "source_address": "0.0.0.0",
        "check_formats": False,
        "writesubtitles": False,
        "writeautomaticsub": False,
    }
    if profile == "yt_fast":
        base["extractor_args"] = {
            "youtube": {
                "player_client": ["default", "-tv_samsung"],
                "player_skip": ["webpage", "configs"],
            }
        }
    elif profile == "yt_full":
        base.update(js_opts(qjs))
    inst = yt_dlp.YoutubeDL(base)
    setattr(_tls, key, inst)
    return inst

# Downloads nobody waits for any more
dropped = set()

def download(rid, url, dest, outtmpl, fast, aac, qjs, timeout):
    deadline = time.monotonic() + timeout
    reported = [0.0]
    def report(p):
        now = time.monotonic()
        last_activity[0] = now
        total = p.get("total_bytes") or p.get("total_bytes_estimate") or 0
        if p.get("status") == "downloading" and total and now - reported[0] >= 0.25:
            reported[0] = now
            percent = min(100.0 * (p.get("downloaded_bytes") or 0) / total, 99.5)
            send({"id": rid, "progress": percent, "downloaded": int(p.get("downloaded_bytes") or 0)})
    def give_up(p):
        # Nobody waits for this download any more, or YouTube throttles it: free the thread
        if rid in dropped or time.monotonic() > deadline:
            raise yt_dlp.utils.DownloadCancelled("timed out")
        if p.get("status") == "downloading" and (p.get("elapsed") or 0) > 6 and (p.get("speed") or 1e9) < 100_000:
            raise yt_dlp.utils.DownloadCancelled("throttled")
    opts = {
        "progress_hooks": [give_up, report],
        "socket_timeout": 10,
        "format": AAC_FMT if aac else FMT,
        "quiet": True,
        "no_warnings": True,
        "noprogress": True,
        "logger": _NullLogger(),
        "noplaylist": True,
        "nopart": True,
        "source_address": "0.0.0.0",
        "concurrent_fragment_downloads": 4,
        "outtmpl": outtmpl,
    }
    if fast:
        opts["extractor_args"] = {"youtube": {"player_client": ["default", "-tv_samsung"]}}
    else:
        opts.update(js_opts(qjs))
    with yt_dlp.YoutubeDL(opts) as ydl:
        ydl.download([url])
    if os.path.exists(dest) and os.path.getsize(dest) > 1000:
        return {"ok": True, "url": dest, "filesize": int(os.path.getsize(dest))}
    return {"ok": False, "error": "daemon download produced empty file"}

def search(query):
    info = get_ydl("search").extract_info(query, download=False) or {}
    keep = ("id", "title", "uploader", "channel", "description", "duration", "view_count", "url", "webpage_url")
    return {"ok": True, "entries": [{k: e.get(k) for k in keep} for e in info.get("entries") or [] if e]}

def extract(url, fast, aac, qjs):
    # Two-stage extract: fast tuned profile first (skips tv_samsung + webpage), fallback to full profile
    info = None
    if fast and ("youtube.com" in url or "youtu.be" in url):
        try:
            info = get_ydl("yt_fast", aac=aac).extract_info(url, download=False)
        except Exception:
            info = None
    if info is None:
        info = get_ydl("yt_full", qjs, aac).extract_info(url, download=False)

    direct_url = info.get("url") or ""
    proto = (info.get("protocol") or "").lower()
    if not direct_url or "m3u8" in proto or "dash" in proto:
        return {"ok": False, "error": f"non-direct protocol: {proto}"}
    return {
        "ok": True,
        "url": direct_url,
        "headers": info.get("http_headers") or {},
        "filesize": int(info.get("filesize") or info.get("filesize_approx") or 0),
        "ext": (info.get("ext") or "").lower(),
    }

# How yt-dlp introduces itself as the client that Phazmo uses without Python
def client_config():
    from yt_dlp.extractor.youtube._base import INNERTUBE_CLIENTS
    found = INNERTUBE_CLIENTS["visionos"]
    return {"ok": True, "client": {"client": found["INNERTUBE_CONTEXT"]["client"], "number": found["INNERTUBE_CONTEXT_CLIENT_NAME"]}}

def handle_request(req):
    rid = req.get("id")
    cmd = req.get("cmd", "extract")
    url = req.get("url", "")
    fast = bool(req.get("fast", True))
    dest = req.get("dest", "")
    aac = bool(req.get("aac"))
    try:
        if cmd == "download":
            reply = download(rid, url, dest, req.get("outtmpl", dest), fast, aac, req.get("qjs"), req.get("timeout", 60))
        elif cmd == "search":
            reply = search(url)
        elif cmd == "client_config":
            reply = client_config()
        else:
            reply = extract(url, fast, aac, req.get("qjs"))
    except Exception as e:
        reply = {"ok": False, "error": yt_dlp.utils.remove_terminal_sequences(str(e))[:280]}
    # Only this process can delete the unfinished file: Windows keeps it locked while the download still runs
    if dest and (rid in dropped or not reply["ok"]):
        try:
            os.remove(dest)
        except OSError:
            pass
    dropped.discard(rid)
    send({"id": rid, **reply})

def run_job(req):
    try:
        handle_request(req)
    finally:
        # The time first: the watchdog must not see an old one together with no jobs
        last_activity[0] = time.monotonic()
        with jobs_lock:
            active_jobs[0] -= 1

# Apart, so that slow downloads never keep a search waiting
meta_pool = ThreadPoolExecutor(max_workers=4)
dl_pool = ThreadPoolExecutor(max_workers=6)
send({"id": 0, "ok": True, "ready": True})

for raw in sys.stdin:
    raw = raw.strip()
    if not raw:
        continue
    last_activity[0] = time.monotonic()
    try:
        req = json.loads(raw)
    except Exception:
        continue
    if req.get("cmd") == "quit":
        break
    if req.get("cmd") == "drop":
        dropped.add(req.get("id"))
        continue
    with jobs_lock:
        active_jobs[0] += 1
    (dl_pool if req.get("cmd") == "download" else meta_pool).submit(run_job, req)
"#;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExtractedStream {
    pub url: String,
    pub headers: HashMap<String, String>,
    pub filesize: u64,
    pub ext: String,
    /// Results of a search request.
    #[serde(default)]
    pub entries: Option<Vec<serde_json::Value>>,
    /// Answer to `client_config`.
    #[serde(default)]
    pub client: Option<serde_json::Value>,
}

#[derive(Debug, Deserialize)]
struct WorkerResponse {
    id: u64,
    /// Percent of a download that is still running; the answer itself comes later.
    #[serde(default)]
    progress: Option<f32>,
    /// Bytes so far.
    #[serde(default)]
    downloaded: u64,
    #[serde(default)]
    ok: bool,
    #[serde(default)]
    url: String,
    #[serde(default)]
    headers: HashMap<String, String>,
    #[serde(default)]
    filesize: u64,
    #[serde(default)]
    ext: String,
    #[serde(default)]
    entries: Option<Vec<serde_json::Value>>,
    #[serde(default)]
    client: Option<serde_json::Value>,
    #[serde(default)]
    error: String,
}

struct RunningWorker {
    generation: u64,
    stdin: ChildStdin,
    child: Child,
}

type Reply = Result<ExtractedStream, String>;

/// Who waits for a request.
struct Waiter {
    reply: oneshot::Sender<Reply>,
    /// Percent and MB/s.
    progress: watch::Sender<(f32, f32)>,
    speed: SpeedMeter,
}

impl Waiter {
    fn new() -> (Self, oneshot::Receiver<Reply>, watch::Receiver<(f32, f32)>) {
        let (reply, on_reply) = oneshot::channel();
        let (progress, on_progress) = watch::channel((0.0, 0.0));
        (Self { reply, progress, speed: SpeedMeter::default() }, on_reply, on_progress)
    }
}

/// A method that YouTube refuses again and again is left out for this long.
const TIER_PAUSE: Duration = Duration::from_secs(60);
const TIER_WINDOW: usize = 8;

#[derive(Debug, Clone, Copy, PartialEq)]
enum Outcome {
    Worked,
    /// 403, 429 or a similar answer about this computer, not about the video.
    Refused,
    /// Says nothing about the method: a missing video, a cancelled track, no Python.
    Unclear,
}

impl Outcome {
    fn of<T>(res: &Result<T, String>) -> Self {
        let Err(err) = res else { return Self::Worked };
        let err = err.to_lowercase();
        let is_refusal = ["403", "429", "forbidden", "too many requests", "not a bot", TRY_LATER].iter().any(|s| err.contains(s));
        if is_refusal { Self::Refused } else { Self::Unclear }
    }
}

/// How YouTube answered one download method lately. With a big playlist every track would otherwise spend
/// seconds on a method that is refused at the moment.
#[derive(Default)]
struct TierHealth(std::sync::Mutex<TierState>);

#[derive(Default)]
struct TierState {
    /// Last clear results, true = refused.
    recent: VecDeque<bool>,
    paused_until: Option<Instant>,
}

/// Permission to try a method, handed back with the result.
struct Attempt {
    is_probe: bool,
}

impl TierHealth {
    /// After a pause a single track tries the method; the others keep leaving it out until its result is known.
    fn may_try(&self) -> Option<Attempt> {
        let mut state = self.0.lock().unwrap_or_else(|e| e.into_inner());
        let now = Instant::now();
        let Some(until) = state.paused_until else { return Some(Attempt { is_probe: false }) };
        if now < until {
            return None;
        }
        state.paused_until = Some(now + TIER_PAUSE);
        Some(Attempt { is_probe: true })
    }

    fn record(&self, attempt: Attempt, outcome: Outcome) {
        let mut state = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if outcome == Outcome::Unclear {
            if attempt.is_probe {
                state.paused_until = Some(Instant::now()); // the next track may try instead
            }
            return;
        }
        let is_refused = outcome == Outcome::Refused;
        if !is_refused && state.paused_until.is_some() {
            *state = TierState::default();
        }
        state.recent.push_back(is_refused);
        if state.recent.len() > TIER_WINDOW {
            state.recent.pop_front();
        }
        let in_a_row = state.recent.iter().rev().take_while(|r| **r).count();
        let in_all = state.recent.iter().filter(|r| **r).count();
        if is_refused && (attempt.is_probe || in_a_row >= 3 || in_all > TIER_WINDOW / 2) {
            state.paused_until = Some(Instant::now() + TIER_PAUSE);
        }
    }
}

/// How long a computer without a usable Python is not asked again; the check starts two processes (~0.5s).
const NO_PYTHON_PAUSE: Duration = Duration::from_secs(60);

/// Persistent warm `yt_dlp` JSON-RPC worker pool kept in RAM during active use,
/// with automatic 5-minute idle sleep (0 MB RAM in System Tray) and zero-config
/// portable Python bootstrap for Windows machines without Python installed.
pub struct WarmYtDlpDaemon {
    pub arch6: Arc<Arch6Client>,
    /// YouTube's answers to the Python methods: address only, download, download with solved challenges.
    tiers: [TierHealth; 3],
    worker: Arc<Mutex<Option<RunningWorker>>>,
    pending: Arc<Mutex<HashMap<u64, Waiter>>>,
    next_id: AtomicU64,
    /// Result of the last check for a Python with yt_dlp.
    python: RwLock<Option<(Instant, Option<PathBuf>)>>,
    bootstrapping: AtomicBool,
}

impl WarmYtDlpDaemon {
    pub fn new() -> Self {
        Self {
            arch6: Arc::new(Arch6Client::new()),
            tiers: Default::default(),
            worker: Arc::new(Mutex::new(None)),
            pending: Arc::new(Mutex::new(HashMap::new())),
            next_id: AtomicU64::new(1),
            python: RwLock::new(None),
            bootstrapping: AtomicBool::new(false),
        }
    }

    fn daemon_dir() -> PathBuf {
        crate::storage::config::app_config_dir().join("bin").join("py_daemon")
    }

    fn worker_script_path() -> PathBuf {
        Self::daemon_dir().join("phazmo_worker.py")
    }

    /// Left by the last check that found a system Python with yt_dlp.
    fn system_python_marker() -> PathBuf {
        Self::daemon_dir().join("system_python.ok")
    }

    /// Whether a Python was ready the last time, told from files only: the real check starts a process that
    /// imports yt_dlp, and that waits until a download needs it.
    fn has_python_on_disk() -> bool {
        is_embedded_complete(&Self::daemon_dir()) || Self::system_python_marker().exists()
    }

    /// Our portable embedded Python if it is installed, or a system `python` that has `yt_dlp`.
    async fn detect_python_with_ytdlp(&self) -> Option<PathBuf> {
        match &*self.python.read().await {
            Some((_, Some(exe))) if exe.exists() || exe.as_os_str() == "python" => return Some(exe.clone()),
            Some((at, None)) if at.elapsed() < NO_PYTHON_PAUSE => return None,
            _ => {}
        }
        let dir = Self::daemon_dir();
        let mut found = None;
        for exe in [dir.join("python.exe"), PathBuf::from("python")] {
            let is_embedded = exe.is_absolute();
            if is_embedded && !exe.exists() {
                continue;
            }
            let mut cmd = Command::new(&exe);
            #[cfg(target_os = "windows")]
            cmd.creation_flags(CREATE_NO_WINDOW_LOW_PRIO);
            cmd.kill_on_drop(true);
            if child_job::output(cmd.args(["-c", PYTHON_CHECK])).await.is_ok_and(|out| out.status.success()) {
                found = Some(exe);
                break;
            }
            if is_embedded {
                // Damaged: without this file the next launch installs it again
                let _ = tokio::fs::remove_file(dir.join(PTH_FILE)).await;
            }
        }
        let marker = Self::system_python_marker();
        if found.as_ref().is_some_and(|exe| !exe.is_absolute()) {
            let _ = tokio::fs::create_dir_all(&dir).await;
            let _ = tokio::fs::write(&marker, "").await;
        } else {
            let _ = tokio::fs::remove_file(&marker).await;
        }
        *self.python.write().await = Some((Instant::now(), found.clone()));
        found
    }

    async fn download_ytdlp_zipapp(http: &Client) -> Result<Vec<u8>, String> {
        checksum::download_ytdlp(http, checksum::YTDLP_RELEASE, "yt-dlp").await
    }

    /// Keep the embedded yt-dlp as fresh as yt-dlp.exe: an old one cannot solve current YouTube challenges.
    /// Best effort: the old copy stays when offline or in use, and the next launch tries again.
    async fn refresh_embedded_ytdlp(http: &Client) {
        let zip = Self::daemon_dir().join("yt_dlp.zip");
        if !zip.exists() || is_ytdlp_fresh(&zip) {
            return;
        }
        let Ok(bytes) = Self::download_ytdlp_zipapp(http).await else { return };
        let _ = checksum::replace_file(&zip, bytes).await;
    }

    /// One-time background bootstrap of official Windows Embedded Python (~10.5 MB) + yt-dlp wheel (~3.5 MB)
    /// into `%APPDATA%\SoundDrop\bin\py_daemon\`. Never blocks downloads (yt-dlp.exe handles traffic until ready).
    pub async fn ensure_ready_background(self: Arc<Self>, http: Client) {
        // One-time QuickJS install, independent of whether Python is already present
        tokio::spawn(js_runtime::ensure(http.clone()));

        // Pre-warm Arch 6 Zero-Python visitorData immediately (~115 ms)!
        self.arch6.prewarm(&http).await;

        Self::refresh_embedded_ytdlp(&http).await;

        // If Python + yt_dlp are already on disk, keep RAM at 0 MB until an Arch 5 fallback actually needs it.
        if Self::has_python_on_disk() || self.detect_python_with_ytdlp().await.is_some() {
            return;
        }
        if self.bootstrapping.swap(true, Ordering::SeqCst) {
            return;
        }

        let dir = Self::daemon_dir();
        let _ = tokio::fs::create_dir_all(&dir).await;

        let res: Result<(), String> = async {
            // Download Python 3.12.8 embeddable zip (~10.5 MB) and yt-dlp zipapp (~3.5 MB) in parallel!
            let py_fut = checksum::download(&http, PYTHON_URL, PYTHON_SHA256);
            let (py_res, yt_res) = tokio::join!(py_fut, Self::download_ytdlp_zipapp(&http));
            let py_bytes = py_res?;
            let ytdlp_bytes = yt_res?;

            let dir_c = dir.clone();
            tokio::task::spawn_blocking(move || -> Result<(), String> {
                // Extract python embed zip
                let cursor = std::io::Cursor::new(py_bytes);
                let mut archive = zip::ZipArchive::new(cursor).map_err(|e| e.to_string())?;
                for i in 0..archive.len() {
                    let mut file = archive.by_index(i).map_err(|e| e.to_string())?;
                    let out_path = dir_c.join(file.mangled_name());
                    if file.is_dir() {
                        std::fs::create_dir_all(&out_path).map_err(|e| e.to_string())?;
                    } else {
                        if let Some(p) = out_path.parent() {
                            std::fs::create_dir_all(p).map_err(|e| e.to_string())?;
                        }
                        let mut out_f = std::fs::File::create(&out_path).map_err(|e| e.to_string())?;
                        std::io::copy(&mut file, &mut out_f).map_err(|e| e.to_string())?;
                    }
                }

                // Save yt-dlp zipapp as yt_dlp.zip and add it to python312._pth!
                let ytdlp_zip_path = dir_c.join("yt_dlp.zip");
                std::fs::write(&ytdlp_zip_path, &ytdlp_bytes).map_err(|e| e.to_string())?;

                let pth_path = dir_c.join(PTH_FILE);
                // Written last: `is_embedded_complete` looks for yt_dlp.zip in it
                let pth_content = "python312.zip\nyt_dlp.zip\n.\nimport site\n";
                std::fs::write(&pth_path, pth_content).map_err(|e| e.to_string())?;
                Ok(())
            })
            .await
            .map_err(|e| e.to_string())??;

            Ok(())
        }
        .await;

        if res.is_ok() {
            *self.python.write().await = None; // look again right away
        }
        self.bootstrapping.store(false, Ordering::SeqCst);
    }

    async fn ensure_worker_spawned(&self) -> Result<(), String> {
        let mut guard = self.worker.lock().await;
        if guard.is_some() {
            return Ok(());
        }

        let py = self
            .detect_python_with_ytdlp()
            .await
            .ok_or_else(|| "Warm daemon Python not ready yet".to_string())?;

        let dir = Self::daemon_dir();
        tokio::fs::create_dir_all(&dir)
            .await
            .map_err(|e| e.to_string())?;
        let script_path = Self::worker_script_path();
        tokio::fs::write(&script_path, WORKER_SCRIPT)
            .await
            .map_err(|e| e.to_string())?;

        let mut cmd = Command::new(&py);
        #[cfg(target_os = "windows")]
        cmd.creation_flags(CREATE_NO_WINDOW_LOW_PRIO);
        cmd.arg("-u")
            .arg(&script_path)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true);

        let mut child = child_job::spawn(&mut cmd)
            .map_err(|e| format!("Failed to spawn warm yt_dlp daemon: {}", e))?;
        let mut stdin = child
            .stdin
            .take()
            .ok_or_else(|| "Failed to open daemon stdin".to_string())?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| "Failed to open daemon stdout".to_string())?;

        let pending_map = self.pending.clone();
        let worker_arc = self.worker.clone();
        let generation = self.next_id.fetch_add(1, Ordering::Relaxed);
        let (ready_tx, ready_rx) = oneshot::channel::<()>();
        tokio::spawn(async move {
            let mut reader = BufReader::new(stdout).lines();
            let mut ready_tx_opt = Some(ready_tx);
            while let Ok(Some(line)) = reader.next_line().await {
                if let Ok(resp) = serde_json::from_str::<WorkerResponse>(&line) {
                    if let Some(percent) = resp.progress {
                        if let Some(waiter) = pending_map.lock().await.get_mut(&resp.id) {
                            let speed = waiter.speed.update(Instant::now(), resp.downloaded);
                            let _ = waiter.progress.send((percent, speed));
                        }
                        continue;
                    }
                    if resp.id == 0 {
                        if let Some(tx) = ready_tx_opt.take() {
                            let _ = tx.send(());
                        }
                        continue;
                    }
                    let tx_opt = pending_map.lock().await.remove(&resp.id).map(|waiter| waiter.reply);
                    if let Some(tx) = tx_opt {
                        if resp.ok && (!resp.url.is_empty() || resp.entries.is_some() || resp.client.is_some()) {
                            let _ = tx.send(Ok(ExtractedStream {
                                url: resp.url,
                                headers: resp.headers,
                                filesize: resp.filesize,
                                ext: resp.ext,
                                entries: resp.entries,
                                client: resp.client,
                            }));
                        } else {
                            let _ = tx.send(Err(if resp.error.is_empty() {
                                "Daemon extraction failed".into()
                            } else {
                                resp.error
                            }));
                        }
                    }
                }
            }
            // Drop ready_tx BEFORE acquiring worker_arc lock to prevent AB-BA deadlock on early crash
            drop(ready_tx_opt.take());
            // Worker exited (e.g. after 5-min idle sleep) -> clear stale handle & fail waiters cleanly
            // A worker started in the meantime must not be stopped by this cleanup. Request ids only
            // grow, so the requests older than that worker are the ones that died with this one.
            let mut guard = worker_arc.lock().await;
            let newer = guard.as_ref().map(|w| w.generation).filter(|g| *g != generation);
            let mut exit_code = None;
            if newer.is_none() {
                if let Some(mut w) = guard.take() {
                    exit_code = w.child.try_wait().ok().flatten().and_then(|s| s.code());
                    let _ = w.child.start_kill();
                }
            }
            trace::event("worker_exit", json!({ "code": exit_code, "replaced": newer.is_some() }));
            let mut map = pending_map.lock().await;
            let orphaned: Vec<u64> = map.keys().copied().filter(|id| newer.is_none_or(|g| *id < g)).collect();
            for waiter in orphaned.iter().filter_map(|id| map.remove(id)) {
                let _ = waiter.reply.send(Err("Warm daemon exited".into()));
            }
        });

        match tokio::time::timeout(Duration::from_secs(8), ready_rx).await {
            Ok(Ok(())) => {}
            _ => {
                return Err("Warm daemon failed to initialize in time".into());
            }
        }
        // Python runs anyway now, so it may tell how the current yt-dlp introduces itself. Nobody waits for it.
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let (waiter, on_reply, _) = Waiter::new();
        self.pending.lock().await.insert(id, waiter);
        let _ = stdin.write_all(format!("{}
", json!({ "cmd": "client_config", "id": id })).as_bytes()).await;
        let arch6 = self.arch6.clone();
        tokio::spawn(async move {
            if let Ok(Ok(ExtractedStream { client: Some(found), .. })) = on_reply.await {
                arch6.update_config(&found);
            }
        });
        *guard = Some(RunningWorker {
            generation,
            stdin,
            child,
        });
        Ok(())
    }

    /// Gracefully stop the warm Python worker process (used on app exit / tray quit).
    pub async fn shutdown(&self) {
        let worker_opt = match tokio::time::timeout(
            Duration::from_millis(400),
            self.worker.lock(),
        )
        .await
        {
            Ok(mut guard) => guard.take(),
            Err(_) => None,
        };
        if let Some(mut w) = worker_opt {
            let _ = tokio::time::timeout(
                Duration::from_millis(250),
                async {
                    let _ = w.stdin.write_all(b"{\"cmd\":\"quit\"}\n").await;
                    let _ = w.stdin.flush().await;
                },
            )
            .await;
            let _ = w.child.kill().await;
        }
        let mut map = self.pending.lock().await;
        for (_, waiter) in map.drain() {
            let _ = waiter.reply.send(Err("Daemon shut down".into()));
        }
    }

    /// Extract direct CDN audio URL + headers using the warm in-RAM `yt_dlp` daemon (~0.75s, 0 spawns!).
    pub async fn extract_direct_stream(
        &self,
        page_url: &str,
        fast: bool,
        prefer_aac: bool,
        cancel: Option<&AtomicBool>,
    ) -> Result<ExtractedStream, String> {
        // Fast and full profile share this RPC, so it must fit a cold QuickJS solve (~20s)
        self.send_rpc(serde_json::json!({
            "cmd": "extract",
            "url": page_url,
            "fast": fast,
            "aac": prefer_aac,
            "qjs": js_runtime::installed().await.map(|p| p.to_string_lossy().to_string()),
        }), 45, cancel, |_, _| {})
        .await
    }

    /// yt-dlp search such as `ytsearch8:query`, without starting a process for every track.
    pub async fn search(&self, query: &str) -> Result<Vec<serde_json::Value>, String> {
        let found = self.send_rpc(serde_json::json!({ "cmd": "search", "url": query }), 20, None, |_, _| {}).await?;
        Ok(found.entries.unwrap_or_default())
    }

    /// Download directly inside the warm in-RAM `yt_dlp` daemon (~1.2s, 0 spawns, 0 %TEMP% unpack!).
    #[allow(clippy::too_many_arguments)]
    pub async fn download_in_daemon(
        &self,
        page_url: &str,
        dest_path: &Path,
        fast: bool,
        prefer_aac: bool,
        qjs: Option<&Path>,
        cancel: Option<&AtomicBool>,
        on_progress: impl Fn(f32, f32),
    ) -> Result<(), String> {
        // Own file per attempt: a timed-out download may still write for a moment.
        // Never ".part": yt-dlp drops that ending from a finished file, which then counts as missing.
        let part = dest_path.with_extension(format!("{}.tmp", uuid::Uuid::new_v4()));
        let res = self
            .send_rpc(
                serde_json::json!({
                    "cmd": "download",
                    "url": page_url,
                    "dest": part.to_string_lossy(),
                    "outtmpl": output_template(&part),
                    "fast": fast,
                    "aac": prefer_aac,
                    "qjs": qjs.map(|p| p.to_string_lossy()),
                }),
                // The full profile may spend ~20s on a cold QuickJS solve before downloading
                if fast { 45 } else { 70 },
                cancel,
                on_progress,
            )
            .await;
        if let Err(e) = res {
            let _ = tokio::fs::remove_file(&part).await;
            return Err(e);
        }
        tokio::fs::rename(&part, dest_path).await.map_err(|e| e.to_string())
    }

    async fn send_rpc(
        &self,
        mut payload: serde_json::Value,
        timeout_secs: u64,
        cancel: Option<&AtomicBool>,
        on_progress: impl Fn(f32, f32),
    ) -> Result<ExtractedStream, String> {
        self.ensure_worker_spawned().await?;
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        payload["id"] = json!(id);
        payload["timeout"] = json!(timeout_secs);
        let (waiter, rx, mut progress) = Waiter::new();
        self.pending.lock().await.insert(id, waiter);

        if let Err(e) = self.write_to_worker(&payload).await {
            self.pending.lock().await.remove(&id);
            return Err(format!("Daemon write failed: {}", e));
        }

        let never = AtomicBool::new(false);
        let report = async {
            while progress.changed().await.is_ok() {
                let (percent, mbps) = *progress.borrow_and_update();
                on_progress(percent, mbps);
            }
            std::future::pending::<()>().await // the answer is on its way
        };
        let gave_up = tokio::select! {
            r = tokio::time::timeout(Duration::from_secs(timeout_secs), rx) => match r {
                Ok(Ok(reply)) => return reply,
                _ => "Warm daemon RPC timed out",
            },
            _ = cancelled(cancel.unwrap_or(&never)) => "Cancelled",
            _ = report => unreachable!(),
        };
        // Only drop this request; the worker also serves other tracks
        self.pending.lock().await.remove(&id);
        let _ = self.write_to_worker(&json!({ "cmd": "drop", "id": id })).await;
        Err(gave_up.into())
    }

    async fn write_to_worker(&self, message: &serde_json::Value) -> std::io::Result<()> {
        let mut guard = self.worker.lock().await;
        let Some(worker) = guard.as_mut() else {
            return Err(std::io::Error::new(std::io::ErrorKind::BrokenPipe, "Worker not running"));
        };
        let res = worker.stdin.write_all(format!("{}\n", message).as_bytes()).await;
        if res.is_ok() {
            let _ = worker.stdin.flush().await;
        } else {
            *guard = None;
        }
        res
    }

    /// Unified Hyper-Engine download cascade:
    /// 1. Arch 6 (Zero-Python VISIONOS in pure Rust + &range= streaming, ~0.24s!)
    /// 2. Tuned Arch 5 (Warm daemon extract with -tv_samsung + &range= streaming)
    /// 3. Arch 4 (In-daemon yt_dlp download, 0 spawns)
    ///
    /// Arch 6 always comes first, because its refusal takes only ~0.1 s. A Python method that YouTube keeps
    /// refusing is left out for a minute.
    ///
    /// `prefer_aac`: take YouTube's AAC instead of Opus, for an M4A that is not encoded again.
    pub async fn fast_download_audio<F>(
        &self,
        http: &Client,
        page_url: &str,
        dest_path: &Path,
        prefer_aac: bool,
        cancel: Arc<AtomicBool>,
        on_progress: F,
    ) -> Result<(), String>
    where
        F: Fn(f32, f32) + Send + Sync,
    {
        let step = |tier: &str, since: Instant, error: Option<&String>| {
            trace::event("tier", json!({ "tier": tier, "ms": trace::ms(since), "error": error }));
        };

        // Other sites may offer only a weak M4A next to better audio
        let prefer_aac = prefer_aac && extract_youtube_video_id(page_url).is_some();

        // Tier 1: Arch 6 Zero-Python VISIONOS (YouTube / YT Music only — SoundCloud & other sites skip cleanly!)
        // The file server refuses some guest sessions with 403 for every file, while a new session on the
        // same connection works, so a refused transfer is retried with a new session. Other transfer
        // errors (a stalled part) get one more try with a new file address.
        for attempt in 0..3 {
            let t = Instant::now();
            let a6 = tokio::select! {
                res = self.arch6.extract_visionos(http, page_url, prefer_aac) => res,
                _ = cancelled(&cancel) => return Err("Cancelled".into()),
            };
            step("a_extract", t, a6.as_ref().err());
            let a6 = match a6 {
                Ok(a6) => a6,
                Err(e) if e.contains(AGE_RESTRICTED) => return Err(e),
                Err(_) => break,
            };
            let t = Instant::now();
            let source = RangeSource {
                url: &a6.url,
                content_length: a6.content_length,
                user_agent: &a6.user_agent,
                extra_headers: &HashMap::new(),
            };
            let res = download_query_range_streaming(http, source, dest_path, &cancel, &on_progress).await;
            step("a_transfer", t, res.as_ref().err());
            let Err(err) = res else { return Ok(()) };
            let _ = tokio::fs::remove_file(dest_path).await;
            if cancel.load(Ordering::Relaxed) {
                return Err("Cancelled".into());
            }
            if err.contains("HTTP 403") {
                self.arch6.discard_visitor_data(&a6.visitor).await;
            } else if attempt > 0 {
                break;
            }
        }
        if cancel.load(Ordering::Relaxed) {
            return Err("Cancelled".into());
        }

        // Only YouTube refuses a whole method; other pages fail for their own reasons
        let is_youtube = extract_youtube_video_id(page_url).is_some();
        let may_try = |tier: usize, name: &str| {
            let attempt = if is_youtube { self.tiers[tier].may_try() } else { Some(Attempt { is_probe: false }) };
            if attempt.is_none() {
                trace::event("tier_skipped", json!({ "tier": name }));
            }
            attempt
        };
        let record = |tier: usize, attempt: Attempt, outcome: Outcome| {
            if is_youtube {
                self.tiers[tier].record(attempt, outcome);
            }
        };

        // Tier 2: Tuned Arch 5 (Warm daemon extract + &range= streaming)
        if let Some(attempt) = may_try(0, "b") {
            let t = Instant::now();
            let stream = self.extract_direct_stream(page_url, true, prefer_aac, Some(&cancel)).await;
            step("b_extract", t, stream.as_ref().err());
            let res = match stream {
                Ok(stream) => {
                    let t = Instant::now();
                    let user_agent = stream.headers.get("User-Agent").or_else(|| stream.headers.get("user-agent"));
                    let source = RangeSource {
                        url: &stream.url,
                        content_length: stream.filesize,
                        user_agent: user_agent.map_or(UA_VISIONOS, String::as_str),
                        extra_headers: &stream.headers,
                    };
                    let res = download_query_range_streaming(http, source, dest_path, &cancel, &on_progress).await;
                    step("b_transfer", t, res.as_ref().err());
                    res
                }
                Err(e) => Err(e),
            };
            record(0, attempt, Outcome::of(&res));
            if res.is_ok() {
                return Ok(());
            }
            let _ = tokio::fs::remove_file(dest_path).await;
            if cancel.load(Ordering::Relaxed) {
                return Err("Cancelled".into());
            }
        }

        // Tier 3: Instant Arch 4 fallback inside the SAME warm daemon (~1.2s, 0 spawns!), then with a JS runtime
        for (tier, name) in [(1, "c_fast"), (2, "c_full")] {
            let Some(attempt) = may_try(tier, name) else { continue };
            let is_fast = tier == 1;
            let qjs = if is_fast { None } else { js_runtime::for_full_profile(http, page_url).await };
            let t = Instant::now();
            let res = self.download_in_daemon(page_url, dest_path, is_fast, prefer_aac, qjs.as_deref(), Some(&cancel), &on_progress).await;
            step(name, t, res.as_ref().err());
            record(tier, attempt, Outcome::of(&res));
            if res.is_ok() {
                on_progress(100.0, 0.0);
                return Ok(());
            }
            let _ = tokio::fs::remove_file(dest_path).await;
            if cancel.load(Ordering::Relaxed) {
                return Err("Cancelled".into());
            }
        }
        Err("Arch 6 / Warm daemon failed".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_a_refused_method_is_left_out_and_tried_again_by_one_track() {
        let refused: Result<(), String> = Err("HTTP Error 403: Forbidden".into());
        assert_eq!(Outcome::of(&refused), Outcome::Refused);
        assert_eq!(Outcome::of::<()>(&Err("Video unavailable".into())), Outcome::Unclear);
        assert_eq!(Outcome::of::<()>(&Err("Cancelled".into())), Outcome::Unclear);
        assert_eq!(Outcome::of(&Ok(())), Outcome::Worked);

        let tier = TierHealth::default();
        let try_once = |outcome| tier.record(tier.may_try().expect("not paused"), outcome);
        for outcome in [Outcome::Refused, Outcome::Refused, Outcome::Unclear, Outcome::Worked, Outcome::Refused, Outcome::Refused] {
            try_once(outcome);
        }
        let late = tier.may_try().unwrap();
        try_once(Outcome::Refused);
        assert!(tier.may_try().is_none(), "three in a row");
        tier.record(late, Outcome::Unclear);
        assert!(tier.may_try().is_none(), "only the probe can end a pause without a clear result");

        let pause_is_over = || tier.0.lock().unwrap().paused_until = Some(Instant::now());
        pause_is_over();
        let probe = tier.may_try().unwrap();
        assert!(probe.is_probe && tier.may_try().is_none(), "one track at a time");
        tier.record(probe, Outcome::Refused);
        assert!(tier.may_try().is_none());

        pause_is_over();
        try_once(Outcome::Unclear);
        try_once(Outcome::Worked);
        assert!(!tier.may_try().unwrap().is_probe && !tier.may_try().unwrap().is_probe, "open for everybody again");
    }

    #[test]
    fn test_only_a_finished_python_installation_counts() {
        let dir = tempfile::tempdir().unwrap();
        for name in ["python.exe", "yt_dlp.zip"] {
            std::fs::write(dir.path().join(name), "x").unwrap();
        }
        std::fs::write(dir.path().join(PTH_FILE), "python312.zip\n.\n").unwrap();
        assert!(!is_embedded_complete(dir.path()), "unpacking was cut short");
        std::fs::write(dir.path().join(PTH_FILE), "python312.zip\nyt_dlp.zip\n.\n").unwrap();
        assert!(is_embedded_complete(dir.path()));
        std::fs::remove_file(dir.path().join("yt_dlp.zip")).unwrap();
        assert!(!is_embedded_complete(dir.path()));
    }

    #[test]
    fn test_a_method_that_mostly_fails_is_paused_too() {
        let tier = TierHealth::default();
        let mut results = [true, true, false, true, true, false, true].into_iter();
        while let Some(refused) = results.next() {
            tier.record(tier.may_try().expect("fewer than five"), if refused { Outcome::Refused } else { Outcome::Worked });
        }
        assert!(tier.may_try().is_none());
    }

    #[test]
    fn test_progress_lines_differ_from_answers() {
        let line: WorkerResponse = serde_json::from_str(r#"{"id": 7, "progress": 42.5, "downloaded": 2097152}"#).unwrap();
        assert_eq!((line.id, line.progress, line.downloaded), (7, Some(42.5), 2_097_152));
        let line: WorkerResponse = serde_json::from_str(r#"{"id": 7, "ok": false, "error": "x"}"#).unwrap();
        assert_eq!((line.progress, line.ok), (None, false));
    }

    /// Needs Python with yt_dlp, but no internet.
    #[tokio::test]
    #[ignore]
    async fn test_worker_reports_progress_while_a_search_goes_on() {
        use tokio::io::AsyncReadExt;
        // 3 s for 3 MB
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/a.mp3", listener.local_addr().unwrap());
        tokio::spawn(async move {
            while let Ok((mut stream, _)) = listener.accept().await {
                tokio::spawn(async move {
                    let _ = stream.read(&mut [0; 4096]).await;
                    let _ = stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: audio/mpeg\r\nContent-Length: 3000000\r\nConnection: close\r\n\r\n").await;
                    for _ in 0..30 {
                        if stream.write_all(&[1; 100_000]).await.is_err() {
                            break;
                        }
                        tokio::time::sleep(Duration::from_millis(100)).await;
                    }
                });
            }
        });
        let dir = tempfile::tempdir().unwrap();
        let daemon = Arc::new(WarmYtDlpDaemon::new());
        // More slow downloads than threads of the old common pool
        let downloads: Vec<_> = (0..6)
            .map(|i| {
                let (daemon, url, dest) = (daemon.clone(), url.clone(), dir.path().join(format!("{i}.raw")));
                tokio::spawn(async move {
                    let seen = std::sync::Mutex::new(Vec::new());
                    daemon.download_in_daemon(&url, &dest, true, false, None, None, |pct, mbps| seen.lock().unwrap().push((pct, mbps))).await.unwrap();
                    seen.into_inner().unwrap()
                })
            })
            .collect();
        tokio::time::sleep(Duration::from_millis(1500)).await;
        let started = Instant::now();
        // Refused at once, but only a free thread can say so
        assert!(daemon.extract_direct_stream("http://127.0.0.1:1/x", false, false, None).await.is_err());
        assert!(!downloads.iter().any(|d| d.is_finished()), "answered after {:?}", started.elapsed());
        for download in downloads {
            let (seen, speeds): (Vec<f32>, Vec<f32>) = download.await.unwrap().into_iter().unzip();
            // It is 1 MB/s, also in the first blocks
            assert!(speeds.iter().any(|s| *s > 0.5) && speeds.iter().all(|s| *s < 2.0), "{speeds:?}");
            assert!(seen.len() >= 3 && seen.is_sorted() && seen.iter().any(|p| (20.0..80.0).contains(p)), "{seen:?}");
        }
        let found = daemon.send_rpc(json!({ "cmd": "client_config" }), 20, None, |_, _| {}).await.unwrap().client.unwrap();
        assert_eq!((&found["client"]["clientName"], &found["number"]), (&json!("VISIONOS"), &json!(101)));
        daemon.shutdown().await;
    }

    #[tokio::test]
    #[ignore]
    async fn test_live_python_matches_pinned_sum() {
        assert!(checksum::download(&Client::new(), PYTHON_URL, PYTHON_SHA256).await.is_ok());
    }

    /// Needs Python with yt_dlp, but no internet.
    #[tokio::test]
    #[ignore]
    async fn test_worker_download_arrives_under_its_name() {
        let base = checksum::serve_for_test(vec![("a.mp3", vec![1; 50_000])]).await;
        let dir = tempfile::tempdir().unwrap();
        let dest = dir.path().join("a.raw");
        let daemon = WarmYtDlpDaemon::new();
        daemon.download_in_daemon(&format!("{base}/a.mp3"), &dest, true, false, None, None, |_, _| {}).await.unwrap();
        daemon.shutdown().await;
        assert_eq!(std::fs::metadata(&dest).unwrap().len(), 50_000);
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1);
    }

    #[tokio::test]
    #[ignore]
    async fn test_live_worker_search() {
        let daemon = WarmYtDlpDaemon::new();
        for (round, query) in ["ytsearch8:Radiohead Airbag", "ytsearch8:Radiohead Lucky", "scsearch8:Flume Never Be Like You"].iter().enumerate() {
            let started = Instant::now();
            let found = daemon.search(query).await.expect("the worker must answer");
            println!("{} {}: {} results in {} ms", round, query, found.len(), started.elapsed().as_millis());
            assert!(found.len() >= 3);
            assert!(found.iter().all(|e| e["title"].is_string() && e["duration"].as_f64().is_some()), "{:?}", found[0]);
        }
        daemon.shutdown().await;
    }

    #[tokio::test]
    #[ignore]
    async fn test_live_arch5_end_to_end() {
        let http = Client::new();
        let t_match = std::time::Instant::now();
        let matched = crate::universal::ytdlp::resolve_ytmatch_url(&http, None, "spazma|||da da da(żyje dla rapu)|||98", &[])
            .await
            .expect("ytmatch failed")
            .url;
        println!("YTMATCH OK in {:.2}s: {}", t_match.elapsed().as_secs_f32(), matched);
        let daemon = Arc::new(WarmYtDlpDaemon::new());
        let tmp = std::env::temp_dir().join("phazmo_live_arch5_test.raw");
        let t1 = std::time::Instant::now();
        daemon
            .fast_download_audio(&http, &matched, &tmp, false, Arc::new(AtomicBool::new(false)), |_, _| {})
            .await
            .expect("fast_download_audio failed");
        let sz = std::fs::metadata(&tmp).unwrap().len();
        let _ = std::fs::remove_file(&tmp);
        println!("HYPER-ENGINE DL OK in {:.2}s: {} bytes", t1.elapsed().as_secs_f32(), sz);
    }
}
