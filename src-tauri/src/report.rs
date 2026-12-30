//! Problem report the user can paste in public. It is built from a list of allowed log fields, never from
//! whole log lines, and free text (error messages, crash.log) goes through `Cleaner` first.

use crate::models::AppConfig;
use crate::storage::config::app_config_dir;
use regex::{Captures, Regex};
use serde_json::Value;
use std::collections::{BTreeMap, HashMap};
use std::fmt::Write as _;
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;
use std::sync::OnceLock;

const MAX_LOG_TAIL: u64 = 2 * 1024 * 1024;
const MAX_CRASH_TAIL: u64 = 16 * 1024;
const MAX_ERRORS: usize = 15;
const MAX_CRASH_LINES: usize = 12;
const MAX_TEXT_CHARS: usize = 220;

/// Log events the report may use, with the fields that hold a time in milliseconds.
const EVENTS: &[(&str, &[(&str, &str)])] = &[
    ("resolve", &[("ms", "analyze link")]),
    ("match", &[("ms", "find match")]),
    ("player", &[("ms", "YouTube answer")]),
    ("tier", &[]),
    ("download", &[("ms", "download")]),
    ("ytdlp_exe", &[("ms", "yt-dlp")]),
    ("convert", &[("cpu_wait_ms", "wait for CPU"), ("encode_ms", "convert"), ("tag_ms", "tags")]),
    ("track", &[("total_ms", "whole track")]),
    ("other_source", &[]),
    ("search_worker", &[]),
    ("search_api", &[]),
    ("ytm_breaker", &[]),
];

pub struct Versions {
    pub windows: String,
    pub ffmpeg: Option<String>,
    pub ytdlp: Option<String>,
}

/// Removes everything personal from free text.
struct Cleaner {
    /// Lowercase name from the log and its replacement, longest first.
    names: Vec<(String, String)>,
    links: HashMap<String, usize>,
}

