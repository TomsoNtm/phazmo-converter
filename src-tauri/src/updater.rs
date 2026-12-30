//! One-click update: downloads the new Phazmo from its GitHub release, checks its SHA-256 and lets a small hidden
//! script swap the files once this process is gone.

use crate::temp_files::TempFile;
use crate::universal::checksum;
use futures_util::StreamExt;
use reqwest::{Client, StatusCode, Url};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::future::Future;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};
use tokio::io::AsyncWriteExt;

const RELEASES: &str = "https://github.com/TomsoNtm/phazmo-converter/releases/download/";
const SUMS: &str = "SHA256SUMS.txt";
const NO_WRITE: &str = "Phazmo cannot write to its own folder. Move it to another folder, or use the Setup file from GitHub.";

static CANCEL: AtomicBool = AtomicBool::new(false);
static RUNNING: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
enum Stage {
    Downloading,
    Verifying,
    Installing,
}

#[derive(Debug, Clone, Copy, Serialize)]
struct UpdateProgress {
    stage: Stage,
    downloaded: u64,
    /// 0 when the server does not tell the size.
    total: u64,
}

/// The installer puts `uninstall.exe` next to the app; the portable version is a single file.
fn is_portable_dir(dir: &Path) -> bool {
    !dir.join("uninstall.exe").is_file()
}

#[tauri::command]
pub fn is_portable_build() -> bool {
    std::env::current_exe().is_ok_and(|exe| exe.parent().is_some_and(is_portable_dir))
}

fn is_plain_version(version: &str) -> bool {
    let parts: Vec<&str> = version.split('.').collect();
    parts.len() == 3 && parts.iter().all(|p| (1..=5).contains(&p.len()) && p.bytes().all(|b| b.is_ascii_digit()))
}

fn asset_name(version: &str, portable: bool) -> String {
    format!("Phazmo_{version}_x64-{}.exe", if portable { "portable" } else { "setup" })
}

/// Only files of our own releases. The URL is parsed first, so `..`, a user name or a port cannot lead elsewhere.
fn is_release_url(url: &str) -> bool {
    Url::parse(url).is_ok_and(|u| u.as_str() == url && url.starts_with(RELEASES) && u.query().is_none() && u.fragment().is_none())
}

/// GitHub sends release downloads on to its own file hosts.
fn is_github_host(url: &Url) -> bool {
    let host = url.host_str().unwrap_or("");
    url.scheme() == "https" && url.port().is_none() && (host == "github.com" || host.ends_with(".githubusercontent.com"))
}

fn github_client() -> Result<Client, String> {
    Client::builder()
        .redirect(reqwest::redirect::Policy::custom(|attempt| {
            if attempt.previous().len() > 5 || !is_github_host(attempt.url()) {
                attempt.error("unexpected redirect")
            } else {
                attempt.follow()
            }
        }))
        .connect_timeout(Duration::from_secs(10))
        .read_timeout(Duration::from_secs(20))
        .build()
        .map_err(|e| e.to_string())
}

async fn get(http: &Client, url: &str) -> Result<reqwest::Response, String> {
    let request = http.get(url).header("User-Agent", concat!("Phazmo/", env!("CARGO_PKG_VERSION")));
    let response = request.send().await.map_err(|e| format!("Network error: {e}"))?;
    if response.status() == StatusCode::NOT_FOUND {
        return Err("This release does not have all its files yet. Try again later.".into());
    }
    response.error_for_status().map_err(|e| format!("Network error: {e}"))
}

fn hash_file(path: &Path) -> std::io::Result<String> {
    use std::io::Read;
    let mut file = std::fs::File::open(path)?;
    let mut hasher = Sha256::new();
    let mut buffer = vec![0u8; 256 * 1024];
    loop {
        let read = file.read(&mut buffer)?;
        if read == 0 {
            return Ok(checksum::hex(&hasher.finalize()));
        }
        hasher.update(&buffer[..read]);
    }
}

