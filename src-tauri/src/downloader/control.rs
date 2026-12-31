//! Holds the download queue back when it cannot or should not go on: Pause, no internet, full disk.

use crate::downloader::sizes::{free_space, SizeModel};
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::sync::watch;

/// Why the queue waits on its own. It goes on by itself as soon as the reason is gone.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", rename_all_fields = "camelCase", tag = "kind")]
pub enum Hold {
    Offline,
    DiskFull { path: String, free_bytes: u64, needed_bytes: u64 },
}

const TICK: Duration = Duration::from_millis(250);
/// Kept free on every drive the queue writes to.
pub const DISK_MARGIN: u64 = 300 * 1024 * 1024;

pub struct QueueControl {
    paused: AtomicBool,
    hold: watch::Sender<Option<Hold>>,
    pub sizes: Mutex<SizeModel>,
}

impl Default for QueueControl {
    fn default() -> Self {
        Self { paused: AtomicBool::new(false), hold: watch::Sender::new(None), sizes: Mutex::new(SizeModel::load()) }
    }
}

impl QueueControl {
    pub fn set_paused(&self, paused: bool) {
        self.paused.store(paused, Ordering::Relaxed);
    }

    pub fn subscribe(&self) -> watch::Receiver<Option<Hold>> {
        self.hold.subscribe()
    }

    pub fn is_ready(&self) -> bool {
        !self.paused.load(Ordering::Relaxed) && self.hold.borrow().is_none()
    }

    /// Wait while the queue is paused or held. A cancelled track never waits.
    pub async fn wait_ready(&self, cancel: &AtomicBool) {
        while !self.is_ready() && !cancel.load(Ordering::Relaxed) {
            tokio::time::sleep(TICK).await;
        }
    }

    /// Hold the queue and check every few seconds until `gone` says the reason is over.
    fn hold_until<F, Fut>(self: &Arc<Self>, reason: Hold, mut gone: F)
    where
        F: FnMut() -> Fut + Send + 'static,
        Fut: std::future::Future<Output = bool> + Send,
    {
        // Several tracks notice the same problem at once; one watcher is enough
        let first = self.hold.send_if_modified(|h| {
            let free = h.is_none();
            if free {
                *h = Some(reason);
            }
            free
        });
        if !first {
            return;
        }
        let this = self.clone();
        tokio::spawn(async move {
            loop {
                tokio::time::sleep(Duration::from_secs(3)).await;
                if gone().await {
                    this.hold.send_replace(None);
                    return;
                }
            }
        });
    }

    /// After a failed track: is the internet gone? Then hold the queue, so the track can be repeated.
    pub async fn hold_if_offline(self: &Arc<Self>, http: &reqwest::Client) -> bool {
        if *self.hold.borrow() == Some(Hold::Offline) {
            return true;
        }
        if is_online(http).await {
            return false;
        }
        let http = http.clone();
        self.hold_until(Hold::Offline, move || {
            let http = http.clone();
            async move { is_online(&http).await }
        });
        true
    }

    /// Hold the queue when `dir` has less than `needed` bytes plus a margin. Unknown free space never holds.
    /// `needed` is asked again while waiting: files that were being made then may be finished by now.
    pub async fn hold_if_disk_full(self: &Arc<Self>, dir: &Path, needed: impl Fn() -> u64 + Send + Sync + 'static) -> bool {
        let needed = Arc::new(move || needed() + DISK_MARGIN);
        let needed_bytes = needed();
        let Some(free) = free_space_of(dir.to_path_buf()).await.filter(|free| *free < needed_bytes) else { return false };
        let reason = Hold::DiskFull {
            path: dir.to_string_lossy().to_string(),
            free_bytes: free,
            needed_bytes,
        };
        let dir: PathBuf = dir.to_path_buf();
        self.hold_until(reason, move || {
            let (dir, needed) = (dir.clone(), needed.clone());
            async move { free_space_of(dir).await.is_none_or(|free| free >= needed()) }
        });
        true
    }
}

