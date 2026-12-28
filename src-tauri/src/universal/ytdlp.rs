use crate::models::{
    DuplicateStatus, ResolveResult, StreamCandidate, StreamCodec, StreamKind, StreamProtocol,
    TrackInfo,
};
use crate::soundcloud::api::{parse_artist_and_title, sanitize_filename};
use crate::trace;
use crate::universal::daemon::WarmYtDlpDaemon;
use crate::universal::js_runtime;
use crate::universal::matches::{self, SourceMatch};
use reqwest::Client;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Instant;
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::Command;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x08000000;

pub fn local_ytdlp_path() -> PathBuf {
    dirs::config_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join("SoundDrop")
        .join("bin")
        .join(if cfg!(target_os = "windows") {
            "yt-dlp.exe"
        } else {
            "yt-dlp"
        })
}

static YTDLP_DL_LOCK: std::sync::OnceLock<tokio::sync::Mutex<()>> = std::sync::OnceLock::new();

pub(crate) fn is_ytdlp_fresh(local: &Path) -> bool {
    if !local.exists() {
        return false;
    }
    std::fs::metadata(local)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.elapsed().ok())
        .map(|age| age.as_secs() < 14 * 86400)
        .unwrap_or(true)
}

/// Ensure a fresh standalone yt-dlp binary in %APPDATA%/SoundDrop/bin/yt-dlp.exe.
/// Always prefers our managed binary (and refreshes if >14 days old) so outdated system yt-dlp
/// never triggers YouTube EJS 403 fallbacks from Opus 251 (~20 kHz) down to AAC 140 (~16 kHz).
pub async fn ensure_ytdlp(http: &Client) -> Result<String, String> {
    let local = local_ytdlp_path();
    if is_ytdlp_fresh(&local) {
        return Ok(local.to_string_lossy().to_string());
    }

    let lock = YTDLP_DL_LOCK.get_or_init(|| tokio::sync::Mutex::new(()));
    let _guard = lock.lock().await;

    // Re-check after acquiring lock in case another task just downloaded it
    if is_ytdlp_fresh(&local) {
        return Ok(local.to_string_lossy().to_string());
    }

    // Download/refresh latest official standalone yt-dlp into %APPDATA%/SoundDrop/bin/yt-dlp.exe
    if let Some(parent) = local.parent() {
        let _ = tokio::fs::create_dir_all(parent).await;
    }
    let dl_url = if cfg!(target_os = "windows") {
        "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe"
    } else {
        "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp"
    };
    if let Ok(resp) = http.get(dl_url).send().await {
        if let Ok(ok_resp) = resp.error_for_status() {
            if let Ok(bytes) = ok_resp.bytes().await {
                if bytes.len() > 1_000_000 {
                    let tmp = local.with_file_name(format!("yt-dlp.{}.tmp", uuid::Uuid::new_v4()));
                    if tokio::fs::write(&tmp, &bytes).await.is_ok() {
                        if tokio::fs::rename(&tmp, &local).await.is_ok() {
                            return Ok(local.to_string_lossy().to_string());
                        }
                        let _ = tokio::fs::remove_file(&tmp).await;
                    } else {
                        let _ = tokio::fs::remove_file(&tmp).await;
                    }
                }
            }
        }
    }

    if local.exists() {
        return Ok(local.to_string_lossy().to_string());
    }

    // Fallback to system PATH only if offline
    let mut probe = Command::new("yt-dlp");
    probe.arg("--version");
    #[cfg(target_os = "windows")]
    probe.creation_flags(CREATE_NO_WINDOW);
    probe.kill_on_drop(true);
    if let Ok(out) = probe.output().await {
        if out.status.success() {
            return Ok("yt-dlp".into());
        }
    }

    Err("Could not find or download yt-dlp.".into())
}

pub async fn get_ytdlp_version() -> Option<String> {
    let local = local_ytdlp_path();
    let bin = if local.exists() {
        local.to_string_lossy().to_string()
    } else {
        "yt-dlp".to_string()
    };
    let mut cmd = Command::new(&bin);
    cmd.arg("--version");
    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);
    cmd.kill_on_drop(true);
    let out = cmd.output().await.ok()?;
    if !out.status.success() {
        return None;
    }
    let ver = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if ver.is_empty() { None } else { Some(ver) }
}

pub async fn force_update_ytdlp(http: &Client) -> Result<String, String> {
    let local = local_ytdlp_path();
    if let Some(parent) = local.parent() {
        let _ = tokio::fs::create_dir_all(parent).await;
    }
    let dl_url = if cfg!(target_os = "windows") {
        "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe"
    } else {
        "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp"
    };
    let resp = http
        .get(dl_url)
        .send()
        .await
        .map_err(|e| format!("Network error downloading yt-dlp: {}", e))?
        .error_for_status()
        .map_err(|e| format!("GitHub download failed: {}", e))?;
    let bytes = resp
        .bytes()
        .await
        .map_err(|e| format!("Failed reading yt-dlp binary: {}", e))?;
    if bytes.len() < 1_000_000 {
        return Err("Downloaded yt-dlp binary looks incomplete.".into());
    }
    let lock = YTDLP_DL_LOCK.get_or_init(|| tokio::sync::Mutex::new(()));
    let _guard = lock.lock().await;
    let tmp = local.with_file_name(format!("yt-dlp.{}.tmp", uuid::Uuid::new_v4()));
    if let Err(e) = tokio::fs::write(&tmp, &bytes).await {
        let _ = tokio::fs::remove_file(&tmp).await;
        return Err(format!("Failed writing yt-dlp: {}", e));
    }
    if let Err(e) = tokio::fs::rename(&tmp, &local).await {
        let _ = tokio::fs::remove_file(&tmp).await;
        return Err(format!("Failed replacing yt-dlp.exe (close active downloads first): {}", e));
    }
    Ok(get_ytdlp_version().await.unwrap_or_else(|| "latest".into()))
}

pub fn is_soundcloud_url(raw: &str) -> bool {
    let lower = raw.trim().to_lowercase();
    lower.contains("soundcloud.com/") || lower.contains("on.soundcloud.com/") || lower.contains("snd.sc/")
}

fn is_drm_catalog_url(raw: &str) -> bool {
    let lower = raw.trim().to_lowercase();
    lower.contains("open.spotify.com/")
        || lower.contains("music.apple.com/")
        || lower.contains("tidal.com/")
        || lower.contains("deezer.com/")
}

fn unescape_html(s: &str) -> String {
    s.replace("&amp;", "&")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&#x27;", "'")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
}