/// Download `base/file` to `dest` and accept it only with the SHA-256 published next to it.
async fn fetch_verified(
    http: &Client,
    base: &str,
    file: &str,
    dest: &Path,
    on_progress: &(impl Fn(UpdateProgress) + Sync),
) -> Result<(), String> {
    let saving = |e: std::io::Error| format!("Could not save the update: {e}");
    let sums = get(http, &format!("{base}/{SUMS}")).await?.text().await.map_err(|e| format!("Network error: {e}"))?;
    let expected = checksum::listed_sum(&sums, file).ok_or("This release has no checksum for the file, so it was not downloaded.")?;

    let response = get(http, &format!("{base}/{file}")).await?;
    let total = response.content_length().unwrap_or(0);
    let mut downloaded = 0u64;
    let mut out = tokio::fs::File::create(dest).await.map_err(saving)?;
    let mut body = response.bytes_stream();
    on_progress(UpdateProgress { stage: Stage::Downloading, downloaded, total });
    let mut last = Instant::now();
    while let Some(chunk) = body.next().await {
        let chunk = chunk.map_err(|e| format!("Network error: {e}"))?;
        out.write_all(&chunk).await.map_err(saving)?;
        downloaded += chunk.len() as u64;
        if last.elapsed() >= Duration::from_millis(100) {
            last = Instant::now();
            on_progress(UpdateProgress { stage: Stage::Downloading, downloaded, total });
        }
    }
    out.flush().await.map_err(saving)?;
    drop(out);

    on_progress(UpdateProgress { stage: Stage::Verifying, downloaded, total });
    let path = dest.to_path_buf();
    let actual = tokio::task::spawn_blocking(move || hash_file(&path)).await.map_err(|e| e.to_string())?.map_err(saving)?;
    if actual != expected {
        return Err("The downloaded file does not match its SHA-256 checksum, so it was deleted.".into());
    }
    Ok(())
}

/// `None` when the user cancels first; the job is dropped on the spot, also while it waits for the network.
async fn unless_cancelled<T>(cancel: &AtomicBool, job: impl Future<Output = T>) -> Option<T> {
    let cancelled = async {
        while !cancel.load(Ordering::Relaxed) {
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    };
    tokio::select! {
        _ = cancelled => None,
        done = job => Some(done),
    }
}

/// `Phazmo.exe` → `Phazmo.exe.new`, in the same folder so that the final move is a rename.
fn staged_path(exe: &Path) -> PathBuf {
    let mut name = exe.as_os_str().to_owned();
    name.push(".new");
    name.into()
}

/// Paths reach the scripts as environment variables: no path can break the syntax, and the text stays ASCII.
/// `ping` is the pause, because `timeout` does not work without a console.
#[cfg(windows)]
const WAIT_FOR_EXIT: &str = r#"@echo off
set "SYS=%SystemRoot%\System32"
set /a N=0
:wait
"%SYS%\tasklist.exe" /FI "PID eq %PHAZMO_PID%" /NH 2>nul | "%SYS%\find.exe" "%PHAZMO_PID%" >nul || goto gone
if %N% geq 15 goto gone
set /a N+=1
"%SYS%\ping.exe" -n 2 127.0.0.1 >nul
goto wait
:gone
"#;

/// When the file stays locked, the old version simply starts again.
#[cfg(windows)]
const SWAP_PORTABLE: &str = r#"set /a N=0
:swap
move /Y "%PHAZMO_FILE%" "%PHAZMO_EXE%" >nul 2>nul && goto start
if %N% geq 15 goto start
set /a N+=1
"%SYS%\ping.exe" -n 2 127.0.0.1 >nul
goto swap
:start
"#;

/// `/UPDATE` leaves the user's shortcuts alone. Without `/R` the installer does not start the app itself.
#[cfg(windows)]
const RUN_SETUP: &str = r#"start "" /wait "%PHAZMO_FILE%" /S /UPDATE
"#;

#[cfg(windows)]
const START_AND_CLEAN: &str = r#"start "" /D "%PHAZMO_DIR%" "%PHAZMO_EXE%"
if exist "%PHAZMO_FILE%" del /F /Q "%PHAZMO_FILE%" >nul 2>nul
(goto) 2>nul & del "%~f0"
"#;

/// Start the hidden script that waits for process `pid`, puts `file` in place and starts `exe` again.
#[cfg(windows)]
fn start_helper(pid: u32, file: &Path, exe: &Path, portable: bool) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    use std::process::{Command, Stdio};
    const CREATE_NO_WINDOW: u32 = 0x08000000;

    let failed = |e: std::io::Error| format!("Could not start the update: {e}");
    let folder = exe.parent().ok_or("Could not find the folder of Phazmo.")?;
    let script = TempFile::in_temp_dir("phazmo_update", "cmd").map_err(failed)?;
    let body = [WAIT_FOR_EXIT, if portable { SWAP_PORTABLE } else { RUN_SETUP }, START_AND_CLEAN].concat();
    std::fs::write(script.path(), body.replace('\n', "\r\n")).map_err(failed)?;
    let (Some(script_dir), Some(script_name)) = (script.path().parent(), script.path().file_name()) else {
        return Err("Could not start the update.".into());
    };
    let system = std::env::var_os("SystemRoot").map_or_else(|| PathBuf::from(r"C:\Windows"), PathBuf::from);
    Command::new(system.join(r"System32\cmd.exe"))
        .args(["/d", "/c"])
        .arg(Path::new(".").join(script_name))
        .current_dir(script_dir)
        .env("PHAZMO_PID", pid.to_string())
        .env("PHAZMO_FILE", file)
        .env("PHAZMO_EXE", exe)
        .env("PHAZMO_DIR", folder)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .creation_flags(CREATE_NO_WINDOW)
        .spawn()
        .map_err(failed)?;
    script.keep();
    Ok(())
}