impl Cleaner {
    fn new<'a>(events: &[Value], accounts: impl Iterator<Item = &'a str>) -> Self {
        let mut names: Vec<(String, String)> = Vec::new();
        for (fields, label) in [(&["title", "want"][..], "title"), (&["artist", "uploader"][..], "artist")] {
            let mut n = 0;
            for name in events.iter().flat_map(|e| fields.iter().filter_map(|f| e[*f].as_str())) {
                let name = name.trim().to_lowercase();
                if name.chars().count() >= 3 && !names.iter().any(|(known, _)| *known == name) {
                    n += 1;
                    names.push((name, format!("[{label} {n}]")));
                }
            }
        }
        for account in accounts.map(|a| a.trim().to_lowercase()).filter(|a| a.chars().count() >= 2) {
            names.push((account, "[user]".into()));
        }
        names.sort_by_key(|(name, _)| std::cmp::Reverse(name.len()));
        Self { names, links: HashMap::new() }
    }

    fn clean(&mut self, text: &str) -> String {
        static RES: OnceLock<Vec<(Regex, &str)>> = OnceLock::new();
        static LINK: OnceLock<Regex> = OnceLock::new();
        static PATH: OnceLock<Regex> = OnceLock::new();
        let link = LINK.get_or_init(|| {
            Regex::new(r#"(?i)\b(?:(?:https?|ftp|file|wss?|spotify|ytdlp|ytmatch|local):[^\s"'<>]+|(?:[\w-]+\.)+[a-z]{2,}/[^\s"'<>]*)"#).unwrap()
        });
        // Until a character that no Windows path has; the rest of a sentence after a path is lost on purpose
        let path = PATH.get_or_init(|| Regex::new(r#"(?:\b[A-Za-z]:[\\/]|\\\\)[^"'<>|*?\r\n:]*"#).unwrap());
        let rules = RES.get_or_init(|| {
            [
                (r"(?i)\b[\w.+-]+@[\w-]+(?:\.[\w-]+)+\b", "[email]"),
                (r"(?i)\b([\w-]*(?:token|secret|password|cookie|client_id|signature|sig|key|auth|authorization))\b[\x22']?\s*[=:]\s*[\x22']?(?:bearer\s+|oauth\s+)?\S+", "$1=[hidden]"),
                (r"\b\d{1,3}(?:\.\d{1,3}){3}\b", "[ip]"),
                (r"(?i)\b[0-9a-f]{1,4}(?::[0-9a-f]{0,4}){3,7}|\b[0-9a-f]{2,4}::[0-9a-f]{1,4}\b", "[ip]"),
                (r"\[([\w:]+)\] [\w-]+:", "[$1] [id]:"),
                (r"[\x22“„].*[\x22”]", "[text]"),
                (r"(^|[\s(\[:=,])['‘].*['’]([\s).,:;\]]|$)", "$1[text]$2"),
                (r"(?i)[^\\/:\x22'\[\]\n]*\.(?:mp3|m4a|flac|opus|ogg|wav|aac|mp4|mkv|webm|part|lrc|jpe?g|png|webp|m3u8?)\b", "[file]"),
                (r"\b[A-Za-z0-9_+/=-]{24,}", "[hidden]"),
            ]
            .map(|(re, to)| (Regex::new(re).unwrap(), to))
            .into()
        });

        let mut out = text.to_string();
        for (name, label) in &self.names {
            if out.to_lowercase().contains(name.as_str()) {
                if let Ok(re) = Regex::new(&format!("(?i){}", regex::escape(name))) {
                    out = re.replace_all(&out, regex::NoExpand(label)).into_owned();
                }
            }
        }
        out = link
            .replace_all(&out, |c: &Captures| {
                let next = self.links.len() + 1;
                format!("[link {}]", self.links.entry(c[0].to_string()).or_insert(next))
            })
            .into_owned();
        out = path
            .replace_all(&out, |c: &Captures| match c[0].rsplit(['\\', '/']).next() {
                // Where the code stopped is the useful part of a crash
                Some(file) if file.ends_with(".rs") && file.chars().all(|ch| ch.is_ascii_alphanumeric() || "_.".contains(ch)) => {
                    format!("[path]\\{file}")
                }
                _ => "[path]".into(),
            })
            .into_owned();
        for (re, to) in rules {
            out = re.replace_all(&out, *to).into_owned();
        }
        let out = out.split_whitespace().collect::<Vec<_>>().join(" ");
        if out.chars().count() > MAX_TEXT_CHARS {
            return out.chars().take(MAX_TEXT_CHARS).collect::<String>() + "…";
        }
        out
    }
}

/// Last part of a file, starting at a full line.
fn read_tail(path: &Path, max: u64) -> String {
    let read = || -> std::io::Result<Vec<u8>> {
        let mut file = std::fs::File::open(path)?;
        let skip = file.metadata()?.len().saturating_sub(max);
        file.seek(SeekFrom::Start(skip))?;
        let mut buf = Vec::new();
        file.read_to_end(&mut buf)?;
        if skip > 0 {
            let line_end = buf.iter().position(|b| *b == b'\n').map_or(buf.len(), |i| i + 1);
            buf.drain(..line_end);
        }
        Ok(buf)
    };
    String::from_utf8_lossy(&read().unwrap_or_default()).into_owned()
}

fn ago(now_ms: u64, then_ms: u64) -> String {
    match now_ms.saturating_sub(then_ms) / 60_000 {
        0 => "now".into(),
        m if m < 60 => format!("{m} min ago"),
        m if m < 48 * 60 => format!("{} h ago", m / 60),
        m => format!("{} days ago", m / 60 / 24),
    }
}

/// Only letters, digits and a few signs: for values that are words or versions.
fn word(value: &str) -> String {
    value.chars().filter(|c| c.is_ascii_alphanumeric() || " ._-".contains(*c)).take(40).collect()
}

/// `2026-12-28 14:03:59 UTC` for crash.log.
pub fn utc_stamp(unix_secs: u64) -> String {
    let ((year, month, day), secs) = (civil_date((unix_secs / 86_400) as i64), unix_secs % 86_400);
    format!("{year}-{month:02}-{day:02} {:02}:{:02}:{:02} UTC", secs / 3600, secs / 60 % 60, secs % 60)
}

/// Year, month and day of a number of days since 1970, counted in years that start in March.
pub(crate) fn civil_date(days: i64) -> (i64, i64, i64) {
    let z = days + 719_468;
    let era = z / 146_097;
    let doe = z % 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let (day, month) = (doy - (153 * mp + 2) / 5 + 1, if mp < 10 { mp + 3 } else { mp - 9 });
    (yoe + era * 400 + i64::from(month <= 2), month, day)
}

fn build(cfg: &AppConfig, versions: &Versions, log: &str, crash: &str, now_ms: u64, accounts: &[String]) -> String {
    let events: Vec<Value> = log.lines().filter_map(|l| serde_json::from_str(l).ok()).collect();
    let mut cleaner = Cleaner::new(&events, accounts.iter().map(String::as_str));
    let setting = |v: Value| word(v.as_str().unwrap_or("?"));
    let mut out = String::new();

    let _ = writeln!(out, "Phazmo {}", env!("CARGO_PKG_VERSION"));
    let _ = writeln!(out, "Windows {}", word(&versions.windows));
    let _ = writeln!(out, "FFmpeg {}", word(versions.ffmpeg.as_deref().unwrap_or("missing")));
    let _ = writeln!(out, "yt-dlp {}", word(versions.ytdlp.as_deref().unwrap_or("missing")));
    let _ = writeln!(
        out,
        "Format {} {}, normalize {}",
        setting(serde_json::json!(cfg.format)),
        setting(serde_json::json!(cfg.quality)),
        if cfg.normalize_audio { "on" } else { "off" }
    );
    let _ = writeln!(out, "Speed profile {}, {} parallel downloads", setting(serde_json::json!(cfg.encoding_speed)), cfg.concurrency);

    let mut jobs: HashMap<String, usize> = HashMap::new();
    let mut errors: Vec<(u64, String, usize)> = Vec::new();
    let mut times: BTreeMap<&str, Vec<u64>> = BTreeMap::new();
    let mut answers: BTreeMap<u64, usize> = BTreeMap::new();
    for e in &events {
        let Some((name, stages)) = EVENTS.iter().find(|(name, _)| e["ev"] == *name) else { continue };
        for (field, stage) in *stages {
            if let Some(ms) = e[*field].as_u64() {
                times.entry(stage).or_default().push(ms);
            }
        }
        if let Some(code) = e["http"].as_u64().filter(|_| *name == "player") {
            *answers.entry(code).or_default() += 1;
        }
        let track = e["job"].as_str().map(|job| {
            let next = jobs.len() + 1;
            *jobs.entry(job.to_string()).or_insert(next)
        });
        if let Some(error) = e["error"].as_str() {
            let tier = e["tier"].as_str().map(|t| format!(" {}", word(t))).unwrap_or_default();
            let track = track.map(|n| format!("track {n}, ")).unwrap_or_default();
            let line = format!("{track}{name}{tier}: {}", cleaner.clean(error));
            let at = e["t"].as_u64().unwrap_or(0);
            match errors.last_mut() {
                Some(last) if last.1 == line => (last.0, last.2) = (at, last.2 + 1),
                _ => errors.push((at, line, 1)),
            }
        }
    }

    let _ = writeln!(out, "\nLast errors");
    if errors.is_empty() {
        let _ = writeln!(out, "none");
    }
    for (at, line, count) in &errors[errors.len().saturating_sub(MAX_ERRORS)..] {
        let times = if *count > 1 { format!(" ({count} times)") } else { String::new() };
        let _ = writeln!(out, "{}: {line}{times}", ago(now_ms, *at));
    }

    let _ = writeln!(out, "\nStage times");
    if times.is_empty() {
        let _ = writeln!(out, "none");
    }
    for (stage, mut ms) in times {
        ms.sort_unstable();
        let sec = |v: u64| format!("{:.1} s", v as f64 / 1000.0);
        let _ = writeln!(out, "{stage}: {} times, median {}, slowest {}", ms.len(), sec(ms[ms.len() / 2]), sec(ms[ms.len() - 1]));
    }
    if !answers.is_empty() {
        let list: Vec<String> = answers.iter().map(|(code, n)| format!("{code} ({n})")).collect();
        let _ = writeln!(out, "YouTube HTTP answers: {}", list.join(", "));
    }

    let crash_lines: Vec<&str> = crash.lines().filter(|l| !l.trim().is_empty()).collect();
    if !crash_lines.is_empty() {
        let _ = writeln!(out, "\nEnd of crash.log");
        for line in &crash_lines[crash_lines.len().saturating_sub(MAX_CRASH_LINES)..] {
            let _ = writeln!(out, "{}", cleaner.clean(line));
        }
    }
    out
}

/// The whole report as text. Reads files, so call it on a blocking thread.
pub fn collect(cfg: &AppConfig, versions: &Versions) -> String {
    let dir = app_config_dir();
    let home = dirs::home_dir().and_then(|h| h.file_name().map(|n| n.to_string_lossy().into_owned()));
    let accounts: Vec<String> = ["USERNAME", "COMPUTERNAME", "USERDOMAIN"].iter().filter_map(|v| std::env::var(v).ok()).chain(home).collect();
    let now_ms = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0);
    build(
        cfg,
        versions,
        &read_tail(&dir.join("logs").join("downloads.jsonl"), MAX_LOG_TAIL),
        &read_tail(&dir.join("crash.log"), MAX_CRASH_TAIL),
        now_ms,
        &accounts,
    )
}

/// `10.0.26300.1`
#[cfg(target_os = "windows")]
pub fn windows_version() -> String {
    use windows::core::{w, PCWSTR};
    use windows::Win32::System::Registry::{RegGetValueW, HKEY_LOCAL_MACHINE, RRF_RT_REG_DWORD, RRF_RT_REG_SZ};
    let key = w!(r"SOFTWARE\Microsoft\Windows NT\CurrentVersion");
    let number = |name: PCWSTR| {
        let (mut value, mut size) = (0u32, 4u32);
        let data = Some(&mut value as *mut u32 as *mut _);
        unsafe { RegGetValueW(HKEY_LOCAL_MACHINE, key, name, RRF_RT_REG_DWORD, None, data, Some(&mut size)) }.ok().ok()?;
        Some(value.to_string())
    };
    let build = || {
        let mut text = [0u16; 16];
        let mut size = std::mem::size_of_val(&text) as u32;
        let data = Some(text.as_mut_ptr() as *mut _);
        unsafe { RegGetValueW(HKEY_LOCAL_MACHINE, key, w!("CurrentBuildNumber"), RRF_RT_REG_SZ, None, data, Some(&mut size)) }.ok().ok()?;
        Some(String::from_utf16_lossy(&text).trim_end_matches('\0').to_string())
    };
    let parts = [number(w!("CurrentMajorVersionNumber")), number(w!("CurrentMinorVersionNumber")), build(), number(w!("UBR"))];
    parts.into_iter().collect::<Option<Vec<_>>>().map_or_else(|| "?".into(), |parts| parts.join("."))
}

#[cfg(not(target_os = "windows"))]
pub fn windows_version() -> String {
    "?".into()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const NOW: u64 = 1_800_000_000_000;

    fn report(events: &[Value], crash: &str) -> String {
        let log: String = events.iter().map(|e| format!("{e}\n")).collect();
        let versions = Versions { windows: "10.0.26300.1".into(), ffmpeg: Some("8.0-essentials".into()), ytdlp: None };
        build(&AppConfig::default(), &versions, &log, crash, NOW, &["Jan Kowalski".into(), "DESKTOP-KOWAL".into()])
    }

    /// Everything personal in the samples below, in lowercase.
    const SECRETS: &[&str] = &[
        "kowal", "aurora", "falling", "secret mix", "unknown song", "other band", "dqw4w9wgxcq", "zxcvbnm", "83.12.44.7",
        "2a02:a31a", "example.org", "googlevideo", "youtube.com", "2-298765", "abcdef0123456789", "users", "music\\",
        "nas01", "videoplayback", "kanał", "wrong artist", "wrong upload",
    ];

    fn assert_clean(out: &str) {
        let lower = out.to_lowercase();
        for secret in SECRETS {
            assert!(!lower.contains(secret), "{secret:?} leaked:\n{out}");
        }
    }

    #[test]
    fn test_report_hides_personal_data_from_a_real_looking_log() {
        let events = [
            json!({"t": NOW - 600_000, "ev": "remembered", "job": "bg-7", "url": "https://music.youtube.com/watch?v=dQw4w9WgXcQ"}),
            json!({"t": NOW - 590_000, "ev": "chosen", "job": "bg-7", "score": 180, "title": "Wrong Upload", "uploader": "Kanał Muzyczny", "want": "Aurora Vale - Falling Through"}),
            json!({"t": NOW - 580_000, "ev": "player", "job": "bg-7", "ms": 210, "http": 200, "status": "OK", "reason": "Falling Through"}),
            json!({"t": NOW - 570_000, "ev": "player", "job": "bg-7", "ms": 90, "http": 429}),
            json!({"t": NOW - 560_000, "ev": "tier", "job": "bg-7", "tier": "arch6", "ms": 3000,
                "error": "Arch6 GET failed: error sending request for url (https://rr5---sn-x.googlevideo.com/videoplayback?expire=1&ip=83.12.44.7&id=o-abcdef0123456789&sig=zxcvbnm)"}),
            json!({"t": NOW - 550_000, "ev": "ytdlp_exe", "job": "bg-7", "try": 1, "ms": 5000, "ok": false,
                "error": "ERROR: [youtube] dQw4w9WgXcQ: Sign in to confirm you're not a bot. See https://github.com/yt-dlp/yt-dlp/wiki for user jan@example.org"}),
            json!({"t": NOW - 540_000, "ev": "download", "job": "bg-7", "ms": 8000,
                "error": "Could not save the finished file: C:\\Users\\Jan Kowalski\\Music\\Aurora Vale - Falling Through.m4a: Access is denied. (os error 5)"}),
            json!({"t": NOW - 530_000, "ev": "track", "job": "bg-7", "artist": "Aurora Vale", "title": "Falling Through", "n": 0, "total_ms": 9000,
                "error": "FFmpeg failed: Error opening output D:/Music/AURORA VALE/falling through.mp3: No such file or directory"}),
            json!({"t": NOW - 520_000, "ev": "match", "job": "bg-8", "ms": 700, "url": "https://youtu.be/dQw4w9WgXcQ",
                "error": "No match for \"Other Band — \"Unknown Song\" (Secret Mix)\" on YouTube Music or SoundCloud."}),
            json!({"t": NOW - 510_000, "ev": "download", "job": "bg-8", "ms": 100,
                "error": "unable to open for writing: [Errno 22] Invalid argument: 'Other Band - Don't Unknown Song [dQw4w9WgXcQ].webm.part'"}),
            json!({"t": NOW - 500_000, "ev": "download", "job": "bg-9", "ms": 100,
                "error": "connect to 2a02:a31a:e13b:1::5 failed, oauth_token=2-298765-111-abcDEF, Authorization: OAuth 2-298765-111-x, share \\\\nas01\\Unknown Song\\a"}),
            json!({"t": NOW - 60_000, "ev": "convert", "job": "bg-9", "cpu_wait_ms": 10, "encode_ms": 1500, "tag_ms": 40, "remux": true}),
            json!({"t": NOW - 60_000, "ev": "brand_new_event", "error": "Unknown Song by Other Band", "query": "Secret Mix"}),
        ];
        let crash = "[Phazmo Panic] panicked at src\\downloader\\engine.rs:512:21:\n\
            called `Result::unwrap()` on an `Err` value: Os { code: 3, path: \"C:\\\\Users\\\\Jan Kowalski\\\\Music\\\\Unknown Song.mp3\" }\n\
            [Phazmo Panic] panicked at C:\\Users\\Jan Kowalski\\.cargo\\registry\\src\\index\\tokio-1.4\\src\\runtime\\task.rs:88:9:\n\
            no entry for Jan Kowalski on DESKTOP-KOWAL\n";
        let out = report(&events, crash);
        assert_clean(&out);

        for wanted in [
            "Windows 10.0.26300.1",
            "FFmpeg 8.0-essentials",
            "yt-dlp missing",
            "9 min ago: track 1, tier arch6: Arch6 GET failed: error sending request for url ([link",
            "Sign in to confirm",
            "track 1, download: Could not save the finished file: [path]: Access is denied. (os error 5)",
            "track 2, match: No match for [text] on YouTube Music or SoundCloud.",
            "convert: 1 times, median 1.5 s, slowest 1.5 s",
            "YouTube HTTP answers: 200 (1), 429 (1)",
            "panicked at src\\downloader\\engine.rs:512:21:",
            "[path]\\task.rs:88:9:",
        ] {
            assert!(out.contains(wanted), "missing {wanted:?} in:\n{out}");
        }
        assert!(!out.contains("brand_new_event"));
    }

    #[test]
    fn test_report_is_short_and_works_without_logs() {
        let out = report(&[], "");
        assert!(out.contains("Last errors\nnone") && !out.contains("crash.log"), "{out}");
        let same = json!({"t": NOW, "ev": "download", "job": "a", "error": "x ".repeat(4000)});
        let out = report(&vec![same; 300], "");
        assert!(out.contains("(300 times)") && out.len() < 1500, "{out}");
    }

    #[test]
    fn test_read_tail_starts_at_a_full_line() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("a.log");
        std::fs::write(&path, "first żółw\nsecond\nthird\n").unwrap();
        assert_eq!(read_tail(&path, 15), "second\nthird\n");
        assert_eq!(read_tail(&path, 1000), "first żółw\nsecond\nthird\n");
        assert_eq!(read_tail(&dir.path().join("none"), 10), "");
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn test_windows_version_has_all_parts() {
        let version = windows_version();
        let parts: Vec<u32> = version.split('.').map(|p| p.parse().unwrap()).collect();
        assert!(parts.len() == 4 && parts[0] >= 10 && parts[2] >= 10_000, "{version}");
    }

    #[test]
    fn test_utc_stamp() {
        assert_eq!(utc_stamp(0), "1970-01-01 00:00:00 UTC");
        assert_eq!(utc_stamp(1_709_210_096), "2024-02-29 12:34:56 UTC");
        assert_eq!(utc_stamp(1_798_761_599), "2026-12-31 23:59:59 UTC");
    }
}