/// A sleeping or slow drive must not keep an async thread waiting.
async fn free_space_of(dir: PathBuf) -> Option<u64> {
    tokio::task::spawn_blocking(move || free_space(&dir)).await.ok().flatten()
}

/// Neutral addresses on purpose: a refusal by YouTube must not look like a missing connection.
pub async fn is_online(http: &reqwest::Client) -> bool {
    let answers = |url: &'static str| async move {
        let sent = http.get(url).timeout(Duration::from_secs(5)).send().await;
        sent.is_ok_and(|r| r.status().is_success())
    };
    answers("http://www.msftconnecttest.com/connecttest.txt").await || answers("https://1.1.1.1/cdn-cgi/trace").await
}

/// Keeps Windows from going to sleep while tracks are being downloaded. The screen may still turn off.
/// Not on battery, and not while the queue waits.
pub struct KeepAwake(#[allow(dead_code)] std::sync::mpsc::Sender<()>);

impl KeepAwake {
    pub fn new(control: Arc<QueueControl>) -> Self {
        let (tx, rx) = std::sync::mpsc::channel::<()>();
        // The request belongs to the thread that made it and ends with it, even after an error
        std::thread::spawn(move || {
            while let Err(std::sync::mpsc::RecvTimeoutError::Timeout) = {
                set_keep_awake(control.is_ready() && !on_battery());
                rx.recv_timeout(Duration::from_secs(5))
            } {}
            set_keep_awake(false);
        });
        Self(tx)
    }
}

#[cfg(target_os = "windows")]
fn set_keep_awake(on: bool) {
    use windows::Win32::System::Power::{SetThreadExecutionState, ES_CONTINUOUS, ES_SYSTEM_REQUIRED};
    unsafe {
        SetThreadExecutionState(if on { ES_CONTINUOUS | ES_SYSTEM_REQUIRED } else { ES_CONTINUOUS });
    }
}

#[cfg(target_os = "windows")]
fn on_battery() -> bool {
    use windows::Win32::System::Power::{GetSystemPowerStatus, SYSTEM_POWER_STATUS};
    let mut status = SYSTEM_POWER_STATUS::default();
    unsafe { GetSystemPowerStatus(&mut status) }.is_ok() && status.ACLineStatus == 0
}

#[cfg(not(target_os = "windows"))]
fn set_keep_awake(_: bool) {}
#[cfg(not(target_os = "windows"))]
fn on_battery() -> bool {
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn pause_holds_and_cancel_gets_through() {
        let c = QueueControl::default();
        let run = AtomicBool::new(false);
        c.set_paused(true);
        assert!(tokio::time::timeout(Duration::from_millis(600), c.wait_ready(&run)).await.is_err());
        c.wait_ready(&AtomicBool::new(true)).await;
        c.set_paused(false);
        c.wait_ready(&run).await;
    }

    #[tokio::test]
    async fn full_disk_holds_with_numbers() {
        let c = Arc::new(QueueControl::default());
        let dir = std::env::temp_dir();
        assert!(!c.hold_if_disk_full(&dir, || 0).await || free_space(&dir).unwrap() < DISK_MARGIN);
        assert!(c.hold_if_disk_full(&dir, || u64::MAX / 2).await);
        assert!(!c.is_ready());
        assert!(matches!(&*c.subscribe().borrow(), Some(Hold::DiskFull { free_bytes, .. }) if *free_bytes > 0));
    }

    #[tokio::test]
    async fn queue_goes_on_when_running_files_no_longer_need_the_space() {
        let c = Arc::new(QueueControl::default());
        let reserved = Arc::new(std::sync::atomic::AtomicU64::new(u64::MAX / 2));
        let now = reserved.clone();
        assert!(c.hold_if_disk_full(&std::env::temp_dir(), move || now.load(Ordering::Relaxed)).await);
        reserved.store(0, Ordering::Relaxed);
        let run = AtomicBool::new(false);
        assert!(tokio::time::timeout(Duration::from_secs(5), c.wait_ready(&run)).await.is_ok());
    }
}
