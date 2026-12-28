use crate::trace;
use crate::universal::arch6::{download_query_range_streaming, Arch6Client, RangeSource, AGE_RESTRICTED, TRY_LATER, UA_VISIONOS};
use crate::universal::cancelled;
use crate::universal::checksum;
use crate::universal::js_runtime;
use crate::universal::ytdlp::is_ytdlp_fresh;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Instant;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, Command};
use tokio::sync::{oneshot, Mutex, RwLock};

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW_LOW_PRIO: u32 = 0x08000000 | 0x00004000; // CREATE_NO_WINDOW | BELOW_NORMAL_PRIORITY_CLASS

/// Without `yt_dlp_ejs` yt-dlp cannot solve YouTube's challenges and every full attempt costs ~9 s for nothing.
const PYTHON_CHECK: &str = "import yt_dlp, yt_dlp_ejs";

const PYTHON_URL: &str = "https://www.python.org/ftp/python/3.12.8/python-3.12.8-embed-amd64.zip";
/// From the SBOM and the Sigstore bundle that python.org publishes next to this file.
const PYTHON_SHA256: &str = "8d3f33be9eb810f23c102f08475af2854e50484b8e4e06275e937be61ce3d2fb";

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
IDLE_SECS = 300
write_lock = threading.Lock()
last_activity = [time.monotonic()]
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
        if time.monotonic() - last_activity[0] > IDLE_SECS:
            os._exit(0)

threading.Thread(target=idle_watchdog, daemon=True).start()

# yt-dlp prefers Node.js and uses QuickJS when Node is missing or too old.
# ejs:github is only fetched when this Python has no yt_dlp_ejs package.
def js_opts(qjs):
    runtimes = {"node": {}}
    if qjs:
        runtimes["quickjs"] = {"path": qjs}
    return {"js_runtimes": runtimes, "remote_components": ["ejs:github"]}

