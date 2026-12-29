//! Managed QuickJS-ng runtime. yt-dlp needs a JavaScript runtime for every YouTube client except
//! visionos; Node.js is preferred when installed (yt-dlp ranks it higher), this covers everyone else.

use crate::universal::checksum::{self, sha256_hex};
use reqwest::Client;
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::time::{Duration, Instant, SystemTime};
use tokio::sync::Mutex;

const QJS_URL: &str =
    "https://github.com/quickjs-ng/quickjs/releases/download/v0.19.0/qjs-windows-x86_64.exe";
const QJS_SIZE: usize = 1_979_896;
const QJS_SHA256: &str = "b1315b129faab4fd7fa466946289f33446917476e86cbb5ad523124318e6628c";

/// Longest a download may wait for a missing runtime (the install itself continues in the background).
const MAX_WAIT: Duration = Duration::from_secs(10);
/// After a failed install, do not make every queued track wait for another attempt.
const RETRY_COOLDOWN: Duration = Duration::from_secs(60);

/// Serializes installs and remembers when the last one failed.
static INSTALL: Mutex<Option<Instant>> = Mutex::const_new(None);

fn qjs_path() -> PathBuf {
    crate::universal::ytdlp::local_ytdlp_path().with_file_name("qjs.exe")
}

fn is_pinned_build(bytes: &[u8]) -> bool {
    bytes.len() == QJS_SIZE && sha256_hex(bytes) == QJS_SHA256
}

/// Path, size and time of change of a file that passed the check.
type Stamp = (PathBuf, u64, SystemTime);

static CHECKED: OnceLock<std::sync::Mutex<Option<Stamp>>> = OnceLock::new();

/// Hashes the file only when it is not the one that passed last time.
fn check_once(path: PathBuf, is_intact: impl FnOnce(&[u8]) -> bool) -> Option<PathBuf> {
    let meta = std::fs::metadata(&path).ok()?;
    let stamp = (path, meta.len(), meta.modified().ok()?);
    let checked = CHECKED.get_or_init(Default::default);
    if checked.lock().unwrap_or_else(|e| e.into_inner()).as_ref() == Some(&stamp) {
        return Some(stamp.0);
    }
    if !is_intact(&std::fs::read(&stamp.0).ok()?) {
        return None;
    }
    let path = stamp.0.clone();
    *checked.lock().unwrap_or_else(|e| e.into_inner()) = Some(stamp);
    Some(path)
}

/// Returns `path` only if the file there is the intact pinned build.
async fn verified(path: &Path) -> Option<PathBuf> {
    let path = path.to_path_buf();
    tokio::task::spawn_blocking(move || check_once(path, is_pinned_build)).await.ok()?
}

async fn install(http: &Client, path: &Path) -> Result<(), String> {
    let bytes = checksum::download(http, QJS_URL, QJS_SHA256).await?;
    checksum::replace_file(path, &bytes).await
}

async fn ensure_at(http: &Client, path: &Path) -> Option<PathBuf> {
    if !cfg!(target_os = "windows") {
        return None;
    }
    if let Some(p) = verified(path).await {
        return Some(p);
    }
    let mut last_failure = INSTALL.lock().await;
    // Re-check after acquiring the lock in case another task just installed it
    if let Some(p) = verified(path).await {
        return Some(p);
    }
    if last_failure.is_some_and(|t| t.elapsed() < RETRY_COOLDOWN) {
        return None;
    }
    let ok = install(http, path).await.is_ok();
    *last_failure = (!ok).then(Instant::now);
    ok.then(|| path.to_path_buf())
}

/// Download QuickJS once if it is missing or damaged. `None` when that is not possible right now.
pub async fn ensure(http: Client) -> Option<PathBuf> {
    ensure_at(&http, &qjs_path()).await
}

/// The runtime if it is already installed; never touches the network.
pub async fn installed() -> Option<PathBuf> {
    verified(&qjs_path()).await
}

/// The runtime for a full-profile yt-dlp attempt, waiting briefly if YouTube needs it and it is missing.
pub async fn for_full_profile(http: &Client, page_url: &str) -> Option<PathBuf> {
    if !(page_url.contains("youtube.com") || page_url.contains("youtu.be")) {
        return installed().await;
    }
    // Spawned so that a slow install outlives the wait instead of restarting for every track
    let task = tokio::spawn(ensure(http.clone()));
    tokio::time::timeout(MAX_WAIT, task).await.ok()?.ok()?
}

/// yt-dlp.exe arguments enabling Node.js plus the managed QuickJS fallback.
pub fn ytdlp_args(qjs: Option<&Path>) -> Vec<OsString> {
    let mut args: Vec<OsString> = vec!["--js-runtimes".into(), "node".into()];
    if let Some(path) = qjs {
        let mut value = OsString::from("quickjs:");
        value.push(path);
        args.extend(["--js-runtimes".into(), value]);
    }
    args.extend(["--remote-components".into(), "ejs:github".into()]);
    args
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_anything_but_the_pinned_build() {
        assert!(!is_pinned_build(b""));
        assert!(!is_pinned_build(&vec![0u8; QJS_SIZE]));
    }

    #[tokio::test]
    async fn damaged_or_missing_file_is_not_used() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("qjs.exe");
        assert_eq!(verified(&path).await, None);
        std::fs::write(&path, b"MZ truncated").unwrap();
        assert_eq!(verified(&path).await, None);
    }

    #[test]
    fn an_unchanged_file_is_hashed_once() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("qjs.exe");
        std::fs::write(&path, b"first").unwrap();
        let hashed = std::cell::Cell::new(0);
        let check = |good: bool| {
            check_once(path.clone(), |_| {
                hashed.set(hashed.get() + 1);
                good
            })
        };
        assert_eq!((check(false), check(true), hashed.get()), (None, Some(path.clone()), 2), "a failure is not kept");
        assert_eq!((check(false), hashed.get()), (Some(path.clone()), 2));
        std::fs::write(&path, b"changed").unwrap();
        assert_eq!((check(false), hashed.get()), (None, 3));
        std::fs::remove_file(&path).unwrap();
        assert_eq!((check(true), hashed.get()), (None, 3));
    }

    #[test]
    fn builds_ytdlp_args_with_and_without_quickjs() {
        assert_eq!(
            ytdlp_args(None),
            ["--js-runtimes", "node", "--remote-components", "ejs:github"]
        );
        assert_eq!(
            ytdlp_args(Some(Path::new(r"C:\Users\Jan K\bin\qjs.exe"))),
            [
                "--js-runtimes",
                "node",
                "--js-runtimes",
                r"quickjs:C:\Users\Jan K\bin\qjs.exe",
                "--remote-components",
                "ejs:github",
            ]
        );
    }

    #[tokio::test]
    #[ignore]
    async fn test_live_concurrent_install_replaces_damaged_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("qjs.exe");
        std::fs::write(&path, b"MZ truncated").unwrap();
        let http = Client::new();
        let (a, b) = tokio::join!(ensure_at(&http, &path), ensure_at(&http, &path));
        assert_eq!(a.as_deref(), Some(path.as_path()));
        assert_eq!(b.as_deref(), Some(path.as_path()));
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1);
    }
}