#[cfg(not(windows))]
fn start_helper(_pid: u32, _file: &Path, _exe: &Path, _portable: bool) -> Result<(), String> {
    Err("Updates from inside the app work only on Windows.".into())
}

/// `true`: Phazmo is about to close and come back updated. `false`: the user cancelled.
#[tauri::command]
pub async fn install_app_update(app: AppHandle, version: String) -> Result<bool, String> {
    let _running = RUNNING.try_lock().map_err(|_| "An update is already running.")?;
    CANCEL.store(false, Ordering::Relaxed);
    if !is_plain_version(&version) || !crate::is_newer_version(env!("CARGO_PKG_VERSION"), &version) {
        return Err(format!("Phazmo {version} is not a newer version."));
    }
    let exe = std::env::current_exe().map_err(|e| format!("Could not find the Phazmo file: {e}"))?;
    let portable = is_portable_build();
    let file = asset_name(&version, portable);
    let base = format!("{RELEASES}v{version}");
    if !is_release_url(&format!("{base}/{file}")) || !is_release_url(&format!("{base}/{SUMS}")) {
        return Err("The update address is not a Phazmo release.".into());
    }

    let download = if portable {
        // Find out before the download whether the new file can be put next to the old one
        let staged = TempFile::new(staged_path(&exe));
        tokio::fs::File::create(staged.path()).await.map_err(|_| NO_WRITE)?;
        staged
    } else {
        TempFile::in_temp_dir(file.trim_end_matches(".exe"), "exe").map_err(|e| format!("Could not save the update: {e}"))?
    };
    let tell = |progress: UpdateProgress| {
        let _ = app.emit("update-progress", progress);
    };
    let http = github_client()?;
    match unless_cancelled(&CANCEL, fetch_verified(&http, &base, &file, download.path(), &tell)).await {
        Some(result) => result?,
        None => return Ok(false),
    }

    tell(UpdateProgress { stage: Stage::Installing, downloaded: 0, total: 0 });
    if CANCEL.load(Ordering::Relaxed) {
        return Ok(false);
    }
    start_helper(std::process::id(), download.path(), &exe, portable)?;
    download.keep();
    crate::quit_app(app);
    Ok(true)
}

