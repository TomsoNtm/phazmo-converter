//! Local diagnostics: one JSON line per download step in `%APPDATA%\SoundDrop\logs\downloads.jsonl`.
//! Shows where the time of a big playlist goes and how YouTube answered. Never leaves the computer.

use crate::storage::config::app_config_dir;
use serde_json::{json, Value};
use std::io::Write;
use std::path::Path;
use std::sync::Mutex;
use std::time::Instant;

const MAX_LOG_BYTES: u64 = 8 * 1024 * 1024;
static WRITE_LOCK: Mutex<()> = Mutex::new(());

tokio::task_local! {
    /// Job id of the track the current task works on.
    pub static JOB: String;
}

pub fn ms(since: Instant) -> u64 {
    since.elapsed().as_millis() as u64
}

/// Appends one event. Errors are ignored: diagnostics must never break a download.
pub fn event(name: &str, mut fields: Value) {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    fields["t"] = json!(now);
    fields["ev"] = json!(name);
    if let Ok(job) = JOB.try_with(|j| j.clone()) {
        fields["job"] = json!(job);
    }
    let _ = append(&app_config_dir().join("logs").join("downloads.jsonl"), &scrub(&fields.to_string()));
}

/// Signed media links contain the user's IP address and local paths contain the Windows account name.
fn scrub(line: &str) -> String {
    static RES: std::sync::OnceLock<[regex::Regex; 2]> = std::sync::OnceLock::new();
    let [media, home] = RES.get_or_init(|| {
        [
            regex::Regex::new(r#"https?://[^\s"/]*googlevideo\.com[^\s"\\)]*"#).unwrap(),
            regex::Regex::new(r#"(?i)([a-z]:(?:\\\\|\\|/)Users(?:\\\\|\\|/))[^\\/"]+"#).unwrap(),
        ]
    });
    home.replace_all(&media.replace_all(line, "googlevideo.com/..."), "$1~").into_owned()
}

fn append(path: &Path, line: &str) -> std::io::Result<()> {
    let _guard = WRITE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    if std::fs::metadata(path).is_ok_and(|m| m.len() > MAX_LOG_BYTES) {
        std::fs::rename(path, path.with_extension("old.jsonl"))?;
    }
    let mut file = std::fs::OpenOptions::new().create(true).append(true).open(path)?;
    file.write_all(format!("{}\n", line).as_bytes())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_scrub_hides_ip_and_account_name() {
        let line = json!({
            "error": "failed (https://rr5---sn-x.googlevideo.com/videoplayback?ip=1.2.3.4&sig=abc) for C:\\Users\\Jan Kowalski\\Music\\a.mp3",
            "url": "https://music.youtube.com/watch?v=abc",
        });
        let out = scrub(&line.to_string());
        assert!(!out.contains("1.2.3.4") && !out.contains("Kowalski"), "{out}");
        let back: Value = serde_json::from_str(&out).unwrap();
        assert_eq!(back["url"], "https://music.youtube.com/watch?v=abc");
        assert_eq!(back["error"], "failed (googlevideo.com/...) for C:\\Users\\~\\Music\\a.mp3");
    }

    #[test]
    fn test_append_rotates_a_full_log() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("logs").join("d.jsonl");
        append(&path, "{\"a\":1}").unwrap();
        append(&path, "{\"a\":2}").unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "{\"a\":1}\n{\"a\":2}\n");
        std::fs::File::options().write(true).open(&path).unwrap().set_len(MAX_LOG_BYTES + 1).unwrap();
        append(&path, "{\"a\":3}").unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "{\"a\":3}\n");
        assert!(path.with_extension("old.jsonl").exists());
    }
}