fn extract_meta_tag(html: &str, name: &str) -> Option<String> {
    let esc = regex::escape(name);
    // Match both attribute orders: property="..." content="..." AND content="..." property="..."
    let pat1 = format!(r#"<meta[^>]+(?:property|name)="{}"[^>]+content="([^"]+)""#, esc);
    if let Ok(re) = regex::Regex::new(&pat1) {
        if let Some(m) = re.captures(html).and_then(|c| c.get(1)) {
            let v = unescape_html(m.as_str()).trim().to_string();
            if !v.is_empty() {
                return Some(v);
            }
        }
    }
    let pat2 = format!(r#"<meta[^>]+content="([^"]+)"[^>]+(?:property|name)="{}""#, esc);
    if let Ok(re) = regex::Regex::new(&pat2) {
        if let Some(m) = re.captures(html).and_then(|c| c.get(1)) {
            let v = unescape_html(m.as_str()).trim().to_string();
            if !v.is_empty() {
                return Some(v);
            }
        }
    }
    None
}

use unicode_normalization::UnicodeNormalization;

fn strip_diacritics_lower(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for ch in s.nfkd() {
        let c = match ch {
            'ł' | 'Ł' => 'l',
            _ => ch,
        };
        if c.is_alphanumeric() || c == ' ' {
            out.extend(c.to_lowercase());
        } else if !unicode_normalization::char::is_combining_mark(c) {
            out.push(' ');
        }
    }
    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Artist names of "A, B & C x D" (split on `,`, `&`, `;`, or word-bounded ` x ` / ` × ` —
/// NEVER on bare `'x'` which breaks "Max", "Alex G", "xxxtentacion"!)
fn split_artists(artist: &str) -> Vec<String> {
    static ARTIST_SPLIT_RE: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    ARTIST_SPLIT_RE
        .get_or_init(|| regex::Regex::new(r"(?i)\s*[,&;]\s*|\s+[x×]\s+").unwrap())
        .split(artist)
        .map(strip_diacritics_lower)
        .filter(|s| s.len() >= 2)
        .collect()
}

/// Spaces do not count: "U96" is "U 96".
fn contains_name(haystack: &str, name: &str) -> bool {
    haystack.contains(name) || (name.len() >= 3 && haystack.replace(' ', "").contains(&name.replace(' ', "")))
}

/// The upload is on the artist's own channel (or its auto-generated "- Topic" one).
fn is_artist_channel(entry: &Value, artist: &str) -> bool {
    let uploader = strip_diacritics_lower(entry["uploader"].as_str().unwrap_or(""));
    split_artists(artist).iter().any(|a| contains_name(&uploader, a))
}

/// Recordings that share title, artist and often even length with the studio track but sound different.
/// Returns which of them a title names, e.g. "Song (Live In Texas)" -> live.
fn version_marks(title: &str) -> std::collections::HashSet<&'static str> {
    static RES: std::sync::OnceLock<Vec<(&'static str, regex::Regex)>> = std::sync::OnceLock::new();
    let res = RES.get_or_init(|| {
        // "live" and "mix" are also ordinary title words, so they only count in brackets or after a dash
        [
            ("live", r"[(\[|][^)\]]*\blive\b|\s[-–|]\s+live\b|\blive (at|in|from|on|performance|sessions?)\b|\bdscvr\b"),
            ("mix", r"([(\[]|\s[-–]\s)[^)\]]*\bmix\b"),
            ("instrumental", r"\binstrumental\b"),
            ("no drums", r"\bdrumless\b"),
            ("bass boost", r"\bbass ?boost(ed)?\b"),
            ("pitch", r"\b\d{3} ?hz\b"),
            ("tempo", r"\buptempo\b"),
            ("playthrough", r"\bplaythrough\b|\bsound ?check\b"),
            ("practice", r"\bdance practice\b"),
            ("chiptune", r"\bmario paint\b|\b8[- ]?bit\b"),
            ("acoustic", r"\bacoustic\b"),
            ("a cappella", r"\ba ?cappella\b"),
            ("alternate", r"[(\[][^)\]]*\balternate\b"),
        ]
        .into_iter()
        .map(|(name, re)| (name, regex::Regex::new(&format!("(?i){re}")).unwrap()))
        .collect()
    });
    static PLAIN_MIX_RE: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    let title = PLAIN_MIX_RE
        .get_or_init(|| regex::Regex::new(r"(?i)\b(original|extended|album|single) mix\b").unwrap())
        .replace_all(title, "");
    res.iter().filter(|(_, re)| re.is_match(&title)).map(|(name, _)| *name).collect()
}

/// Score a YouTube search entry strictly against target artist, title, and optional Spotify duration.
pub fn score_yt_music_candidate(
    entry: &Value,
    target_artist: &str,
    target_title: &str,
    expected_duration_sec: Option<f64>,
) -> i32 {
    let title_raw = entry["title"].as_str().unwrap_or("");
    let uploader_raw = entry["uploader"]
        .as_str()
        .or_else(|| entry["channel"].as_str())
        .unwrap_or("");
    let desc_raw = entry["description"].as_str().unwrap_or("");

    let title = strip_diacritics_lower(title_raw);
    let uploader = strip_diacritics_lower(uploader_raw);
    let desc = desc_raw.to_lowercase();

    let tgt_title = strip_diacritics_lower(target_title);
    let tgt_artist_norm = strip_diacritics_lower(target_artist);

    let mut score: i32 = 0;

    // 1. Title word overlap (never accept an unrelated song)
    let title_words: Vec<&str> = tgt_title.split_whitespace().filter(|w| w.len() >= 2).collect();
    if !title_words.is_empty() {
        let matched = title_words.iter().filter(|w| title.contains(**w)).count();
        let ratio = matched as f32 / title_words.len() as f32;
        if title == tgt_title {
            score += 110;
        } else if ratio >= 0.99 {
            score += 80;
        } else if ratio >= 0.6 {
            score += 30;
        } else if title.is_ascii() == tgt_title.is_ascii() {
            score -= 400; // another song, even by the same artist and with the same length
        } else {
            score -= 100; // may be the same title written in another script
        }
    }

    // 2. Artist / official channel match
    let mut artist_matched = false;
    for part in &split_artists(target_artist) {
        if uploader == *part || uploader == format!("{} topic", part) {
            score += 150;
            artist_matched = true;
        } else if contains_name(&uploader, part) {
            score += 90;
            artist_matched = true;
        } else if contains_name(&title, part) {
            score += 45;
            artist_matched = true;
        }
    }
    let off_sec = entry["duration"].as_f64().zip(expected_duration_sec).map(|(got, want)| (got - want).abs());
    // YouTube's collective channel for tracks without a known artist says nothing either way
    let no_artist_channel = uploader == "release topic";
    if !artist_matched && !tgt_artist_norm.is_empty() && !no_artist_channel {
        score -= 90;
        // Title and length alone are only enough when the length fits to the second
        if off_sec.is_some_and(|off| off > 1.5) && uploader.is_ascii() == tgt_artist_norm.is_ascii() {
            score -= 160;
        }
    }

    // "Death" is also contained in "Death Wasn't Your Type": count words that neither the title, the artist
    // nor the usual upload labels explain. Text in brackets (feat., prod., official video) does not count.
    static BRACKETS_RE: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    let brackets_re = BRACKETS_RE.get_or_init(|| regex::Regex::new(r"\([^)]*\)|\[[^\]]*\]").unwrap());
    let labels = [
        "official", "music", "video", "audio", "lyrics", "lyric", "visualizer", "feat", "ft", "prod", "hd", "hq", "4k", "x",
    ];
    let cand_artist = format!("{} {}", tgt_artist_norm, uploader);
    let bare_title = strip_diacritics_lower(&brackets_re.replace_all(title_raw, " "));
    let extra: Vec<&str> = bare_title
        .split_whitespace()
        .filter(|w| !labels.contains(w))
        .filter(|w| !tgt_title.split_whitespace().chain(cand_artist.split_whitespace()).any(|k| k == *w))
        .collect();
    let extra_words = extra.len();
    // "Song 2" is not "Song"
    if extra.last().is_some_and(|w| ["2", "3", "4", "5", "ii", "iii", "iv"].contains(w)) {
        score -= 400;
    }
    let same_script = title.is_ascii() == tgt_title.is_ascii();
    let other_title = same_script && extra_words >= 2 && extra_words >= title_words.len();
    if other_title {
        score -= 60;
    }

    if !no_artist_channel && uploader_raw.to_lowercase().ends_with(" - topic") {
        score += 90;
    }
    if entry["is_ytm_song"].as_bool() == Some(true) {
        score += 85;
    }
    if desc.contains("provided to youtube by") || desc.contains("auto-generated by youtube") {
        score += 70;
    }

    // 3. Duration verification against Spotify music:duration
    if let Some(cand_dur) = entry["duration"].as_f64() {
        if let Some(exp_dur) = expected_duration_sec {
            let diff = (cand_dur - exp_dur).abs();
            // Strongly reject SoundCloud 30s Go+ previews when the real track is longer
            if exp_dur > 45.0 && (cand_dur - 30.0).abs() <= 0.8 {
                score -= 260;
            } else if diff <= 3.5 {
                score += 120;
            } else if diff <= 8.5 {
                score += 60;
            } else if diff > 20.0 {
                score -= 140;
            }
            // The length is off and so is the artist or the title: a different song
            if diff > 10.0 && (!artist_matched || other_title) {
                score -= 200;
            }
        } else if (45.0..=720.0).contains(&cand_dur) {
            score += 20;
        } else if cand_dur < 30.0 || cand_dur > 1200.0 {
            score -= 60;
        }
    }

    // 4. Penalize unwanted edits, remixes, mashups, leaks unless explicitly in the requested title
    // Use whole-word matching so legitimate words like "2hollis", "Smash", "Discover", "Recovery", "Bleak" are NOT penalized!
    let has_word = |haystack: &str, needle: &str| -> bool {
        if needle.contains(' ') {
            haystack.contains(needle)
        } else {
            haystack.split_whitespace().any(|w| w == needle)
        }
    };
    let junk = [
        "slowed",
        "reverb",
        "sped up",
        "nightcore",
        "8d audio",
        "karaoke",
        "instrumental",
        "down version",
        "top version",
        "reaction",
        "teaser",
        "snippet",
        "leak",
        "unreleased",
        "live at",
        "concert",
        "1 hour",
        "2 hour",
        "1h",
        "2h",
        "loop",
        "kwadrat",
        "mash",
        "mashup",
        "vixa",
        "bootleg",
        "hardstyle",
        "phonk",
        "ale to",
    ];
    for word in junk {
        if has_word(&title, word) && !has_word(&tgt_title, word) {
            score -= 150;
        }
    }
    if has_word(&title, "remix") && !has_word(&tgt_title, "remix") {
        score -= 300;
    }
    if has_word(&title, "cover") && !has_word(&tgt_title, "cover") {
        score -= 70;
    }
    // Low enough to search on, high enough to serve when no other recording exists
    if version_marks(title_raw) != version_marks(target_title) {
        score -= 300;
    }
    // Prefer clean YouTube Music Art Tracks (direct distributor master) over Music Videos
    // which often have video-editor audio compression, intros, or sound effects.
    let video_tags = ["official video", "music video", "teledysk", "official clip"];
    for vtag in video_tags {
        if title.contains(vtag) && !tgt_title.contains(vtag) {
            score -= 80;
            break;
        }
    }

    if let Some(views) = entry["view_count"].as_u64() {
        if views > 0 {
            score += ((views as f64).log10() * 1.5) as i32; // only breaks ties
        }
    }

    score
}

/// Extract the primary (first) artist from a multi-artist string like "ak47liltwan, gustaw muszla, benzoplaymaker".
pub fn extract_primary_artist(artist: &str) -> String {
    artist
        .split([',', '&', ';'])
        .next()
        .unwrap_or(artist)
        .split(" feat.")
        .next()
        .unwrap_or(artist)
        .split(" ft.")
        .next()
        .unwrap_or(artist)
        .trim()
        .to_string()
}

/// Search through the running Python worker, or through yt-dlp.exe while the worker is not available.
/// `None` = the service did not answer, `Some(vec![])` = nothing found.
async fn search_with_ytdlp(http: &Client, daemon: Option<&WarmYtDlpDaemon>, query: &str) -> Option<Vec<Value>> {
    let started = Instant::now();
    if let Some(daemon) = daemon {
        let res = daemon.search(query).await;
        trace::event("search_worker", json!({
            "ms": trace::ms(started), "found": res.as_ref().ok().map(Vec::len), "error": res.as_ref().err(),
        }));
        if let Ok(found) = res {
            return Some(found);
        }
    }
    let started = Instant::now();
    let ytdlp = ensure_ytdlp(http).await.ok()?;
    let found = run_ytdlp_flat_search(&ytdlp, query).await;
    trace::event("search_cli", json!({ "ms": trace::ms(started), "found": found.as_ref().map(Vec::len) }));
    found
}

async fn run_ytdlp_flat_search(ytdlp: &str, query: &str) -> Option<Vec<Value>> {
    let mut cmd = Command::new(ytdlp);
    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);
    cmd.kill_on_drop(true);
    cmd.args([
        "--flat-playlist",
        "--dump-single-json",
        "--no-warnings",
        query,
    ]);
    let out = cmd.output().await.ok()?;
    if !out.status.success() {
        return None;
    }
    let json = serde_json::from_slice::<Value>(&out.stdout).ok()?;
    Some(json["entries"].as_array().into_iter().flatten().filter(|e| !e.is_null()).cloned().collect())
}

fn parse_mmss_to_sec(s: &str) -> Option<f64> {
    let parts: Vec<&str> = s.trim().split(':').collect();
    if parts.len() == 2 {
        let m: f64 = parts[0].parse().ok()?;
        let sec: f64 = parts[1].parse().ok()?;
        return Some(m * 60.0 + sec);
    }
    if parts.len() == 3 {
        let h: f64 = parts[0].parse().ok()?;
        let m: f64 = parts[1].parse().ok()?;
        let sec: f64 = parts[2].parse().ok()?;
        return Some(h * 3600.0 + m * 60.0 + sec);
    }
    None
}

fn collect_ytm_songs(val: &Value, out: &mut Vec<Value>) {
    match val {
        Value::Object(map) => {
            if let Some(renderer) = map.get("musicResponsiveListItemRenderer") {
                if let Some(vid) = renderer["playlistItemData"]["videoId"].as_str() {
                    let cols = renderer["flexColumns"].as_array();
                    let title = cols
                        .and_then(|c| c.first())
                        .and_then(|c| c["musicResponsiveListItemFlexColumnRenderer"]["text"]["runs"].as_array())
                        .map(|runs| {
                            runs.iter()
                                .filter_map(|r| r["text"].as_str())
                                .collect::<String>()
                        })
                        .unwrap_or_default();

                    let sub_runs: Vec<String> = cols
                        .and_then(|c| c.get(1))
                        .and_then(|c| c["musicResponsiveListItemFlexColumnRenderer"]["text"]["runs"].as_array())
                        .map(|runs| {
                            runs.iter()
                                .filter_map(|r| r["text"].as_str())
                                .map(|s| s.trim().to_string())
                                .filter(|s| !s.is_empty() && s != "•" && s != "·")
                                .collect()
                        })
                        .unwrap_or_default();

                    let duration = sub_runs.iter().rev().find_map(|s| parse_mmss_to_sec(s));
                    // Skip leading YT Music type labels ("Utwór", "Song", "Wideo", "Video", "Teledysk")
                    // so the real artist is extracted instead of the type label!
                    let uploader = sub_runs
                        .iter()
                        .find(|s| {
                            !matches!(
                                s.to_lowercase().as_str(),
                                "utwór" | "utwor" | "song" | "wideo" | "video" | "teledysk" | "singiel" | "single"
                            ) && parse_mmss_to_sec(s).is_none()
                        })
                        .cloned()
                        .unwrap_or_default()
                        .replace(" oraz ", ", ");

                    if !vid.is_empty() && !title.is_empty() {
                        out.push(serde_json::json!({
                            "id": vid,
                            "title": title,
                            "uploader": uploader,
                            "duration": duration,
                            "webpage_url": format!("https://music.youtube.com/watch?v={}", vid),
                            "is_ytm_song": true
                        }));
                    }
                }
            }
            for v in map.values() {
                collect_ytm_songs(v, out);
            }
        }
        Value::Array(arr) => {
            for v in arr {
                collect_ytm_songs(v, out);
            }
        }
        _ => {}
    }
}

fn collect_yt_html_videos(val: &Value, out: &mut Vec<Value>) {
    if out.len() >= 10 {
        return;
    }
    match val {
        Value::Object(map) => {
            if let Some(renderer) = map.get("videoRenderer") {
                if let Some(vid) = renderer["videoId"].as_str() {
                    let title = renderer["title"]["runs"]
                        .as_array()
                        .map(|runs| {
                            runs.iter()
                                .filter_map(|r| r["text"].as_str())
                                .collect::<String>()
                        })
                        .or_else(|| renderer["title"]["simpleText"].as_str().map(String::from))
                        .unwrap_or_default();
                    let uploader = renderer["ownerText"]["runs"]
                        .as_array()
                        .and_then(|r| r.first())
                        .and_then(|r| r["text"].as_str())
                        .or_else(|| {
                            renderer["longBylineText"]["runs"]
                                .as_array()
                                .and_then(|r| r.first())
                                .and_then(|r| r["text"].as_str())
                        })
                        .unwrap_or_default()
                        .to_string();
                    let duration = renderer["lengthText"]["simpleText"]
                        .as_str()
                        .and_then(parse_mmss_to_sec);
                    if !vid.is_empty() && !title.is_empty() {
                        out.push(serde_json::json!({
                            "id": vid,
                            "title": title,
                            "uploader": uploader,
                            "duration": duration,
                            "webpage_url": format!("https://www.youtube.com/watch?v={}", vid),
                        }));
                    }
                }
            }
            for v in map.values() {
                collect_yt_html_videos(v, out);
            }
        }
        Value::Array(arr) => {
            for v in arr {
                collect_yt_html_videos(v, out);
            }
        }
        _ => {}
    }
}

/// YouTube's own search API (~0.4s), the one yt-dlp uses for `ytsearch`, without starting a process.
/// `None` = refused or timed out, `Some(vec![])` = nothing found.
async fn search_youtube_api(http: &Client, query: &str) -> Option<Vec<Value>> {
    // Once refused, the next requests hang as well, so the results page takes over for a minute
    static PAUSED_UNTIL: std::sync::Mutex<Option<Instant>> = std::sync::Mutex::new(None);
    if PAUSED_UNTIL.lock().unwrap().is_some_and(|until| Instant::now() < until) {
        return None;
    }
    let sent = Instant::now();
    let body = serde_json::json!({
        "context": { "client": { "clientName": "WEB", "clientVersion": "2.20260701.01.00", "hl": "en", "gl": "US" } },
        "query": query,
        "params": "EgIQAQ==" // videos only
    });
    let res = async {
        http.post("https://www.youtube.com/youtubei/v1/search?prettyPrint=false")
            .header("Origin", "https://www.youtube.com")
            .header("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36")
            .timeout(std::time::Duration::from_secs(3)) // a refused request hangs ~6s before its 403
            .json(&body)
            .send()
            .await?
            .error_for_status()?
            .json::<Value>()
            .await
    }
    .await;
    if res.is_err() {
        *PAUSED_UNTIL.lock().unwrap() = Some(Instant::now() + std::time::Duration::from_secs(SEARCH_PAUSE_SECS));
    }
    let found = res.as_ref().ok().map(|json| {
        let mut vids = Vec::new();
        collect_yt_html_videos(json, &mut vids);
        vids
    });
    trace::event("search_api", json!({
        "ms": trace::ms(sent), "found": found.as_ref().map(Vec::len), "error": res.err().map(|e| e.to_string()),
    }));
    found
}

/// Search API first, the 4x heavier results page only when the API refuses.
/// `None` = both refused, so asking again right away is pointless.
async fn search_youtube(http: &Client, query: &str) -> Option<Vec<Value>> {
    match search_youtube_api(http, query).await {
        Some(found) => Some(found),
        None => {
            // The page is refused separately; then yt-dlp (~2s) is quicker than waiting ~3s for nothing
            static PAUSED_UNTIL: std::sync::Mutex<Option<Instant>> = std::sync::Mutex::new(None);
            if PAUSED_UNTIL.lock().unwrap().is_some_and(|until| Instant::now() < until) {
                return None;
            }
            let sent = Instant::now();
            let found = search_youtube_html(http, query).await;
            if found.is_empty() {
                *PAUSED_UNTIL.lock().unwrap() = Some(Instant::now() + std::time::Duration::from_secs(SEARCH_PAUSE_SECS));
            }
            trace::event("search_page", json!({ "ms": trace::ms(sent), "found": found.len() }));
            (!found.is_empty()).then_some(found)
        }
    }
}

/// Pure-Rust (~0.45s) YouTube HTML `/results?search_query=` scraper that parses `ytInitialData`
/// directly — completely bypasses `POST /youtubei/v1/search` HTTP 403 tarpits AND avoids
/// spawning `yt-dlp.exe`!
async fn search_youtube_html(http: &Client, query: &str) -> Vec<Value> {
    let Ok(resp) = http
        .get("https://www.youtube.com/results")
        .query(&[("search_query", query)])
        .header(
            "User-Agent",
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36",
        )
        .header("Accept-Language", "en-US,en;q=0.9")
        .timeout(std::time::Duration::from_secs(7))
        .send()
        .await
    else {
        return vec![];
    };
    if !resp.status().is_success() {
        return vec![];
    }
    let Ok(html) = resp.text().await else {
        return vec![];
    };
    let marker = "var ytInitialData = ";
    let Some(start_idx) = html.find(marker) else {
        return vec![];
    };
    let rest = &html[start_idx + marker.len()..];
    let Some(end_idx) = rest.find(";</script>") else {
        return vec![];
    };
    let Ok(json) = serde_json::from_str::<Value>(&rest[..end_idx]) else {
        return vec![];
    };
    let mut vids = Vec::new();
    collect_yt_html_videos(&json, &mut vids);
    vids.truncate(8);
    vids
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct YtMatchCandidate {
    pub id: String,
    pub title: String,
    pub channel: String,
    pub duration_sec: u64,
    pub thumbnail: String,
    pub url: String,
}

/// Return top 6 YouTube candidates for manual "Switch Source" picker in the Downloader deck (~0.4s, pure Rust).
pub async fn search_ytmatch_candidates(http: &Client, query: &str) -> Vec<YtMatchCandidate> {
    let q = query.trim();
    if q.is_empty() {
        return vec![];
    }
    search_youtube(http, q)
        .await
        .unwrap_or_default()
        .into_iter()
        .filter_map(|v| {
            let id = v["id"].as_str()?.trim().to_string();
            if id.is_empty() {
                return None;
            }
            let title = v["title"].as_str().unwrap_or("Untitled").trim().to_string();
            let channel = v["uploader"].as_str().unwrap_or("YouTube").trim().to_string();
            let duration_sec = v["duration"].as_f64().unwrap_or(0.0).round() as u64;
            let thumbnail = format!("https://i.ytimg.com/vi/{}/mqdefault.jpg", id);
            let url = format!("https://www.youtube.com/watch?v={}", id);
            Some(YtMatchCandidate {
                id,
                title,
                channel,
                duration_sec,
                thumbnail,
                url,
            })
        })
        .take(6)
        .collect()
}

/// YouTube limits searches per IP: after a quick series the requests hang and end in 403, and about a minute
/// later they work again (measured 2026-12-28).
const SEARCH_PAUSE_SECS: u64 = 60;

/// Fast (~0.35s) direct YouTube Music InnerTube official Songs search (no English auto-translation,
/// no yt-dlp spawn overhead, hits official Art Tracks directly!).
/// A refusal (HTTP 403/429 or a request that hangs) pauses it for `SEARCH_PAUSE_SECS`, so bulk
/// playlists never wait 7.5s per track on a rate-limited endpoint.
async fn search_ytmusic_songs(http: &Client, query: &str) -> Vec<Value> {
    use std::sync::atomic::{AtomicU64, Ordering};
    static YTM_BLOCKED_UNTIL: AtomicU64 = AtomicU64::new(0);

    let now_secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    if now_secs < YTM_BLOCKED_UNTIL.load(Ordering::Relaxed) {
        return vec![];
    }

    let body = serde_json::json!({
        "context": {
            "client": {
                "clientName": "WEB_REMIX",
                "clientVersion": "1.20260707.12.00",
                "hl": "pl",
                "gl": "PL"
            }
        },
        "query": query,
        "params": "EgWKAQIIAWoKEAMQBBAJEAoQBQ=="
    });
    let sent = Instant::now();
    let resp = match http
        .post("https://music.youtube.com/youtubei/v1/search?prettyPrint=false")
        .header("Origin", "https://music.youtube.com")
        .header("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36")
        .timeout(std::time::Duration::from_secs(4))
        .json(&body)
        .send()
        .await
    {
        Ok(r) => r,
        Err(e) => {
            trace::event("ytm_breaker", json!({ "ms": trace::ms(sent), "error": e.to_string() }));
            YTM_BLOCKED_UNTIL.store(now_secs + SEARCH_PAUSE_SECS, Ordering::Relaxed);
            return vec![];
        }
    };
    let code = resp.status().as_u16();
    if !resp.status().is_success() {
        trace::event("ytm_http", json!({ "ms": trace::ms(sent), "http": code }));
    }
    if code == 403 || code == 429 {
        YTM_BLOCKED_UNTIL.store(now_secs + SEARCH_PAUSE_SECS, Ordering::Relaxed);
        return vec![];
    }
    if !resp.status().is_success() {
        return vec![];
    }
    let Ok(json) = resp.json::<Value>().await else {
        return vec![];
    };
    let mut songs = Vec::new();
    collect_ytm_songs(&json, &mut songs);
    songs.truncate(8);
    songs
}

/// Same artist and title but clearly another length is usually another version (radio edit, live), so the
/// search goes on before settling for it.
fn is_right_length(entry: &Value, expected_dur_sec: Option<f64>) -> bool {
    match (entry["duration"].as_f64(), expected_dur_sec) {
        (Some(got), Some(expected)) => (got - expected).abs() <= 5.0,
        _ => true,
    }
}

/// Multi-source cascade fallback:
/// 0. YouTube Music InnerTube Official Songs (~0.35s, auto-bypassed if 403/429 tarpitted!)
/// 0.5 YouTube search API, or its HTML results page when refused (~0.45s, zero yt-dlp spawn)
/// 1-5. yt-dlp CLI fallback (YouTube / SoundCloud) only if pure-HTTP tiers fail to find a confident match
async fn find_best_audio_source(
    http: &Client,
    daemon: Option<&WarmYtDlpDaemon>,
    artist: &str,
    title: &str,
    expected_dur_sec: Option<f64>,
    exclude: &[String],
) -> Result<(Value, i32, &'static str), String> {
    let excluded = |e: &Value| {
        ["id", "webpage_url", "url"].iter().filter_map(|k| e[*k].as_str()).any(|v| exclude.iter().any(|x| x == v))
    };
    let primary = extract_primary_artist(artist);
    let clean_all = artist.replace(',', " ");
    let clean_all_norm = clean_all.split_whitespace().collect::<Vec<_>>().join(" ");

    let mut best: Option<(Value, i32, &'static str)> = None;

    // Tier 0: Direct YouTube Music official Songs search (~0.35s, zero yt-dlp startup!)
    let ytm_query = if !primary.is_empty() && primary.to_lowercase() != "unknown artist" {
        format!("{} {}", primary, title)
    } else {
        title.to_string()
    };
    for entry in search_ytmusic_songs(http, &ytm_query).await.into_iter().filter(|e| !excluded(e)) {
        let sc = score_yt_music_candidate(&entry, artist, title, expected_dur_sec);
        let replace = match &best {
            None => true,
            Some((_, b_sc, _)) => sc > *b_sc,
        };
        if replace {
            best = Some((entry, sc, "YouTube"));
        }
    }
    if let Some((b_entry, b_sc, _)) = &best {
        if *b_sc >= 200 && is_right_length(b_entry, expected_dur_sec) {
            let (e, s, src) = best.unwrap();
            return Ok((e, s, src));
        }
    }

    trace::event("search_html", json!({ "best_so_far": best.as_ref().map(|b| b.1) }));
    // Tier 0.5: YouTube search without yt-dlp. "topic" favours the official art tracks but can hide small artists.
    for query in [format!("{} topic", ytm_query), ytm_query.clone()] {
        let found = search_youtube(http, &query).await;
        let refused = found.is_none();
        for entry in found.unwrap_or_default().into_iter().filter(|e| !excluded(e)) {
            let sc = score_yt_music_candidate(&entry, artist, title, expected_dur_sec);
            let replace = match &best {
                None => true,
                Some((_, b_sc, _)) => sc > *b_sc,
            };
            if replace {
                best = Some((entry, sc, "YouTube"));
            }
        }
        if let Some((b_entry, b_sc, _)) = &best {
            // A copy on a stranger's channel only wins when the second query finds no official upload
            if *b_sc >= 160 && is_right_length(b_entry, expected_dur_sec) && is_artist_channel(b_entry, artist) {
                let (e, s, src) = best.unwrap();
                return Ok((e, s, src));
            }
        }
        if refused {
            break;
        }
    }
    if let Some((b_entry, b_sc, _)) = &best {
        if *b_sc >= 160 && is_right_length(b_entry, expected_dur_sec) {
            let (e, s, src) = best.unwrap();
            return Ok((e, s, src));
        }
    }

    let mut tiers: Vec<(String, &'static str)> = Vec::new();
    if !primary.is_empty() && primary.to_lowercase() != "unknown artist" {
        tiers.push((format!("ytsearch8:{} {}", primary, title), "YouTube"));
        if clean_all_norm.to_lowercase() != primary.to_lowercase() {
            tiers.push((format!("ytsearch8:{} {}", clean_all_norm, title), "YouTube"));
        }
    }
    tiers.push((format!("ytsearch8:{}", title), "YouTube"));
    if !primary.is_empty() && primary.to_lowercase() != "unknown artist" {
        tiers.push((format!("scsearch8:{} {}", primary, title), "SoundCloud"));
    }
    tiers.push((format!("scsearch8:{}", title), "SoundCloud"));

    let mut unanswered = false;
    for (query, source) in tiers {
        let entries = search_with_ytdlp(http, daemon, &query).await;
        unanswered |= entries.is_none() && source == "YouTube";
        for entry in entries.unwrap_or_default().into_iter().filter(|e| !excluded(e)) {
            let sc = score_yt_music_candidate(&entry, artist, title, expected_dur_sec);
            let replace = match &best {
                None => true,
                Some((_, b_sc, _)) => sc > *b_sc,
            };
            if replace {
                best = Some((entry, sc, source));
            }
        }
        // Early exit on a high-confidence match (exact title + artist + duration)
        if let Some((_, b_sc, _)) = &best {
            if *b_sc >= 160 {
                break;
            }
        }
    }

    match best {
        Some((entry, sc, src)) if sc >= 40 => Ok((entry, sc, src)),
        _ if unanswered => Err("YouTube search did not answer.".into()),
        _ => Err(format!(
            "No match for \"{} — {}\" on YouTube Music or SoundCloud.",
            artist, title
        )),
    }
}

/// Resolve a Spotify / Apple Music / Tidal / Deezer track link by reading its public oEmbed &
/// OpenGraph metadata (title, artist, album, year, cover art) and matching the best source
/// across YouTube Music and SoundCloud backup via yt-dlp.
async fn resolve_catalog_via_youtube(
    http: &Client,
    raw_url: &str,
    smart_artist_split: bool,
) -> Result<ResolveResult, String> {
    // Strip tracking query params like ?si=...
    let clean_url = raw_url.split('?').next().unwrap_or(raw_url).trim();

    // 1. Try Spotify's official public oEmbed endpoint first (guaranteed JSON title + cover)
    let mut oembed_title: Option<String> = None;
    let mut oembed_thumb: Option<String> = None;
    if clean_url.to_lowercase().contains("open.spotify.com/") {
        let encoded = url::form_urlencoded::byte_serialize(clean_url.as_bytes()).collect::<String>();
        let oe_url = format!("https://open.spotify.com/oembed?url={}", encoded);
        if let Ok(resp) = http.get(&oe_url).header("User-Agent", "curl/8.0").send().await {
            if let Ok(json) = resp.json::<Value>().await {
                oembed_title = json["title"].as_str().map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
                oembed_thumb = json["thumbnail_url"].as_str().map(|s| s.to_string()).filter(|s| !s.is_empty());
            }
        }
    }

    // 2. Fetch public SSR OpenGraph tags using a non-browser UA so Spotify/Apple serve static meta tags
    let html = http
        .get(clean_url)
        .header("User-Agent", "curl/8.0")
        .send()
        .await
        .ok()
        .and_then(|r| if r.status().is_success() { Some(r) } else { None });

    let html_text = match html {
        Some(r) => r.text().await.unwrap_or_default(),
        None => String::new(),
    };

    let og_title = extract_meta_tag(&html_text, "og:title")
        .or(oembed_title)
        .ok_or_else(|| "Could not read the title from this link (make sure the track is public).".to_string())?;
    let og_desc = extract_meta_tag(&html_text, "og:description").unwrap_or_default();
    let og_image = extract_meta_tag(&html_text, "og:image").or(oembed_thumb);
    let musician = extract_meta_tag(&html_text, "music:musician_description");
    let expected_dur_sec = extract_meta_tag(&html_text, "music:duration")
        .and_then(|d| d.parse::<f64>().ok());

    // Spotify og:description format: "Artist · Album · Song · 2026"
    let parts: Vec<&str> = og_desc.split('·').map(|s| s.trim()).collect();
    let artist = musician
        .or_else(|| parts.first().filter(|s| !s.is_empty()).map(|s| s.to_string()))
        .unwrap_or_else(|| "Unknown Artist".into());
    let album = parts
        .get(1)
        .filter(|s| !s.is_empty() && *s != &"Song" && *s != &"Single")
        .map(|s| s.to_string())
        .or_else(|| Some(og_title.clone()));
    let year = parts
        .iter()
        .rev()
        .find_map(|p| if p.len() == 4 { p.parse::<u32>().ok() } else { None });

    // 3. Multi-source cascade search (YT Music Songs -> YouTube -> SoundCloud backup)
    let (best_entry, _best_score, source_name) =
        find_best_audio_source(http, None, &artist, &og_title, expected_dur_sec, &[]).await?;

    let mut track = parse_ytdlp_track(
        &best_entry,
        source_name,
        None,
        None,
        None,
        smart_artist_split,
    );

    // Overlay the clean official metadata & 640x640 cover art
    track.title = og_title.clone();
    track.artist = artist.clone();
    track.album = album;
    if year.is_some() {
        track.year = year;
    }
    if let Some(ref img) = og_image {
        track.artwork_url = Some(img.clone());
        track.artwork_url_hi_res = Some(img.clone());
    }
    track.suggested_filename = sanitize_filename(&og_title);
    if let Some(ref mut s) = track.best_stream {
        if source_name == "SoundCloud" {
            s.badge = "SC Backup • BEST".into();
        } else {
            let is_topic = best_entry["uploader"]
                .as_str()
                .unwrap_or("")
                .to_lowercase()
                .ends_with(" - topic");
            s.badge = if is_topic {
                "YT Music • BEST".into()
            } else {
                "YT Match • BEST".into()
            };
        }
    }

    Ok(ResolveResult {
        kind: "track".into(),
        title: track.title.clone(),
        artist: track.artist.clone(),
        artwork_url: track.artwork_url.clone(),
        permalink_url: track.permalink_url.clone(),
        tracks: vec![track],
        duplicate_count: 0,
        missing_count: 0,
    })
}

/// What a listener would question about a chosen recording: `(labels, probably wrong)`.
fn review_match(entry: &Value, artist: &str, title: &str, expected_sec: Option<f64>, score: i32) -> (Vec<String>, bool) {
    let found_title = entry["title"].as_str().unwrap_or("");
    let norm_title = strip_diacritics_lower(found_title);
    let norm_wanted = strip_diacritics_lower(title);
    let uploader = strip_diacritics_lower(entry["uploader"].as_str().or_else(|| entry["channel"].as_str()).unwrap_or(""));
    let mut reasons = Vec::new();
    let mut weak = false;

    let (found_marks, wanted_marks) = (version_marks(found_title), version_marks(title));
    let mut versions: Vec<String> = found_marks.difference(&wanted_marks).map(|m| m.to_string()).collect();
    versions.extend(wanted_marks.difference(&found_marks).map(|m| format!("not {m}")));
    for word in ["remix", "cover", "karaoke", "slowed", "sped up", "nightcore", "mashup", "bootleg", "reverb"] {
        let has = |t: &str| format!(" {t} ").contains(&format!(" {word} "));
        if has(&norm_title) && !has(&norm_wanted) {
            versions.push(word.to_string());
        }
    }
    versions.sort();
    weak |= !versions.is_empty();
    reasons.extend(versions);

    if let Some((got, want)) = entry["duration"].as_f64().zip(expected_sec) {
        let off = got - want;
        if off.abs() > 5.0 {
            reasons.push(format!("{}{:.0} s", if off > 0.0 { "+" } else { "−" }, off.abs()));
            weak |= off.abs() > 20.0;
        }
    }

    let artists = split_artists(artist);
    let known = |a: &String| contains_name(&uploader, a) || contains_name(&norm_title, a);
    if !artists.is_empty() && uploader != "release topic" && !artists.iter().any(known) {
        reasons.push("other channel".into());
    }

    // "Song 2" for "Song"; a year or a number from the artist's name says nothing
    let explained = format!("{norm_wanted} {} {uploader}", strip_diacritics_lower(artist));
    let number = norm_title.split_whitespace().find(|w| {
        w.len() <= 3 && w.chars().all(|c| c.is_ascii_digit()) && !explained.split_whitespace().any(|k| k == *w)
    });
    if let Some(number) = number {
        reasons.push(format!("number {number}"));
    }

    // Titles in two scripts may be translations of each other, which the score cannot tell
    let mut wanted_words = norm_wanted.split_whitespace().filter(|w| w.len() >= 2).peekable();
    let no_common_word = wanted_words.peek().is_some() && !wanted_words.any(|w| norm_title.contains(w));
    if no_common_word || (score < 160 && reasons.is_empty()) {
        reasons.push("other title".into());
        weak |= score < 160;
    }
    (reasons, weak)
}

/// Resolve a lazy `ytmatch::<artist>|||<title>|||<duration_sec>` stream spec into a verified
/// recording. A match from this session or a remembered one needs no search at all.
/// `dead` holds the video ids or page URLs that turned out not to be downloadable, e.g. age-restricted ones.
pub async fn resolve_ytmatch_url(
    http: &Client,
    daemon: Option<&WarmYtDlpDaemon>,
    spec: &str,
    dead: &[String],
) -> Result<SourceMatch, String> {
    if dead.is_empty() {
        if let Some(hit) = matches::lookup(spec) {
            trace::event("remembered", json!({ "url": hit.url }));
            return Ok(hit);
        }
    }

    let parts: Vec<&str> = spec.split("|||").collect();
    let artist = parts.first().copied().unwrap_or("").trim();
    let title = parts.get(1).copied().unwrap_or("").trim();
    let expected_dur_sec = parts
        .get(2)
        .and_then(|s| s.trim().parse::<f64>().ok())
        .filter(|d| *d > 5.0);

    let mut exclude = matches::refused(spec);
    exclude.extend_from_slice(dead);
    let (best_entry, best_score, source_name) =
        find_best_audio_source(http, daemon, artist, title, expected_dur_sec, &exclude).await?;
    if !dead.is_empty() && (best_score < 190 || !is_right_length(&best_entry, expected_dur_sec)) {
        return Err("No other upload of this track is a safe match.".into());
    }

    let (mut reasons, weak) = review_match(&best_entry, artist, title, expected_dur_sec, best_score);
    if expected_dur_sec.is_none() {
        // The length is what tells a radio edit from the album version, so the user has to look
        reasons.push("length not known".into());
    }
    trace::event("chosen", json!({
        "score": best_score, "title": best_entry["title"], "uploader": best_entry["uploader"], "reasons": reasons,
        "sec": best_entry["duration"], "want": format!("{} - {}", artist, title), "want_sec": expected_dur_sec,
    }));

    let id = best_entry["id"].as_str().unwrap_or("");
    let url = best_entry["webpage_url"]
        .as_str()
        .or_else(|| best_entry["url"].as_str())
        .map(|u| {
            if u.starts_with("http://") || u.starts_with("https://") {
                u.to_string()
            } else if source_name == "YouTube" && !id.is_empty() {
                format!("https://www.youtube.com/watch?v={}", id)
            } else {
                u.to_string()
            }
        })
        .filter(|u| !u.is_empty())
        .ok_or_else(|| "The matched track has no URL.".to_string())?;

    let found = SourceMatch {
        url,
        title: best_entry["title"].as_str().unwrap_or("").trim().to_string(),
        channel: best_entry["uploader"].as_str().or_else(|| best_entry["channel"].as_str()).unwrap_or("").trim().to_string(),
        duration_sec: best_entry["duration"].as_f64(),
        wanted_sec: expected_dur_sec,
        weak,
        confirmed: false,
        reasons,
    };
    // Without a known length a wrong version cannot be ruled out
    let trusted = found.reasons.is_empty() && best_score >= 200 && expected_dur_sec.is_some() && found.duration_sec.is_some();
    matches::remember(spec, &found, trusted);
    Ok(found)
}

fn parse_spotify_kind_and_id(raw_url: &str) -> Option<(String, String)> {
    let re = regex::Regex::new(r"open\.spotify\.com/(?:intl-[a-z]{2}/)?(track|album|playlist)/([a-zA-Z0-9]+)").ok()?;
    let caps = re.captures(raw_url)?;
    Some((caps.get(1)?.as_str().to_string(), caps.get(2)?.as_str().to_string()))
}

fn extract_embed_cover(ent: &Value) -> Option<String> {
    if let Some(arr) = ent["visualIdentity"]["image"].as_array() {
        if let Some(best) = arr.first().and_then(|v| v["url"].as_str()) {
            return Some(best.to_string());
        }
    }
    if let Some(arr) = ent["coverArt"]["sources"].as_array() {
        if let Some(best) = arr.first().and_then(|v| v["url"].as_str()) {
            return Some(best.to_string());
        }
    }
    None
}

fn extract_spotify_track_id(uri_or_url: &str) -> Option<String> {
    let s = uri_or_url.trim();
    if let Some(rest) = s.strip_prefix("spotify:track:") {
        let id = rest.split([':', '?', '#']).next().unwrap_or("").trim();
        if !id.is_empty() {
            return Some(id.to_string());
        }
    }
    if let Some(idx) = s.find("/track/") {
        let rest = &s[idx + 7..];
        let id = rest.split(['?', '#', '/']).next().unwrap_or("").trim();
        if !id.is_empty() {
            return Some(id.to_string());
        }
    }
    None
}

fn upgrade_spotify_cover_hd(url: &str) -> String {
    // Spotify oEmbed returns 300x300 (ab67616d00001e02); swap prefix to 640x640 HD (ab67616d0000b273).
    url.replace("ab67616d00001e02", "ab67616d0000b273")
}

async fn fetch_spotify_track_oembed_cover(http: &Client, track_id: &str) -> Option<String> {
    let url = format!(
        "https://open.spotify.com/oembed?url=https://open.spotify.com/track/{}",
        track_id
    );
    let resp = http
        .get(&url)
        .header("User-Agent", "Mozilla/5.0")
        .send()
        .await
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let json: Value = resp.json().await.ok()?;
    let thumb = json["thumbnail_url"].as_str()?.trim();
    if thumb.is_empty() {
        None
    } else {
        Some(upgrade_spotify_cover_hd(thumb))
    }
}

/// Fetch a single page (up to 100 tracks) of a Spotify playlist via the public Pathfinder GraphQL
/// endpoint using the anonymous `accessToken` already embedded in the Spotify embed page.
async fn fetch_spotify_pathfinder_page(
    http: &Client,
    token: &str,
    playlist_id: &str,
    offset: usize,
    limit: usize,
) -> Result<(usize, Vec<Value>), String> {
    const HASH: &str = "7982b11e21535cd2594badc40030b745671b61a1fa66766e569d45e6364f3422";
    let variables = serde_json::json!({
        "uri": format!("spotify:playlist:{}", playlist_id),
        "offset": offset,
        "limit": limit,
    })
    .to_string();
    let extensions = serde_json::json!({
        "persistedQuery": {
            "version": 1,
            "sha256Hash": HASH,
        }
    })
    .to_string();

    let resp = http
        .get("https://api-partner.spotify.com/pathfinder/v1/query")
        .query(&[
            ("operationName", "fetchPlaylistContents"),
            ("variables", variables.as_str()),
            ("extensions", extensions.as_str()),
        ])
        .header("Authorization", format!("Bearer {}", token))
        .header(
            "User-Agent",
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
        )
        .header("Accept", "application/json")
        .header("app-platform", "WebPlayer")
        .timeout(std::time::Duration::from_secs(12))
        .send()
        .await
        .map_err(|e| format!("Pathfinder HTTP error: {}", e))?;

    if !resp.status().is_success() {
        return Err(format!("Pathfinder HTTP {}", resp.status().as_u16()));
    }

    let j: Value = resp
        .json()
        .await
        .map_err(|e| format!("Pathfinder JSON error: {}", e))?;

    if j.get("errors").is_some() {
        return Err("Pathfinder GraphQL returned errors".into());
    }

    let content = &j["data"]["playlistV2"]["content"];
    let total = content["totalCount"].as_u64().unwrap_or(0) as usize;
    let items = content["items"].as_array().cloned().unwrap_or_default();
    Ok((total, items))
}

/// Paginate ALL tracks of a public Spotify playlist (>100, e.g. 255, 500, 1000+ tracks)
/// concurrently in pages of 100, including each track's true hi-res album cover & album name.
async fn fetch_all_spotify_playlist_tracks_pathfinder(
    http: &Client,
    token: &str,
    playlist_id: &str,
    coll_artist: &str,
    fallback_year: Option<u32>,
) -> Result<(Vec<TrackInfo>, usize), String> {
    use futures::stream::{self, StreamExt};

    const PAGE_SIZE: usize = 100;
    let (total, first_items) =
        fetch_spotify_pathfinder_page(http, token, playlist_id, 0, PAGE_SIZE).await?;
    if first_items.is_empty() {
        return Err("Pathfinder returned empty track list".into());
    }

    let mut missing = 0usize;
    let mut pages: Vec<(usize, Vec<Value>)> = vec![(0, first_items)];
    if total > PAGE_SIZE {
        let offsets: Vec<usize> = (PAGE_SIZE..total).step_by(PAGE_SIZE).collect();
        let mut fetches = stream::iter(offsets.into_iter().map(|off| {
            let client = http.clone();
            let tok = token.to_string();
            let pid = playlist_id.to_string();
            async move {
                let mut res = Err(String::new());
                for delay_ms in [0, 700, 2000] {
                    tokio::time::sleep(std::time::Duration::from_millis(delay_ms)).await;
                    res = fetch_spotify_pathfinder_page(&client, &tok, &pid, off, PAGE_SIZE).await;
                    if res.is_ok() {
                        break;
                    }
                }
                (off, res)
            }
        }))
        .buffer_unordered(4);

        while let Some((off, res)) = fetches.next().await {
            match res {
                Ok((_t, items)) => pages.push((off, items)),
                Err(_) => missing += PAGE_SIZE.min(total - off),
            }
        }
        pages.sort_by_key(|(off, _)| *off);
    }

    let all_raw: Vec<Value> = pages.into_iter().flat_map(|(_, items)| items).collect();
    let total_u32 = all_raw.len() as u32;
    let mut tracks = Vec::with_capacity(all_raw.len());

    for (idx, item) in all_raw.iter().enumerate() {
        let td = &item["itemV2"]["data"];
        let Some(t_title_raw) = td["name"].as_str() else {
            continue;
        };
        let t_title = t_title_raw.trim().to_string();
        if t_title.is_empty() {
            continue;
        }
        let t_artist = td["artists"]["items"]
            .as_array()
            .map(|arr| {
                arr.iter()
                    .filter_map(|a| a["profile"]["name"].as_str())
                    .map(|s| s.trim())
                    .filter(|s| !s.is_empty())
                    .collect::<Vec<_>>()
                    .join(", ")
            })
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| coll_artist.to_string());

        let t_album = td["albumOfTrack"]["name"]
            .as_str()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .or_else(|| Some(t_title.clone()));

        // Pick largest cover art (640x640) and medium (300x300) directly from albumOfTrack.coverArt.sources
        let mut best_cover: Option<(u64, String)> = None;
        let mut mid_cover: Option<(u64, String)> = None;
        if let Some(sources) = td["albumOfTrack"]["coverArt"]["sources"].as_array() {
            for s in sources {
                if let Some(u) = s["url"].as_str() {
                    let w = s["width"].as_u64().unwrap_or(0);
                    if best_cover.as_ref().map(|(bw, _)| w > *bw).unwrap_or(true) {
                        best_cover = Some((w, u.to_string()));
                    }
                    if w >= 250 && w <= 400 {
                        mid_cover = Some((w, u.to_string()));
                    }
                }
            }
        }
        let hi_res = best_cover.map(|(_, u)| u);
        let std_art = mid_cover.map(|(_, u)| u).or_else(|| hi_res.clone());

        let t_uri = td["uri"].as_str().unwrap_or("");
        let t_id = extract_spotify_track_id(t_uri);
        let t_permalink = t_id
            .as_deref()
            .map(|tid| format!("https://open.spotify.com/track/{}", tid))
            .unwrap_or_else(|| format!("https://open.spotify.com/playlist/{}", playlist_id));

        let duration_ms = td["trackDuration"]["totalMilliseconds"]
            .as_u64()
            .unwrap_or(0);
        let dur_sec = (duration_ms as f64 / 1000.0).round() as u64;
        let stream = StreamCandidate {
            kind: StreamKind::Transcoding,
            protocol: StreamProtocol::Progressive,
            codec: StreamCodec::Original,
            bitrate_kbps: 160,
            url: format!("ytmatch::{}|||{}|||{}", t_artist, t_title, dur_sec),
            badge: "YT Music".into(),
            is_original_download: false,
        };

        tracks.push(TrackInfo {
            id: hash_str_to_u64(&format!("spotify:playlist:{}:{}", t_uri, idx)),
            title: t_title.clone(),
            raw_title: t_title.clone(),
            artist: t_artist.clone(),
            uploader: t_artist.clone(),
            album: t_album,
            genre: None,
            year: fallback_year,
            duration_ms,
            playback_count: None,
            permalink_url: t_permalink,
            artwork_url: std_art,
            artwork_url_hi_res: hi_res,
            waveform_url: None,
            track_number: Some((tracks.len() + 1) as u32),
            track_total: Some(total_u32),
            best_stream: Some(stream.clone()),
            streams: vec![stream],
            duplicate_status: DuplicateStatus::None,
            suggested_filename: sanitize_filename(&t_title),
            bpm: None,
            initial_key: None,
            source_url: None,
        });
    }

    let final_total = tracks.len() as u32;
    for t in &mut tracks {
        t.track_total = Some(final_total);
    }
    Ok((tracks, missing))
}

/// Lightning-fast (~0.3s) Spotify Track, Album, and Playlist resolver using Spotify's public
/// embed `__NEXT_DATA__` JSON + paginated Pathfinder GraphQL for full playlists (>100 tracks).
/// Matches audio lazily via strict YT Music verification on Play/Download.
fn extract_spotify_og_album(html: &str) -> Option<String> {
    let og_desc = extract_meta_tag(html, "og:description")?;
    let parts: Vec<&str> = og_desc.split('·').map(|s| s.trim()).collect();
    parts
        .get(1)
        .filter(|s| {
            !s.is_empty()
                && !s.eq_ignore_ascii_case("Song")
                && !s.eq_ignore_ascii_case("Single")
                && !s.eq_ignore_ascii_case("Utwór")
                && !s.eq_ignore_ascii_case("EP")
        })
        .map(|s| s.to_string())
}

async fn resolve_spotify_embed(http: &Client, kind: &str, id: &str) -> Result<ResolveResult, String> {
    let embed_url = format!("https://open.spotify.com/embed/{}/{}", kind, id);
    let embed_fut = async {
        http.get(&embed_url)
            .header("User-Agent", "curl/8.0")
            .send()
            .await
            .map_err(|e| format!("Could not load data from Spotify: {}", e))?
            .text()
            .await
            .map_err(|e| format!("Could not read Spotify data: {}", e))
    };
    // For single tracks, fetch open.spotify.com/track/{id} in parallel (~0 ms extra latency)
    // because Spotify's embed JSON omits the album name while og:description includes it!
    let track_album_fut = async {
        if kind != "track" {
            return None;
        }
        let page_url = format!("https://open.spotify.com/track/{}", id);
        let resp = http
            .get(&page_url)
            .header("User-Agent", "Mozilla/5.0")
            .timeout(std::time::Duration::from_secs(4))
            .send()
            .await
            .ok()?;
        let page_html = resp.text().await.ok()?;
        extract_spotify_og_album(&page_html)
    };
    let (html_res, page_album) = tokio::join!(embed_fut, track_album_fut);
    let html = html_res?;

    let re = regex::Regex::new(r#"<script id="__NEXT_DATA__" type="application/json">(.+?)</script>"#)
        .map_err(|e| e.to_string())?;
    let json_str = re
        .captures(&html)
        .and_then(|c| c.get(1))
        .map(|m| m.as_str())
        .ok_or_else(|| "Could not read the track or playlist from Spotify.".to_string())?;

    let root: Value = serde_json::from_str(json_str)
        .map_err(|e| format!("Could not parse Spotify data: {}", e))?;
    let ent = &root["props"]["pageProps"]["state"]["data"]["entity"];
    if ent.is_null() {
        return Err("Spotify returned nothing (make sure the link is public).".into());
    }

    let cover = extract_embed_cover(ent);
    let year = ent["releaseDate"]["isoString"]
        .as_str()
        .and_then(|s| s.get(0..4))
        .and_then(|y| y.parse::<u32>().ok());

    if kind == "track" {
        let title = ent["name"]
            .as_str()
            .or_else(|| ent["title"].as_str())
            .unwrap_or("Untitled")
            .trim()
            .to_string();
        let artist = ent["artists"]
            .as_array()
            .map(|arr| {
                arr.iter()
                    .filter_map(|a| a["name"].as_str())
                    .collect::<Vec<_>>()
                    .join(", ")
            })
            .filter(|s| !s.is_empty())
            .or_else(|| ent["subtitle"].as_str().map(|s| s.to_string()))
            .unwrap_or_else(|| "Unknown Artist".into());
        let duration_ms = ent["duration"].as_u64().unwrap_or(0);
        let dur_sec = (duration_ms as f64 / 1000.0).round() as u64;
        let stream = StreamCandidate {
            kind: StreamKind::Transcoding,
            protocol: StreamProtocol::Progressive,
            codec: StreamCodec::Original,
            bitrate_kbps: 160,
            url: format!("ytmatch::{}|||{}|||{}", artist, title, dur_sec),
            badge: "YT Music".into(),
            is_original_download: false,
        };
        let track = TrackInfo {
            id: hash_str_to_u64(&format!("spotify:track:{}", id)),
            title: title.clone(),
            raw_title: title.clone(),
            artist: artist.clone(),
            uploader: artist.clone(),
            album: page_album.or_else(|| Some(title.clone())),
            genre: None,
            year,
            duration_ms,
            playback_count: None,
            permalink_url: format!("https://open.spotify.com/track/{}", id),
            artwork_url: cover.clone(),
            artwork_url_hi_res: cover.clone(),
            waveform_url: None,
            track_number: None,
            track_total: None,
            best_stream: Some(stream.clone()),
            streams: vec![stream],
            duplicate_status: DuplicateStatus::None,
            suggested_filename: sanitize_filename(&title),
            bpm: None,
            initial_key: None,
            source_url: None,
        };
        return Ok(ResolveResult {
            kind: "track".into(),
            title,
            artist,
            artwork_url: cover,
            permalink_url: track.permalink_url.clone(),
            tracks: vec![track],
            duplicate_count: 0,
            missing_count: 0,
        });
    }

    // Album or Playlist!
    let coll_title = ent["name"]
        .as_str()
        .or_else(|| ent["title"].as_str())
        .unwrap_or("Spotify Collection")
        .trim()
        .to_string();
    let coll_artist = ent["subtitle"]
        .as_str()
        .unwrap_or("Spotify")
        .trim()
        .to_string();

    let raw_list = ent["trackList"].as_array().cloned().unwrap_or_default();
    let total = raw_list.len() as u32;
    let is_playlist = kind == "playlist";

    // Spotify's /embed/playlist/ HTML caps `trackList` at 100 tracks. Use the anonymous session
    // `accessToken` already present in `__NEXT_DATA__` to paginate ALL tracks (100, 255, 1000+!)
    // via Spotify's Pathfinder GraphQL endpoint, including each track's real album & 640px cover!
    if is_playlist {
        if let Some(token) = root["props"]["pageProps"]["state"]["settings"]["session"]["accessToken"].as_str() {
            if !token.is_empty() {
                if let Ok((full_tracks, missing_count)) = fetch_all_spotify_playlist_tracks_pathfinder(
                    http,
                    token,
                    id,
                    &coll_artist,
                    year,
                )
                .await
                {
                    if !full_tracks.is_empty() {
                        return Ok(ResolveResult {
                            kind: "playlist".into(),
                            title: coll_title,
                            artist: coll_artist,
                            artwork_url: cover,
                            permalink_url: format!("https://open.spotify.com/{}/{}", kind, id),
                            tracks: full_tracks,
                            duplicate_count: 0,
                            missing_count,
                        });
                    }
                }
            }
        }
    }

    // Fallback (or Album): use the embed trackList + per-track oEmbed covers for playlists
    let per_track_covers: Vec<Option<String>> = if is_playlist {
        use futures::stream::{self, StreamExt};
        let track_ids: Vec<(usize, Option<String>)> = raw_list
            .iter()
            .enumerate()
            .map(|(i, item)| {
                let tid = item["uri"]
                    .as_str()
                    .and_then(extract_spotify_track_id);
                (i, tid)
            })
            .collect();
        let mut results = vec![None; raw_list.len()];
        let mut fetches = stream::iter(track_ids.into_iter().map(|(i, tid)| {
            let client = http.clone();
            async move {
                let art = match tid {
                    Some(id_s) => fetch_spotify_track_oembed_cover(&client, &id_s).await,
                    None => None,
                };
                (i, art)
            }
        }))
        .buffer_unordered(12);
        while let Some((i, art)) = fetches.next().await {
            results[i] = art;
        }
        results
    } else {
        // For albums, the album cover IS the cover for every track on the album.
        vec![cover.clone(); raw_list.len()]
    };

    let mut tracks = Vec::with_capacity(raw_list.len());

    for (idx, item) in raw_list.iter().enumerate() {
        let t_title = item["title"].as_str().unwrap_or("Untitled").trim().to_string();
        let t_artist = item["subtitle"]
            .as_str()
            .unwrap_or(&coll_artist)
            .replace('\u{a0}', " ")
            .trim()
            .to_string();
        let t_uri = item["uri"].as_str().unwrap_or("");
        let t_id = extract_spotify_track_id(t_uri);
        let t_permalink = t_id
            .as_deref()
            .map(|tid| format!("https://open.spotify.com/track/{}", tid))
            .unwrap_or_else(|| format!("https://open.spotify.com/{}/{}", kind, id));
        let t_cover = per_track_covers.get(idx).cloned().flatten();
        let duration_ms = item["duration"].as_u64().unwrap_or(0);
        let dur_sec = (duration_ms as f64 / 1000.0).round() as u64;
        let stream = StreamCandidate {
            kind: StreamKind::Transcoding,
            protocol: StreamProtocol::Progressive,
            codec: StreamCodec::Original,
            bitrate_kbps: 160,
            url: format!("ytmatch::{}|||{}|||{}", t_artist, t_title, dur_sec),
            badge: "YT Music".into(),
            is_original_download: false,
        };
        tracks.push(TrackInfo {
            id: hash_str_to_u64(&format!("spotify:{}:{}:{}", kind, t_uri, idx)),
            title: t_title.clone(),
            raw_title: t_title.clone(),
            artist: t_artist.clone(),
            uploader: t_artist.clone(),
            album: if is_playlist { Some(t_title.clone()) } else { Some(coll_title.clone()) },
            genre: None,
            year,
            duration_ms,
            playback_count: None,
            permalink_url: t_permalink,
            artwork_url: t_cover.clone(),
            artwork_url_hi_res: t_cover,
            waveform_url: None,
            track_number: Some((idx + 1) as u32),
            track_total: Some(total),
            best_stream: Some(stream.clone()),
            streams: vec![stream],
            duplicate_status: DuplicateStatus::None,
            suggested_filename: sanitize_filename(&t_title),
            bpm: None,
            initial_key: None,
            source_url: None,
        });
    }

    Ok(ResolveResult {
        kind: "playlist".into(),
        title: coll_title,
        artist: coll_artist,
        artwork_url: cover,
        permalink_url: format!("https://open.spotify.com/{}/{}", kind, id),
        tracks,
        duplicate_count: 0,
        missing_count: 0,
    })
}

/// Resolve any non-SoundCloud URL (Spotify tracks/albums/playlists, YouTube, YT Music, Bandcamp, TikTok, 1000+ sites).
pub async fn resolve_universal(
    http: &Client,
    raw_url: &str,
    smart_artist_split: bool,
) -> Result<ResolveResult, String> {
    let url = raw_url.trim();
    if url.is_empty() {
        return Err("The link is empty".into());
    }
    if let Some((kind, id)) = parse_spotify_kind_and_id(url) {
        match resolve_spotify_embed(http, &kind, &id).await {
            Ok(res) => return Ok(res),
            Err(e) => {
                // Only fall back to single-track YT search for single tracks — never resolve a failed playlist/album as 1 song!
                if kind != "track" {
                    return Err(e);
                }
            }
        }
    }
    if is_drm_catalog_url(url) {
        return resolve_catalog_via_youtube(http, url, smart_artist_split).await;
    }
    resolve_universal_direct(http, url, smart_artist_split).await
}

async fn resolve_universal_direct(
    http: &Client,
    url: &str,
    smart_artist_split: bool,
) -> Result<ResolveResult, String> {
    let ytdlp = ensure_ytdlp(http).await?;

    let mut cmd = Command::new(&ytdlp);
    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);
    cmd.kill_on_drop(true);
    cmd.args([
        "--dump-single-json",
        "--flat-playlist",
        "--no-warnings",
        url,
    ]);

    let out = cmd
        .output()
        .await
        .map_err(|e| format!("Could not start yt-dlp: {}", e))?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        if stderr.to_lowercase().contains("drm") {
            return Err("This link is DRM-protected and cannot be downloaded directly.".into());
        }
        return Err(if stderr.is_empty() {
            "Could not analyze this link.".into()
        } else {
            stderr
                .lines()
                .find(|l| l.starts_with("ERROR:"))
                .unwrap_or_else(|| stderr.lines().last().unwrap_or(&stderr))
                .to_string()
        });
    }

    let json: Value = serde_json::from_slice(&out.stdout)
        .map_err(|e| format!("Could not parse yt-dlp metadata: {}", e))?;

    let extractor = json["extractor_key"]
        .as_str()
        .or_else(|| json["extractor"].as_str())
        .unwrap_or("Web")
        .to_string();

    if json["_type"].as_str() == Some("playlist") || json["entries"].is_array() {
        let pl_title = json["title"]
            .as_str()
            .unwrap_or("Playlist")
            .to_string();
        let pl_artist = json["uploader"]
            .as_str()
            .or_else(|| json["channel"].as_str())
            .unwrap_or(&extractor)
            .to_string();
        let entries = json["entries"].as_array().cloned().unwrap_or_default();
        let total = entries.len() as u32;
        let mut tracks = Vec::with_capacity(entries.len());

        for (idx, entry) in entries.iter().enumerate() {
            if entry.is_null() {
                continue;
            }
            let t = parse_ytdlp_track(
                entry,
                &extractor,
                Some(&pl_title),
                Some((idx + 1) as u32),
                Some(total),
                smart_artist_split,
            );
            tracks.push(t);
        }

        let pl_art = best_thumbnail(&json)
            .or_else(|| tracks.first().and_then(|t| t.artwork_url.clone()));

        Ok(ResolveResult {
            kind: "playlist".into(),
            title: pl_title,
            artist: pl_artist,
            artwork_url: pl_art,
            permalink_url: json["webpage_url"].as_str().unwrap_or(url).to_string(),
            tracks,
            duplicate_count: 0,
            missing_count: 0,
        })
    } else {
        let track = parse_ytdlp_track(&json, &extractor, None, None, None, smart_artist_split);
        Ok(ResolveResult {
            kind: "track".into(),
            title: track.title.clone(),
            artist: track.artist.clone(),
            artwork_url: track.artwork_url_hi_res.clone().or(track.artwork_url.clone()),
            permalink_url: track.permalink_url.clone(),
            tracks: vec![track],
            duplicate_count: 0,
            missing_count: 0,
        })
    }
}

fn best_thumbnail(v: &Value) -> Option<String> {
    if let Some(t) = v["thumbnail"].as_str().filter(|s| !s.is_empty()) {
        return Some(t.to_string());
    }
    if let Some(arr) = v["thumbnails"].as_array() {
        if let Some(last) = arr.last() {
            if let Some(u) = last["url"].as_str().filter(|s| !s.is_empty()) {
                return Some(u.to_string());
            }
        }
    }
    None
}

pub(crate) fn hash_str_to_u64(s: &str) -> u64 {
    let mut h: u64 = 14695981039346656037;
    for b in s.as_bytes() {
        h ^= *b as u64;
        h = h.wrapping_mul(1099511628211);
    }
    h
}

fn parse_ytdlp_track(
    v: &Value,
    extractor: &str,
    playlist_title: Option<&str>,
    track_number: Option<u32>,
    track_total: Option<u32>,
    smart_artist_split: bool,
) -> TrackInfo {
    let id_str = v["id"].as_str().unwrap_or("");
    let id = hash_str_to_u64(&format!("{}:{}", extractor, id_str));

    let raw_title = v["track"]
        .as_str()
        .or_else(|| v["title"].as_str())
        .unwrap_or("Untitled")
        .to_string();

    let uploader = v["uploader"]
        .as_str()
        .or_else(|| v["channel"].as_str())
        .unwrap_or("Unknown Artist")
        .trim_end_matches(" - Topic")
        .to_string();

    let meta_artist = v["artist"]
        .as_str()
        .or_else(|| v["creator"].as_str())
        .map(|s| s.trim_end_matches(" - Topic"));

    let (artist, title) =
        parse_artist_and_title(&raw_title, &uploader, meta_artist, smart_artist_split);

    let album = playlist_title
        .map(|s| s.to_string())
        .or_else(|| v["album"].as_str().filter(|s| !s.trim().is_empty()).map(|s| s.to_string()))
        .or_else(|| Some(title.clone()));

    let year = v["release_year"]
        .as_u64()
        .map(|y| y as u32)
        .or_else(|| {
            v["upload_date"]
                .as_str()
                .and_then(|d| d.get(0..4))
                .and_then(|y| y.parse::<u32>().ok())
        });

    let duration_ms = v["duration"]
        .as_f64()
        .map(|d| (d * 1000.0) as u64)
        .unwrap_or(0);

    let playback_count = v["view_count"].as_u64();

    let permalink_url = v["webpage_url"]
        .as_str()
        .or_else(|| v["url"].as_str())
        .map(|u| {
            if u.starts_with("http://") || u.starts_with("https://") {
                u.to_string()
            } else if extractor.to_lowercase().contains("youtube") && !id_str.is_empty() {
                format!("https://www.youtube.com/watch?v={}", id_str)
            } else {
                u.to_string()
            }
        })
        .unwrap_or_default();

    let thumb = best_thumbnail(v);
    let best_badge = detect_best_audio_badge(v, extractor);

    let stream = StreamCandidate {
        kind: StreamKind::Transcoding,
        protocol: StreamProtocol::Progressive,
        codec: StreamCodec::Original,
        bitrate_kbps: best_badge.1,
        url: format!("ytdlp::{}", permalink_url),
        badge: best_badge.0,
        is_original_download: false,
    };

    let suggested_filename = sanitize_filename(&title);

    TrackInfo {
        id,
        title,
        raw_title,
        artist,
        uploader,
        album,
        genre: v["genre"].as_str().map(|s| s.to_string()),
        year,
        duration_ms,
        playback_count,
        permalink_url,
        artwork_url: thumb.clone(),
        artwork_url_hi_res: thumb,
        waveform_url: None,
        track_number,
        track_total,
        best_stream: Some(stream.clone()),
        streams: vec![stream],
        duplicate_status: DuplicateStatus::None,
        suggested_filename,
        bpm: None,
        initial_key: None,
        source_url: None,
    }
}

fn detect_best_audio_badge(v: &Value, extractor: &str) -> (String, u32) {
    let mut best_abr: f64 = 0.0;
    let mut best_codec = String::new();
    if let Some(formats) = v["formats"].as_array() {
        for f in formats {
            let acodec = f["acodec"].as_str().unwrap_or("none");
            let vcodec = f["vcodec"].as_str().unwrap_or("none");
            if acodec == "none" {
                continue;
            }
            let abr = f["abr"].as_f64().or_else(|| f["tbr"].as_f64()).unwrap_or(0.0);
            // Prefer audio-only streams
            let bonus = if vcodec == "none" { 1000.0 } else { 0.0 };
            if abr + bonus > best_abr {
                best_abr = abr + bonus;
                best_codec = acodec.to_lowercase();
            }
        }
    }
    let clean_abr = if best_abr >= 1000.0 {
        (best_abr - 1000.0).round() as u32
    } else {
        best_abr.round() as u32
    };
    let short_site = extractor
        .replace("Tab", "")
        .replace("Youtube", "YT");
    if clean_abr > 0 {
        let cname = if best_codec.contains("opus") {
            "OPUS"
        } else if best_codec.contains("mp4a") || best_codec.contains("aac") {
            "AAC"
        } else if best_codec.contains("flac") {
            "FLAC"
        } else if best_codec.contains("mp3") {
            "MP3"
        } else {
            "AUDIO"
        };
        (format!("{} {} {}k", short_site, cname, clean_abr), clean_abr)
    } else {
        (format!("{} BEST", short_site), 160)
    }
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserCookieSource {
    pub id: String,
    pub label: String,
}

fn find_newest_gecko_profile(profiles_dir: &Path) -> Option<PathBuf> {
    let entries = std::fs::read_dir(profiles_dir).ok()?;
    let mut best: Option<(std::time::SystemTime, PathBuf)> = None;
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        let cookies_db = path.join("cookies.sqlite");
        if let Ok(meta) = std::fs::metadata(&cookies_db) {
            let mtime = meta.modified().unwrap_or(std::time::SystemTime::UNIX_EPOCH);
            if best.as_ref().map(|(t, _)| mtime > *t).unwrap_or(true) {
                best = Some((mtime, path));
            }
        }
    }
    best.map(|(_, p)| p)
}

/// Auto-detect browsers installed on this machine so users of Zen, LibreWolf, Floorp,
/// Waterfox, Vivaldi, Opera GX, Firefox, Chrome, Edge, Brave, etc. can pick their real browser.
pub fn detect_installed_browsers() -> Vec<BrowserCookieSource> {
    let mut out = Vec::new();
    let roaming = dirs::config_dir();
    let local = dirs::data_local_dir();

    if let Some(ref appdata) = roaming {
        // Gecko / Firefox-based browsers (unencrypted SQLite cookies — work even while open!)
        let gecko_specs: [(&str, &[&str]); 5] = [
            ("Zen Browser", &["zen", "Profiles"]),
            ("Firefox", &["Mozilla", "Firefox", "Profiles"]),
            ("LibreWolf", &["librewolf", "Profiles"]),
            ("Floorp", &["Floorp", "Profiles"]),
            ("Waterfox", &["Waterfox", "Profiles"]),
        ];
        for (label, segs) in gecko_specs {
            let mut dir = appdata.clone();
            for s in segs {
                dir = dir.join(s);
            }
            if let Some(profile) = find_newest_gecko_profile(&dir) {
                out.push(BrowserCookieSource {
                    id: format!("firefox:{}", profile.to_string_lossy()),
                    label: label.to_string(),
                });
            }
        }

        // Opera / Opera GX live in %APPDATA%\Opera Software
        let opera_gx = appdata.join("Opera Software").join("Opera GX Stable");
        if opera_gx.is_dir() {
            out.push(BrowserCookieSource {
                id: format!("opera:{}", opera_gx.to_string_lossy()),
                label: "Opera GX".to_string(),
            });
        }
        let opera_std = appdata.join("Opera Software").join("Opera Stable");
        if opera_std.is_dir() {
            out.push(BrowserCookieSource {
                id: "opera".to_string(),
                label: "Opera".to_string(),
            });
        }
    }

    if let Some(ref localdata) = local {
        let chromium_specs: [(&str, &str, &[&str]); 4] = [
            ("chrome", "Chrome", &["Google", "Chrome", "User Data"]),
            ("edge", "Edge", &["Microsoft", "Edge", "User Data"]),
            ("brave", "Brave", &["BraveSoftware", "Brave-Browser", "User Data"]),
            ("vivaldi", "Vivaldi", &["Vivaldi", "User Data"]),
        ];
        for (token, label, segs) in chromium_specs {
            let mut dir = localdata.clone();
            for s in segs {
                dir = dir.join(s);
            }
            if dir.is_dir() {
                out.push(BrowserCookieSource {
                    id: token.to_string(),
                    label: label.to_string(),
                });
            }
        }
    }

    out
}

fn apply_cookies_arg(cmd: &mut Command, cookies_browser: Option<&str>) {
    let raw = match cookies_browser.map(str::trim).filter(|s| !s.is_empty()) {
        Some(s) => s,
        None => return,
    };
    if let Some(file_path) = raw.strip_prefix("file:") {
        let p = Path::new(file_path);
        if p.is_file() {
            cmd.arg("--cookies").arg(p);
        }
        return;
    }
    if let Some((engine, profile_path)) = raw.split_once(':') {
        let eng = engine.to_ascii_lowercase();
        if matches!(eng.as_str(), "firefox" | "chrome" | "edge" | "brave" | "opera" | "vivaldi")
            && Path::new(profile_path).is_dir()
        {
            cmd.arg("--cookies-from-browser")
                .arg(format!("{}:{}", eng, profile_path));
        }
        return;
    }
    let lower = raw.to_ascii_lowercase();
    if matches!(
        lower.as_str(),
        "chrome" | "edge" | "firefox" | "brave" | "opera" | "vivaldi"
    ) {
        cmd.args(["--cookies-from-browser", lower.as_str()]);
    }
}

/// Download best audio for any yt-dlp URL to `dest_path` with live progress callbacks.
/// When `fast_mode` is enabled, tries `android_vr` first (skipping slow Node.js JS challenge
/// and remote component checks) and automatically falls back to `node / quickjs + ejs:github`.
pub async fn download_with_ytdlp<F>(
    http: &Client,
    page_url: &str,
    dest_path: &Path,
    fast_mode: bool,
    cookies_browser: Option<&str>,
    cancel: Arc<AtomicBool>,
    mut on_progress: F,
) -> Result<(), String>
where
    F: FnMut(f32, f32),
{
    let ytdlp = ensure_ytdlp(http).await?;
    // (format_selector, use_fast_android_vr_without_js_challenge)
    let mut attempts: Vec<(&str, bool)> = Vec::new();
    if fast_mode {
        attempts.push((
            "bestaudio[abr>=220]/bestaudio[acodec=opus]/bestaudio[ext=webm]/bestaudio[ext=m4a]/bestaudio/best",
            true,
        ));
    }
    attempts.push((
        "bestaudio[abr>=220]/bestaudio[acodec=opus]/bestaudio[ext=webm]/bestaudio[ext=m4a]/bestaudio/best",
        false,
    ));
    attempts.push(("bestaudio[ext=m4a]/bestaudio/best", false));

    let mut last_err = String::from("yt-dlp failed while downloading audio");

    for (attempt_idx, (fmt, use_fast_client)) in attempts.iter().enumerate() {
        let attempt_start = Instant::now();
        if attempt_idx > 0 {
            let _ = tokio::fs::remove_file(dest_path).await;
        }
        let mut cmd = Command::new(&ytdlp);
        #[cfg(target_os = "windows")]
        cmd.creation_flags(CREATE_NO_WINDOW);
        cmd.kill_on_drop(true);

        if !*use_fast_client {
            let qjs = js_runtime::for_full_profile(http, page_url).await;
            cmd.args(js_runtime::ytdlp_args(qjs.as_deref()));
        }

        apply_cookies_arg(&mut cmd, cookies_browser);

        cmd.args([
            "-f",
            *fmt,
            "--no-playlist",
            "--no-part",
            "--concurrent-fragments",
            "8",
            "--newline",
            "--progress-template",
            "PROG:%(progress._percent_str)s|%(progress.speed)s",
            "-o",
        ])
        .arg(dest_path)
        .arg(page_url)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

        let mut child = cmd
            .spawn()
            .map_err(|e| format!("Could not start yt-dlp: {}", e))?;

        let stderr_handle = child.stderr.take().map(|err_pipe| {
            tokio::spawn(async move {
                let mut err_lines = Vec::new();
                let mut reader = BufReader::new(err_pipe).lines();
                while let Ok(Some(line)) = reader.next_line().await {
                    if line.contains("ERROR:") {
                        err_lines.push(line);
                    }
                }
                err_lines.join(" | ")
            })
        });

        let stdout = child.stdout.take();
        if let Some(out) = stdout {
            let mut reader = BufReader::new(out).lines();
            while let Ok(Some(line)) = reader.next_line().await {
                if cancel.load(Ordering::Relaxed) {
                    let _ = child.kill().await;
                    return Err("Cancelled".into());
                }
                if let Some(rest) = line.strip_prefix("PROG:") {
                    if let Some((pct_s, spd_s)) = rest.split_once('|') {
                        let pct = pct_s
                            .trim()
                            .trim_end_matches('%')
                            .parse::<f32>()
                            .unwrap_or(0.0);
                        let speed_mbps = spd_s
                            .trim()
                            .parse::<f32>()
                            .map(|bps| bps / 1_048_576.0)
                            .unwrap_or(0.0);
                        on_progress(pct.clamp(0.0, 100.0), speed_mbps.max(0.0));
                    }
                }
            }
        }

        let status = child
            .wait()
            .await
            .map_err(|e| format!("yt-dlp did not finish: {}", e))?;
        let stderr_msg = match stderr_handle {
            Some(h) => h.await.unwrap_or_default(),
            None => String::new(),
        };

        if cancel.load(Ordering::Relaxed) {
            return Err("Cancelled".into());
        }
        trace::event("ytdlp_exe", json!({
            "try": attempt_idx, "ms": trace::ms(attempt_start), "ok": status.success(), "error": stderr_msg,
        }));
        if status.success() && dest_path.exists() {
            on_progress(100.0, 0.0);
            return Ok(());
        }
        if !stderr_msg.trim().is_empty() {
            last_err = stderr_msg
                .trim()
                .strip_prefix("ERROR:")
                .unwrap_or(stderr_msg.trim())
                .trim()
                .to_string();
            let low = last_err.to_ascii_lowercase();
            if cookies_browser.is_none()
                && (low.contains("confirm your age") || low.contains("age-restricted"))
            {
                return Err(last_err);
            }
        }
    }

    Err(last_err)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_review_names_what_is_doubtful() {
        let review = |found: &str, channel: &str, sec: f64, title: &str| {
            let entry = json!({ "title": found, "uploader": channel, "duration": sec });
            review_match(&entry, "Radiohead", title, Some(200.0), 300)
        };
        assert_eq!(review("Lucky", "Radiohead - Topic", 202.0, "Lucky"), (vec![], false));
        assert_eq!(review("Radiohead - Lucky", "Some Fan", 199.0, "Lucky"), (vec![], false));
        assert_eq!(review("Lucky", "Radiohead", 218.0, "Lucky"), (vec!["+18 s".to_string()], false));
        assert_eq!(review("Lucky (Live in Prague)", "Radiohead", 170.0, "Lucky"), (vec!["live".to_string(), "−30 s".to_string()], true));
        assert_eq!(review("Lucky", "Radiohead", 200.0, "Lucky (Live in Prague)").0, ["not live"]);
        assert_eq!(review("Lucky", "Somebody Else", 200.0, "Lucky"), (vec!["other channel".to_string()], false));
        assert_eq!(review("Lucky 2", "Radiohead", 200.0, "Lucky").0, ["number 2"]);
        assert_eq!(review("Удача", "Radiohead", 200.0, "Lucky"), (vec!["other title".to_string()], false));
        assert_eq!(review("Lucky (2017 Remaster)", "Radiohead", 200.0, "Lucky"), (vec![], false));
    }

    #[test]
    fn test_same_title_by_another_artist_is_not_a_match() {
        let score = |title: &str, uploader: &str, sec: f64| {
            let entry = json!({ "title": title, "uploader": uploader, "duration": sec });
            score_yt_music_candidate(&entry, "Cheem", "Pivot", Some(172.0))
        };
        assert!(score("Pivot (feat. LiLokiFrmDa3)", "LilReeseEBK - Topic", 157.0) < 40);
        assert!(score("Pivot", "CHEEM ", 173.0) >= 200);

        let entry = json!({ "title": "Death Wasn’t Your Type", "uploader": "Lord Nano", "duration": 177.0 });
        assert!(score_yt_music_candidate(&entry, "nano, Sipper, 4evr", "Death", Some(193.0)) < 40);
    }

    #[test]
    fn test_another_song_by_the_same_artist_is_not_a_match() {
        let score = |want: &str, title: &str| {
            let entry = json!({ "title": title, "uploader": "Artist", "duration": 131.0, "is_ytm_song": true });
            score_yt_music_candidate(&entry, "Artist", want, Some(131.0))
        };
        assert!(score("wyszedłbym z klubu", "VETURILO") < 40);
        assert!(score("Группа крови", "Звезда по имени Солнце") < 40);
        assert!(score("Группа крови", "Группа крови") >= 200);
        assert!(score("Группа крови", "Gruppa krovi") >= 200);
    }

    #[test]
    fn test_other_versions_are_not_a_match() {
        // Real wrong choices from a 1153-track playlist (2026-12-28)
        let score = |artist: &str, want: &str, want_sec: f64, title: &str, uploader: &str, sec: f64| {
            let entry = json!({ "title": title, "uploader": uploader, "duration": sec, "is_ytm_song": true });
            score_yt_music_candidate(&entry, artist, want, Some(want_sec))
        };
        for (artist, want, title, uploader, off) in [
            ("Linkin Park", "Somewhere I Belong", "Linkin Park - Somewhere I Belong (Live In Texas)", "Linkin Park", 2.0),
            ("The Beaches", "Blame Brett", "The Beaches - Blame Brett (Live Performance) | Vevo", "The Beaches", 1.0),
            ("Daft Punk", "Give Life Back to Music", "Daft Punk - Give Life Back to Music (Drumless Edition) (Official Audio)", "Daft Punk", 1.0),
            ("Yes", "Roundabout - 2024 Remaster", "Roundabout (Early Rough Mix) [2024 Remaster]", "yesofficial", 0.0),
            ("Baha Men", "Who Let The Dogs Out", "Who Let The Dogs Out (Barking Mad Mix)", "Baha Men", 1.0),
            ("czubibubi", "Anime Dziefczynka", "Anime Dziefczynka 2", "czubibubi - Topic", 1.0),
            ("youth®", "MIDNIGHT", "PLAYAMANE x Nateki - MIDNIGHT", "PLAYAMANE", 4.0),
            ("Achi", "glory", "Glory Boy prod. Mulatto Beats", "LUCKI", 3.0),
        ] {
            let got = score(artist, want, 200.0, title, uploader, 200.0 + off);
            assert!(got < 160, "{title}: {got}");
        }
        for (artist, want, title, uploader) in [
            ("Linkin Park", "Somewhere I Belong", "Somewhere I Belong", "Linkin Park"),
            ("Oasis", "Live Forever - Remastered", "Live Forever (Remastered)", "Oasis - Topic"),
            ("U96", "Das Boot", "U 96 - Das Boot (Official Video)", "Some Channel"),
            ("Nirvana", "About A Girl - Live", "About A Girl (Live At MTV Unplugged)", "Nirvana"),
            ("Fisher", "Losing It - Extended Mix", "Losing It (Extended Mix)", "FISHER"),
            ("Mr. Oizo", "Flat Beat", "Flat Beat (Original Mix)", "Mr. Oizo"),
            ("Tyson Yen", "A Soul Can't Be Cut - Platinum Mix", "A Soul Can't Be Cut (Platinum Mix)", "Tyson Yen"),
        ] {
            let got = score(artist, want, 200.0, title, uploader, 200.0);
            assert!(got >= 160, "{title}: {got}");
        }
    }

    #[test]
    fn test_is_right_length() {
        let entry = json!({ "duration": 247.0 });
        assert!(!is_right_length(&entry, Some(286.0)));
        assert!(is_right_length(&entry, Some(250.0)));
        assert!(is_right_length(&entry, None));
        assert!(is_right_length(&json!({}), Some(250.0)));
    }
}