def get_ydl(profile, qjs=None):
    key = f"{profile}|{qjs or ''}"
    inst = getattr(_tls, key, None)
    if inst is not None:
        return inst
    if profile == "search":
        inst = yt_dlp.YoutubeDL({"quiet": True, "no_warnings": True, "logger": _NullLogger(), "extract_flat": True,
                                 "skip_download": True, "socket_timeout": 10, "source_address": "0.0.0.0"})
        setattr(_tls, key, inst)
        return inst
    base = {
        "format": FMT,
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

def download(rid, url, dest, fast, qjs, timeout):
    deadline = time.monotonic() + timeout
    def give_up(p):
        # Nobody waits for this download any more, or YouTube throttles it: free the thread
        if rid in dropped or time.monotonic() > deadline:
            raise yt_dlp.utils.DownloadCancelled("timed out")
        if p.get("status") == "downloading" and (p.get("elapsed") or 0) > 6 and (p.get("speed") or 1e9) < 100_000:
            raise yt_dlp.utils.DownloadCancelled("throttled")
    opts = {
        "progress_hooks": [give_up],
        "socket_timeout": 10,
        "format": FMT,
        "quiet": True,
        "no_warnings": True,
        "noprogress": True,
        "logger": _NullLogger(),
        "noplaylist": True,
        "nopart": True,
        "source_address": "0.0.0.0",
        "concurrent_fragment_downloads": 4,
        "outtmpl": dest,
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

def extract(url, fast, qjs):
    # Two-stage extract: fast tuned profile first (skips tv_samsung + webpage), fallback to full profile
    info = None
    if fast and ("youtube.com" in url or "youtu.be" in url):
        try:
            info = get_ydl("yt_fast").extract_info(url, download=False)
        except Exception:
            info = None
    if info is None:
        info = get_ydl("yt_full", qjs).extract_info(url, download=False)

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

def handle_request(req):
    rid = req.get("id")
    cmd = req.get("cmd", "extract")
    url = req.get("url", "")
    fast = bool(req.get("fast", True))
    dest = req.get("dest", "")
    try:
        if cmd == "download":
            reply = download(rid, url, dest, fast, req.get("qjs"), req.get("timeout", 60))
        elif cmd == "search":
            reply = search(url)
        else:
            reply = extract(url, fast, req.get("qjs"))
    except Exception as e:
        reply = {"ok": False, "error": str(e)[:280]}
    # Only this process can delete the unfinished file: Windows keeps it locked while the download still runs
    if dest and (rid in dropped or not reply["ok"]):
        try:
            os.remove(dest)
        except OSError:
            pass
    dropped.discard(rid)
    send({"id": rid, **reply})

pool = ThreadPoolExecutor(max_workers=6)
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
    pool.submit(handle_request, req)
"#;

/// Error of `fast_download_audio` when only the full yt-dlp.exe profile is worth trying.
pub const NEEDS_FULL_PROFILE: &str = "YouTube refuses the fast ways for now";

/// While YouTube refuses this connection, some steps fail every time (measured: 80 of 80 downloads in the worker
/// after a 403, 87 of 87 with its full profile) and cost about 14 s per track.
fn is_dead_end(refused: bool, step: &str, error: &str) -> bool {
    refused && match step {
        "b_transfer" => error.contains("HTTP 403"),
        "c_fast" => true,
        _ => false,
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExtractedStream {
    pub url: String,
    pub headers: HashMap<String, String>,
    pub filesize: u64,
    pub ext: String,
    /// Results of a search request.
    #[serde(default)]
    pub entries: Option<Vec<serde_json::Value>>,
}

#[derive(Debug, Deserialize)]
struct WorkerResponse {
    id: u64,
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
    error: String,
}

struct RunningWorker {
    generation: u64,
    stdin: ChildStdin,
    child: Child,
}

type Waiter = oneshot::Sender<Result<ExtractedStream, String>>;

/// How long a computer without a usable Python is not asked again; the check starts two processes (~0.5s).
const NO_PYTHON_PAUSE: std::time::Duration = std::time::Duration::from_secs(60);

/// Persistent warm `yt_dlp` JSON-RPC worker pool kept in RAM during active use,
/// with automatic 5-minute idle sleep (0 MB RAM in System Tray) and zero-config
/// portable Python bootstrap for Windows machines without Python installed.
pub struct WarmYtDlpDaemon {
    pub arch6: Arch6Client,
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
            arch6: Arch6Client::new(),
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

    /// Our portable embedded Python if it is installed, or a system `python` that has `yt_dlp`.
    async fn detect_python_with_ytdlp(&self) -> Option<PathBuf> {
        match &*self.python.read().await {
            Some((_, Some(exe))) if exe.exists() || exe.as_os_str() == "python" => return Some(exe.clone()),
            Some((at, None)) if at.elapsed() < NO_PYTHON_PAUSE => return None,
            _ => {}
        }
        let embedded = Self::daemon_dir().join("python.exe");
        let mut found = None;
        for exe in [embedded, PathBuf::from("python")] {
            if exe.is_absolute() && !exe.exists() {
                continue;
            }
            let mut cmd = Command::new(&exe);
            #[cfg(target_os = "windows")]
            cmd.creation_flags(CREATE_NO_WINDOW_LOW_PRIO);
            cmd.kill_on_drop(true);
            if cmd.args(["-c", PYTHON_CHECK]).output().await.is_ok_and(|out| out.status.success()) {
                found = Some(exe);
                break;
            }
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
        let _ = checksum::replace_file(&zip, &bytes).await;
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
        if self.detect_python_with_ytdlp().await.is_some() {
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

                let pth_path = dir_c.join("python312._pth");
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

        let mut child = cmd
            .spawn()
            .map_err(|e| format!("Failed to spawn warm yt_dlp daemon: {}", e))?;
        let stdin = child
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
                    if resp.id == 0 {
                        if let Some(tx) = ready_tx_opt.take() {
                            let _ = tx.send(());
                        }
                        continue;
                    }
                    let tx_opt = pending_map.lock().await.remove(&resp.id);
                    if let Some(tx) = tx_opt {
                        if resp.ok && (!resp.url.is_empty() || resp.entries.is_some()) {
                            let _ = tx.send(Ok(ExtractedStream {
                                url: resp.url,
                                headers: resp.headers,
                                filesize: resp.filesize,
                                ext: resp.ext,
                                entries: resp.entries,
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
            for tx in orphaned.iter().filter_map(|id| map.remove(id)) {
                let _ = tx.send(Err("Warm daemon exited".into()));
            }
        });

        match tokio::time::timeout(std::time::Duration::from_secs(8), ready_rx).await {
            Ok(Ok(())) => {}
            _ => {
                return Err("Warm daemon failed to initialize in time".into());
            }
        }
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
            std::time::Duration::from_millis(400),
            self.worker.lock(),
        )
        .await
        {
            Ok(mut guard) => guard.take(),
            Err(_) => None,
        };
        if let Some(mut w) = worker_opt {
            let _ = tokio::time::timeout(
                std::time::Duration::from_millis(250),
                async {
                    let _ = w.stdin.write_all(b"{\"cmd\":\"quit\"}\n").await;
                    let _ = w.stdin.flush().await;
                },
            )
            .await;
            let _ = w.child.kill().await;
        }
        let mut map = self.pending.lock().await;
        for (_, tx) in map.drain() {
            let _ = tx.send(Err("Daemon shut down".into()));
        }
    }

    /// Extract direct CDN audio URL + headers using the warm in-RAM `yt_dlp` daemon (~0.75s, 0 spawns!).
    pub async fn extract_direct_stream(
        &self,
        page_url: &str,
        fast: bool,
        cancel: Option<&AtomicBool>,
    ) -> Result<ExtractedStream, String> {
        // Fast and full profile share this RPC, so it must fit a cold QuickJS solve (~20s)
        self.send_rpc(serde_json::json!({
            "cmd": "extract",
            "url": page_url,
            "fast": fast,
            "qjs": js_runtime::installed().await.map(|p| p.to_string_lossy().to_string()),
        }), 45, cancel)
        .await
    }

    /// yt-dlp search such as `ytsearch8:query`, without starting a process for every track.
    pub async fn search(&self, query: &str) -> Result<Vec<serde_json::Value>, String> {
        let found = self.send_rpc(serde_json::json!({ "cmd": "search", "url": query }), 20, None).await?;
        Ok(found.entries.unwrap_or_default())
    }

    /// Download directly inside the warm in-RAM `yt_dlp` daemon (~1.2s, 0 spawns, 0 %TEMP% unpack!).
    pub async fn download_in_daemon(
        &self,
        page_url: &str,
        dest_path: &Path,
        fast: bool,
        qjs: Option<&Path>,
        cancel: Option<&AtomicBool>,
    ) -> Result<(), String> {
        // Own file per attempt: a timed-out download may still write for a moment.
        // Never ".part": yt-dlp drops that ending from a finished file, which then counts as missing.
        let part = dest_path.with_extension(format!("{}.tmp", uuid::Uuid::new_v4()));
        let res = self
            .send_rpc(
                serde_json::json!({
                    "cmd": "download",
                    "url": page_url,
                    "dest": part.to_string_lossy().to_string(),
                    "fast": fast,
                    "qjs": qjs.map(|p| p.to_string_lossy()),
                }),
                // The full profile may spend ~20s on a cold QuickJS solve before downloading
                if fast { 45 } else { 70 },
                cancel,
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
    ) -> Result<ExtractedStream, String> {
        self.ensure_worker_spawned().await?;
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        payload["id"] = json!(id);
        payload["timeout"] = json!(timeout_secs);
        let (tx, rx) = oneshot::channel();
        self.pending.lock().await.insert(id, tx);

        if let Err(e) = self.write_to_worker(&payload).await {
            self.pending.lock().await.remove(&id);
            return Err(format!("Daemon write failed: {}", e));
        }

        let never = AtomicBool::new(false);
        let gave_up = tokio::select! {
            r = tokio::time::timeout(std::time::Duration::from_secs(timeout_secs), rx) => match r {
                Ok(Ok(reply)) => return reply,
                _ => "Warm daemon RPC timed out",
            },
            _ = cancelled(cancel.unwrap_or(&never)) => "Cancelled",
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
    pub async fn fast_download_audio<F>(
        &self,
        http: &Client,
        page_url: &str,
        dest_path: &Path,
        cancel: Arc<AtomicBool>,
        on_progress: F,
    ) -> Result<(), String>
    where
        F: Fn(f32, f32) + Send + Sync,
    {
        let step = |tier: &str, since: Instant, error: Option<&String>| {
            trace::event("tier", json!({ "tier": tier, "ms": trace::ms(since), "error": error }));
        };

        // Tier 1: Arch 6 Zero-Python VISIONOS (YouTube / YT Music only — SoundCloud & other sites skip cleanly!)
        // The file server refuses some guest sessions with 403 for every file, while a new session on the
        // same connection works, so a refused transfer is retried with a new session. Other transfer
        // errors (a stalled part) get one more try with a new file address.
        let mut refused = false;
        for attempt in 0..3 {
            let t = Instant::now();
            let a6 = tokio::select! {
                res = self.arch6.extract_visionos(http, page_url) => res,
                _ = cancelled(&cancel) => return Err("Cancelled".into()),
            };
            step("a_extract", t, a6.as_ref().err());
            let a6 = match a6 {
                Ok(a6) => a6,
                Err(e) if e.contains(AGE_RESTRICTED) => return Err(e),
                Err(e) => {
                    refused = e.contains(TRY_LATER);
                    break;
                }
            };
            let t = Instant::now();
            let source = RangeSource {
                url: &a6.url,
                content_length: a6.content_length,
                user_agent: UA_VISIONOS,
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

        // Tier 2: Tuned Arch 5 (Warm daemon extract + &range= streaming)
        let t = Instant::now();
        let stream = self.extract_direct_stream(page_url, true, Some(&cancel)).await;
        step("b_extract", t, stream.as_ref().err());
        if let Ok(stream) = stream {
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
            let Err(err) = res else { return Ok(()) };
            let _ = tokio::fs::remove_file(dest_path).await;
            if is_dead_end(refused, "b_transfer", &err) && !cancel.load(Ordering::Relaxed) {
                return Err(NEEDS_FULL_PROFILE.into());
            }
        }
        if cancel.load(Ordering::Relaxed) {
            return Err("Cancelled".into());
        }

        // Tier 3: Instant Arch 4 fallback inside the SAME warm daemon (~1.2s, 0 spawns!)
        let t = Instant::now();
        let res = self.download_in_daemon(page_url, dest_path, true, None, Some(&cancel)).await;
        step("c_fast", t, res.as_ref().err());
        let Err(err) = res else {
            on_progress(100.0, 0.0);
            return Ok(());
        };
        let _ = tokio::fs::remove_file(dest_path).await;
        if cancel.load(Ordering::Relaxed) {
            return Err("Cancelled".into());
        }
        if is_dead_end(refused, "c_fast", &err) {
            return Err(NEEDS_FULL_PROFILE.into());
        }
        let qjs = js_runtime::for_full_profile(http, page_url).await;
        let t = Instant::now();
        let res = self.download_in_daemon(page_url, dest_path, false, qjs.as_deref(), Some(&cancel)).await;
        step("c_full", t, res.as_ref().err());
        if res.is_ok() {
            on_progress(100.0, 0.0);
            return Ok(());
        }
        let _ = tokio::fs::remove_file(dest_path).await;
        Err("Arch 6 / Warm daemon failed".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_only_a_refused_connection_skips_steps() {
        assert!(is_dead_end(true, "b_transfer", "Arch6 CDN HTTP 403"));
        assert!(is_dead_end(true, "c_fast", "daemon download produced empty file"));
        // A stalled file says nothing about the next step
        assert!(!is_dead_end(true, "b_transfer", "Arch6 range 0-9 connect/send timed out"));
        assert!(!is_dead_end(false, "b_transfer", "Arch6 CDN HTTP 403"));
        assert!(!is_dead_end(false, "c_fast", "daemon download produced empty file"));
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
        daemon.download_in_daemon(&format!("{base}/a.mp3"), &dest, true, None, None).await.unwrap();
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
            .fast_download_audio(&http, &matched, &tmp, Arc::new(AtomicBool::new(false)), |_, _| {})
            .await
            .expect("fast_download_audio failed");
        let sz = std::fs::metadata(&tmp).unwrap().len();
        let _ = std::fs::remove_file(&tmp);
        println!("HYPER-ENGINE DL OK in {:.2}s: {} bytes", t1.elapsed().as_secs_f32(), sz);
    }
}