#[tauri::command]
pub fn cancel_app_update() {
    CANCEL.store(true, Ordering::Relaxed);
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    #[test]
    fn only_our_release_files_are_allowed() {
        for portable in [true, false] {
            assert!(is_release_url(&format!("{RELEASES}v1.2.3/{}", asset_name("1.2.3", portable))));
        }
        assert_eq!(asset_name("1.2.3", true), "Phazmo_1.2.3_x64-portable.exe");
        assert_eq!(asset_name("1.2.3", false), "Phazmo_1.2.3_x64-setup.exe");
        for url in [
            "http://github.com/TomsoNtm/phazmo-converter/releases/download/v1.2.3/a.exe",
            "https://github.com/Other/phazmo-converter/releases/download/v1.2.3/a.exe",
            "https://github.com/TomsoNtm/other/releases/download/v1.2.3/a.exe",
            "https://github.com/TomsoNtm/phazmo-converter/releases/download/../../../../Other/a.exe",
            "https://github.com/TomsoNtm/phazmo-converter/releases/download/%2e%2e/%2e%2e/a.exe",
            "https://github.com.evil.com/TomsoNtm/phazmo-converter/releases/download/v1.2.3/a.exe",
            "https://github.com@evil.com/TomsoNtm/phazmo-converter/releases/download/v1.2.3/a.exe",
            "https://evil.com/https://github.com/TomsoNtm/phazmo-converter/releases/download/a.exe",
            "",
        ] {
            assert!(!is_release_url(url), "{url}");
        }
    }

    #[test]
    fn redirects_stay_on_github() {
        let allowed = |url: &str| is_github_host(&Url::parse(url).unwrap());
        assert!(allowed("https://release-assets.githubusercontent.com/github-production-release-asset/1?sig=a"));
        assert!(allowed("https://objects.githubusercontent.com/a"));
        assert!(!allowed("http://objects.githubusercontent.com/a"));
        assert!(!allowed("https://evilgithubusercontent.com/a"));
        assert!(!allowed("https://github.com.evil.com/a"));
    }

    #[test]
    fn a_version_is_three_numbers() {
        assert!(is_plain_version("0.7.10"));
        for bad in ["", "1.2", "1.2.3.4", "1.2.x", "1.2.3/../..", "1..3", "v1.2.3"] {
            assert!(!is_plain_version(bad), "{bad}");
        }
    }

    #[test]
    fn uninstaller_next_to_the_app_means_setup() {
        let dir = tempfile::tempdir().unwrap();
        assert!(is_portable_dir(dir.path()));
        std::fs::write(dir.path().join("uninstall.exe"), b"x").unwrap();
        assert!(!is_portable_dir(dir.path()));
    }

    #[tokio::test]
    async fn a_download_is_accepted_only_with_its_checksum() {
        const FILE: &str = "Phazmo_9.9.9_x64-setup.exe";
        let dir = tempfile::tempdir().unwrap();
        let dest = dir.path().join("a.exe");
        let http = Client::new();
        let body: Vec<u8> = (0..1_500_000u32).map(|i| i as u8).collect();
        let sum = checksum::sha256_hex(&body);
        let serve = |list: String| checksum::serve_for_test(vec![(SUMS, list.into_bytes()), (FILE, body.clone())]);

        let seen = Mutex::new(Vec::new());
        let good = serve(format!("{}  other.exe\n{sum}  {FILE}\n", "0".repeat(64))).await;
        fetch_verified(&http, &good, FILE, &dest, &|p| seen.lock().unwrap().push(p)).await.unwrap();
        assert_eq!(std::fs::read(&dest).unwrap(), body);
        let seen = seen.into_inner().unwrap();
        assert_eq!((seen[0].stage, seen[0].downloaded, seen[0].total), (Stage::Downloading, 0, body.len() as u64));
        let last = seen.last().unwrap();
        assert_eq!((last.stage, last.downloaded), (Stage::Verifying, body.len() as u64));

        let changed = serve(format!("{}  {FILE}\n", "0".repeat(64))).await;
        assert!(fetch_verified(&http, &changed, FILE, &dest, &|_| {}).await.unwrap_err().contains("does not match"));
        // A lone hash names no file, so it proves nothing here
        for list in [format!("{sum}  other.exe\n"), sum.clone()] {
            let base = serve(list).await;
            assert!(fetch_verified(&http, &base, FILE, &dest, &|_| {}).await.unwrap_err().contains("no checksum"));
        }
        let missing = checksum::serve_for_test(vec![(FILE, body.clone())]).await;
        assert!(fetch_verified(&http, &missing, FILE, &dest, &|_| {}).await.is_err());
    }

    #[tokio::test]
    async fn cancel_ends_a_download_that_hangs() {
        let cancel = AtomicBool::new(false);
        assert_eq!(unless_cancelled(&cancel, async { 1 }).await, Some(1));
        cancel.store(true, Ordering::Relaxed);
        assert_eq!(unless_cancelled(&cancel, std::future::pending::<()>()).await, None);
    }

    /// Runs the real script. The "new version" is a copy of a Windows program that ends at once without a window.
    #[cfg(windows)]
    #[test]
    fn the_portable_file_is_swapped_after_the_old_process_ends() {
        use std::os::windows::process::CommandExt;
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path().join("My & 100% żółć (1)");
        std::fs::create_dir(&folder).unwrap();
        let exe = folder.join("My Phazmo.exe");
        let staged = staged_path(&exe);
        assert_eq!(staged.file_name().unwrap(), "My Phazmo.exe.new");
        std::fs::write(&exe, b"old").unwrap();
        std::fs::copy(r"C:\Windows\System32\rundll32.exe", &staged).unwrap();
        let new = std::fs::read(&staged).unwrap();

        let mut old = std::process::Command::new(r"C:\Windows\System32\ping.exe")
            .args(["-n", "4", "127.0.0.1"])
            .stdout(std::process::Stdio::null())
            .creation_flags(0x08000000)
            .spawn()
            .unwrap();
        start_helper(old.id(), &staged, &exe, true).unwrap();
        std::thread::sleep(Duration::from_millis(1500));
        assert_eq!(std::fs::read(&exe).unwrap(), b"old", "the old process still runs");
        old.wait().unwrap();
        drop(old);
        let swapped = (0..100).any(|_| {
            std::thread::sleep(Duration::from_millis(100));
            !staged.exists() && std::fs::read(&exe).is_ok_and(|bytes| bytes == new)
        });
        assert!(swapped);
    }

    /// Downloads the published 0.7.2 portable file, about 23 MB, through the real redirects.
    #[tokio::test]
    #[ignore]
    async fn test_live_release_matches_its_checksum() {
        let dir = tempfile::tempdir().unwrap();
        let (dest, file) = (dir.path().join("a.exe"), asset_name("0.7.2", true));
        fetch_verified(&github_client().unwrap(), &format!("{RELEASES}v0.7.2"), &file, &dest, &|_| {}).await.unwrap();
        assert!(std::fs::metadata(&dest).unwrap().len() > 10_000_000);
    }
}
