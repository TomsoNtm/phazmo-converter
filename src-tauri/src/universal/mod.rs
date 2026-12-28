pub mod arch6;
pub mod catalog;
pub mod checksum;
pub mod daemon;
pub mod js_runtime;
pub mod matches;
pub mod recording_check;
pub mod ytdlp;

use std::sync::atomic::{AtomicBool, Ordering};

/// Ends soon after the user cancels, whatever the other side of a `select!` is waiting for.
pub(crate) async fn cancelled(flag: &AtomicBool) {
    while !flag.load(Ordering::Relaxed) {
        tokio::time::sleep(std::time::Duration::from_millis(150)).await;
    }
}
