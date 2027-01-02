use crate::models::{
    DuplicateStatus, ResolveResult, StreamCandidate, StreamCodec, StreamKind, StreamProtocol,
    TrackInfo,
};
use crate::soundcloud::api::{parse_artist_and_title, sanitize_filename};
use crate::trace;
use crate::child_job;
use crate::downloader::speed::SpeedMeter;
use crate::universal::{cancelled, output_template, web_url};
use crate::universal::catalog;
use crate::universal::checksum;
use crate::universal::daemon::WarmYtDlpDaemon;
use crate::universal::js_runtime;
use crate::universal::matches::{self, SourceMatch};
use futures_util::stream::{self, StreamExt};
use reqwest::Client;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::AtomicBool;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::io::{AsyncBufRead, AsyncBufReadExt, BufReader};
use tokio::process::{Child, Command};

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

/// A hidden yt-dlp that ends together with its task. Its output is UTF-8, whatever the code page of Windows.
fn ytdlp_command(program: &str) -> Command {
    let mut cmd = Command::new(program);
    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);
    cmd.env("PYTHONUTF8", "1").env("PYTHONIOENCODING", "utf-8").kill_on_drop(true);
    cmd
}

/// Serializes yt-dlp downloads and remembers when the last one failed.
static YTDLP_DL_LOCK: tokio::sync::Mutex<Option<Instant>> = tokio::sync::Mutex::const_new(None);
const UPDATE_COOLDOWN: Duration = Duration::from_secs(600);

/// Download yt-dlp and replace `local` only if the file matches the checksum its authors published.
async fn install_ytdlp(http: &Client, release: &str, local: &Path) -> Result<(), String> {
    let file = if cfg!(target_os = "windows") { "yt-dlp.exe" } else { "yt-dlp" };
    let bytes = checksum::download_ytdlp(http, release, file).await?;
    checksum::replace_file(local, bytes)
        .await
        .map_err(|e| format!("Failed replacing yt-dlp (close active downloads first): {}", e))
}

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

    let mut last_failure = YTDLP_DL_LOCK.lock().await;

    // Re-check after acquiring lock in case another task just downloaded it
    if is_ytdlp_fresh(&local) {
        return Ok(local.to_string_lossy().to_string());
    }

    // An old copy still works, so a failed update is not repeated for every queued track
    let recently_failed = last_failure.is_some_and(|t| t.elapsed() < UPDATE_COOLDOWN);
    if !(local.exists() && recently_failed) {
        let res = install_ytdlp(http, checksum::YTDLP_RELEASE, &local).await;
        *last_failure = res.is_err().then(Instant::now);
    }

    if local.exists() {
        return Ok(local.to_string_lossy().to_string());
    }

    // Fallback to system PATH only if offline
    if let Ok(out) = child_job::output(ytdlp_command("yt-dlp").arg("--version")).await {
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
    let out = child_job::output(ytdlp_command(&bin).arg("--version")).await.ok()?;
    if !out.status.success() {
        return None;
    }
    let ver = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if ver.is_empty() { None } else { Some(ver) }
}

pub async fn force_update_ytdlp(http: &Client) -> Result<String, String> {
    let mut last_failure = YTDLP_DL_LOCK.lock().await;
    install_ytdlp(http, checksum::YTDLP_RELEASE, &local_ytdlp_path()).await?;
    *last_failure = None;
    *extractor_errors() = ExtractorErrors::new();
    Ok(get_ytdlp_version().await.unwrap_or_else(|| "latest".into()))
}

/// In an error message when a newer yt-dlp is likely to help; the queue looks for it to offer the update.
pub const UPDATE_RECOMMENDED: &str = "yt-dlp update recommended";
/// Failures this far apart are not one series.
const SERIES_GAP: Duration = Duration::from_secs(600);

/// YouTube videos in a row that yt-dlp could not get for a reason that an outdated yt-dlp causes.
struct ExtractorErrors {
    count: u32,
    last: Option<Instant>,
}

impl ExtractorErrors {
    const fn new() -> Self {
        Self { count: 0, last: None }
    }

    /// Adds the marker to `error` when the series says so. A broken "nsig" challenge needs no series; a refusal
    /// or a missing format may be about one video or a bad moment.
    fn mark(&mut self, error: String) -> String {
        let low = error.to_ascii_lowercase();
        let is_nsig = low.contains("nsig");
        let is_extractor = is_nsig
            || ["requested format is not available", "http error 403", "403: forbidden"].iter().any(|s| low.contains(s));
        if !is_extractor {
            return error;
        }
        if self.last.is_none_or(|t| t.elapsed() > SERIES_GAP) {
            self.count = 0;
        }
        self.count += 1;
        self.last = Some(Instant::now());
        if is_nsig || self.count >= 3 {
            format!("{error} ({UPDATE_RECOMMENDED})")
        } else {
            error
        }
    }
}

static EXTRACTOR_ERRORS: std::sync::Mutex<ExtractorErrors> = std::sync::Mutex::new(ExtractorErrors::new());

fn extractor_errors() -> std::sync::MutexGuard<'static, ExtractorErrors> {
    EXTRACTOR_ERRORS.lock().unwrap_or_else(|e| e.into_inner())
}

pub fn is_soundcloud_url(raw: &str) -> bool {
    let lower = raw.trim().to_lowercase();
    lower.contains("soundcloud.com/") || lower.contains("on.soundcloud.com/") || lower.contains("snd.sc/")
}

fn unescape_html(s: &str) -> String {
    s.replace("&amp;", "&")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&#x27;", "'")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
}

pub(super) fn extract_meta_tag(html: &str, name: &str) -> Option<String> {
    /// By name; the code asks for a few fixed ones only.
    static RES: std::sync::Mutex<std::collections::BTreeMap<String, [regex::Regex; 2]>> =
        std::sync::Mutex::new(std::collections::BTreeMap::new());
    let make = || {
        let name = regex::escape(name);
        // Attributes come in both orders: property="..." content="..." AND content="..." property="..."
        [
            format!(r#"<meta[^>]+(?:property|name)="{}"[^>]+content="([^"]+)""#, name),
            format!(r#"<meta[^>]+content="([^"]+)"[^>]+(?:property|name)="{}""#, name),
        ]
        .map(|pattern| regex::Regex::new(&pattern).unwrap())
    };
    let res = RES.lock().unwrap_or_else(|e| e.into_inner()).entry(name.to_string()).or_insert_with(make).clone();
    res.iter()
        .filter_map(|re| re.captures(html)?.get(1))
        .map(|m| unescape_html(m.as_str()).trim().to_string())
        .find(|v| !v.is_empty())
}

use unicode_normalization::UnicodeNormalization;

pub(super) fn strip_diacritics_lower(s: &str) -> String {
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
pub(super) fn split_artists(artist: &str) -> Vec<String> {
    static ARTIST_SPLIT_RE: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    ARTIST_SPLIT_RE
        .get_or_init(|| regex::Regex::new(r"(?i)\s*[,&;]\s*|\s+[x×]\s+").unwrap())
        .split(artist)
        .map(strip_diacritics_lower)
        .filter(|s| s.len() >= 2)
        .collect()
}

/// Spaces do not count: "U96" is "U 96".
pub(super) fn contains_name(haystack: &str, name: &str) -> bool {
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
    // YouTube Music names everybody who plays on a song, `uploader` is only the first of them
    let artists = strip_diacritics_lower(entry["artists"].as_str().unwrap_or(""));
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
        } else if contains_name(&title, part) || contains_name(&artists, part) {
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

    // An official upload of another length is another version, so being official says nothing for it
    if off_sec.is_none_or(|off| off <= 9.0) {
        if !no_artist_channel && uploader_raw.to_lowercase().ends_with(" - topic") {
            score += 90;
        }
        if entry["is_ytm_song"].as_bool() == Some(true) {
            score += 85;
        }
        if desc.contains("provided to youtube by") || desc.contains("auto-generated by youtube") {
            score += 70;
        }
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
            } else if diff <= 20.0 {
                score -= 80;
            } else {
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

/// Tells equally good uploads of one song apart by the album they are from. Another album says nothing: the
/// same recording is also on compilations and deluxe editions.
fn album_points(entry: &Value, album: Option<&str>) -> i32 {
    let found = strip_diacritics_lower(entry["album"].as_str().unwrap_or(""));
    let wanted = strip_diacritics_lower(album.unwrap_or(""));
    if found.is_empty() || wanted.is_empty() {
        0
    } else if found == wanted {
        40
    } else if format!(" {found} ").contains(&format!(" {wanted} ")) || format!(" {wanted} ").contains(&format!(" {found} ")) {
        25
    } else {
        0
    }
}

/// One of these musicians plays on the upload.
fn has_performer(entry: &Value, performers: &[String]) -> bool {
    let named = ["title", "uploader", "channel", "artists", "description"].iter().filter_map(|k| entry[*k].as_str());
    let named = strip_diacritics_lower(&named.collect::<Vec<_>>().join(" "));
    performers.iter().any(|p| contains_name(&named, p))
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

/// Lists what is behind `target`, a link or a search. After `--` nothing counts as an option any more.
fn list_command(ytdlp: &str, target: &str) -> Command {
    let mut cmd = ytdlp_command(ytdlp);
    cmd.args(["--flat-playlist", "--dump-single-json", "--no-warnings"]).arg("--").arg(target);
    cmd
}

async fn run_ytdlp_flat_search(ytdlp: &str, query: &str) -> Option<Vec<Value>> {
    let out = child_job::output(&mut list_command(ytdlp, query)).await.ok()?;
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

                    // Names of the artists and the album are links to their pages
                    let linked = |prefix: &str| -> Vec<&str> {
                        cols.and_then(|c| c.get(1))
                            .and_then(|c| c["musicResponsiveListItemFlexColumnRenderer"]["text"]["runs"].as_array())
                            .into_iter()
                            .flatten()
                            .filter(|r| {
                                let page = r["navigationEndpoint"]["browseEndpoint"]["browseId"].as_str();
                                page.is_some_and(|id| id.starts_with(prefix))
                            })
                            .filter_map(|r| r["text"].as_str())
                            .collect()
                    };
                    let (artists, album) = (linked("UC").join(", "), linked("MPRE").first().copied());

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
                            "artists": artists,
                            "album": album,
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

/// YouTube limits searches per IP: after a quick series the requests hang and end in 403, and about a minute
/// later they work again (measured 2026-12-28).
const SEARCH_PAUSE: Duration = Duration::from_secs(60);

/// Pauses one search address after a refusal, so a big playlist does not wait for it with every track.
struct SearchGate(std::sync::Mutex<Option<Instant>>);

impl SearchGate {
    const fn new() -> Self {
        Self(std::sync::Mutex::new(None))
    }

    /// After a pause only one request tries again. The others would hang together with it (3-4 s each), so
    /// they keep using the next source until it got its answer.
    fn may_ask(&self) -> bool {
        let mut paused_until = self.0.lock().unwrap_or_else(|e| e.into_inner());
        let now = Instant::now();
        if paused_until.is_some_and(|until| now < until) {
            return false;
        }
        if paused_until.is_some() {
            *paused_until = Some(now + SEARCH_PAUSE);
        }
        true
    }

    fn answered(&self, ok: bool) {
        *self.0.lock().unwrap_or_else(|e| e.into_inner()) = (!ok).then(|| Instant::now() + SEARCH_PAUSE);
    }
}

/// YouTube's own search API (~0.4s), the one yt-dlp uses for `ytsearch`, without starting a process.
/// `None` = refused or timed out, `Some(vec![])` = nothing found.
async fn search_youtube_api(http: &Client, query: &str) -> Option<Vec<Value>> {
    static GATE: SearchGate = SearchGate::new();
    if !GATE.may_ask() {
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
            .timeout(Duration::from_secs(3)) // a refused request hangs ~6s before its 403
            .json(&body)
            .send()
            .await?
            .error_for_status()?
            .json::<Value>()
            .await
    }
    .await;
    GATE.answered(res.is_ok());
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
    if let Some(found) = search_youtube_api(http, query).await {
        return Some(found);
    }
    // The page is refused separately; then yt-dlp (~2s) is quicker than waiting ~3s for nothing
    static GATE: SearchGate = SearchGate::new();
    if !GATE.may_ask() {
        return None;
    }
    let sent = Instant::now();
    let found = search_youtube_html(http, query).await;
    GATE.answered(!found.is_empty());
    trace::event("search_page", json!({ "ms": trace::ms(sent), "found": found.len() }));
    (!found.is_empty()).then_some(found)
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
        .timeout(Duration::from_secs(7))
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
    /// Official song of YouTube Music, not a video.
    pub is_ytm: bool,
}

const MAX_CANDIDATES: usize = 10;
/// More songs than this are only listed when YouTube has too few videos to fill the list.
const MAX_SONGS_FIRST: usize = 6;

/// One list for the picker: songs of YouTube Music first, then videos of YouTube that are not among them.
fn merge_candidates(songs: Vec<Value>, videos: Vec<Value>) -> Vec<YtMatchCandidate> {
    let mut seen = std::collections::HashSet::new();
    let mut unique = |entries: Vec<Value>| -> Vec<YtMatchCandidate> {
        entries.iter().filter_map(match_candidate).filter(|c| seen.insert(c.id.clone())).collect()
    };
    let mut found = unique(songs);
    let videos = unique(videos);
    found.truncate(MAX_SONGS_FIRST.max(MAX_CANDIDATES.saturating_sub(videos.len())));
    found.extend(videos);
    found.truncate(MAX_CANDIDATES);
    found
}

fn match_candidate(entry: &Value) -> Option<YtMatchCandidate> {
    let id = entry["id"].as_str().map(str::trim).filter(|id| !id.is_empty())?;
    let text = |key: &str, missing: &str| {
        entry[key].as_str().map(str::trim).filter(|s| !s.is_empty()).unwrap_or(missing).to_string()
    };
    Some(YtMatchCandidate {
        id: id.to_string(),
        title: text("title", "Untitled"),
        channel: text("uploader", "YouTube"),
        duration_sec: entry["duration"].as_f64().unwrap_or(0.0).round() as u64,
        thumbnail: format!("https://i.ytimg.com/vi/{id}/mqdefault.jpg"),
        url: format!("https://www.youtube.com/watch?v={id}"),
        is_ytm: entry["is_ytm_song"].as_bool() == Some(true),
    })
}

/// Recordings for the "Switch Audio Source" window from YouTube Music and YouTube (~0.4s, pure Rust).
pub async fn search_ytmatch_candidates(http: &Client, query: &str) -> Vec<YtMatchCandidate> {
    let q = query.trim();
    if q.is_empty() {
        return vec![];
    }
    let (songs, videos) = tokio::join!(search_ytmusic_songs(http, q), search_youtube(http, q));
    merge_candidates(songs, videos.unwrap_or_default())
}

/// Fast (~0.35s) direct YouTube Music InnerTube official Songs search (no English auto-translation,
/// no yt-dlp spawn overhead, hits official Art Tracks directly!).
/// A refusal (HTTP 403/429 or a request that hangs) pauses it for `SEARCH_PAUSE`.
async fn search_ytmusic_songs(http: &Client, query: &str) -> Vec<Value> {
    static GATE: SearchGate = SearchGate::new();
    if !GATE.may_ask() {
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
        .timeout(Duration::from_secs(4))
        .json(&body)
        .send()
        .await
    {
        Ok(r) => r,
        Err(e) => {
            trace::event("ytm_breaker", json!({ "ms": trace::ms(sent), "error": e.to_string() }));
            GATE.answered(false);
            return vec![];
        }
    };
    let code = resp.status().as_u16();
    GATE.answered(code != 403 && code != 429);
    if !resp.status().is_success() {
        trace::event("ytm_http", json!({ "ms": trace::ms(sent), "http": code }));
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
    album: Option<&str>,
    exclude: &[String],
) -> Result<(Value, i32, &'static str), String> {
    let excluded = |e: &Value| {
        ["id", "webpage_url", "url"].iter().filter_map(|k| e[*k].as_str()).any(|v| exclude.iter().any(|x| x == v))
    };
    // Everybody has recorded the famous classical pieces, so there the musicians decide
    let performers = catalog::classical_performers(artist, title);
    let is_performance = |e: &Value| performers.as_ref().is_none_or(|p| has_performer(e, p));
    type Found = (Value, i32, &'static str);
    let mut best: Option<Found> = None;
    let consider = |best: &mut Option<Found>, entries: Vec<Value>, source: &'static str| {
        for entry in entries.into_iter().filter(|e| !excluded(e)) {
            let mut score = score_yt_music_candidate(&entry, artist, title, expected_dur_sec);
            // These only choose between uploads of the right piece
            if score >= 40 {
                score += album_points(&entry, album);
                score += if performers.is_some() && is_performance(&entry) { 90 } else { 0 };
            }
            if best.as_ref().is_none_or(|b| score > b.1) {
                *best = Some((entry, score, source));
            }
        }
    };
    let is_sure = |(entry, score, _): &Found, needed: i32| {
        *score >= needed && is_right_length(entry, expected_dur_sec) && is_performance(entry)
    };

    let primary = extract_primary_artist(artist);
    let all_artists = artist.replace(',', " ").split_whitespace().collect::<Vec<_>>().join(" ");
    let is_artist_known = !primary.is_empty() && primary.to_lowercase() != "unknown artist";
    let main_query = if is_artist_known { format!("{} {}", primary, title) } else { title.to_string() };

    let full_query = performers.as_ref().map(|performers| {
        let first = strip_diacritics_lower(&primary);
        let others: Vec<&str> = performers.iter().filter(|p| **p != first).take(2).map(String::as_str).collect();
        format!("{main_query} {}", others.join(" "))
    });

    // Tier 0: Direct YouTube Music official Songs search (~0.35s, zero yt-dlp startup!)
    let songs = search_ytmusic_songs(http, full_query.as_ref().unwrap_or(&main_query)).await;
    consider(&mut best, songs, "YouTube");
    if let Some(found) = best.take_if(|b| is_sure(b, 200)) {
        return Ok(found);
    }

    trace::event("search_html", json!({ "best_so_far": best.as_ref().map(|b| b.1) }));
    // Tier 0.5: YouTube search without yt-dlp. "topic" favours the official art tracks but can hide small artists.
    for query in [full_query.unwrap_or_else(|| format!("{} topic", main_query)), main_query.clone()] {
        let Some(entries) = search_youtube(http, &query).await else { break };
        consider(&mut best, entries, "YouTube");
        // A copy on a stranger's channel only wins when the second query finds no official upload
        if let Some(found) = best.take_if(|b| is_sure(b, 160) && is_artist_channel(&b.0, artist)) {
            return Ok(found);
        }
    }
    if let Some(found) = best.take_if(|b| is_sure(b, 160)) {
        return Ok(found);
    }

    let mut tiers = vec![(format!("ytsearch8:{}", main_query), "YouTube")];
    if is_artist_known {
        if all_artists.to_lowercase() != primary.to_lowercase() {
            tiers.push((format!("ytsearch8:{} {}", all_artists, title), "YouTube"));
        }
        tiers.push((format!("ytsearch8:{}", title), "YouTube"));
        tiers.push((format!("scsearch8:{}", main_query), "SoundCloud"));
    }
    tiers.push((format!("scsearch8:{}", title), "SoundCloud"));

    let mut unanswered = false;
    for (query, source) in tiers {
        let entries = search_with_ytdlp(http, daemon, &query).await;
        unanswered |= entries.is_none() && source == "YouTube";
        consider(&mut best, entries.unwrap_or_default(), source);
        // Early exit on a high-confidence match (exact title + artist + duration)
        if best.as_ref().is_some_and(|b| b.1 >= 160) {
            break;
        }
    }

    match best {
        Some(found) if found.1 >= 40 => Ok(found),
        _ if unanswered => Err("YouTube search did not answer.".into()),
        _ => Err(format!(
            "No match for \"{} — {}\" on YouTube Music or SoundCloud.",
            artist, title
        )),
    }
}

/// Second way for a Spotify track link, when its embed page fails: reading its public oEmbed &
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
    let html = http.get(clean_url).header("User-Agent", "curl/8.0").send().await.ok().filter(|r| r.status().is_success());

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
    let known_album = album.as_deref().filter(|a| *a != og_title);
    let (best_entry, _best_score, source_name) =
        find_best_audio_source(http, None, &artist, &og_title, expected_dur_sec, known_album, &[]).await?;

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

/// Label of a classical piece played by somebody else.
pub(super) const OTHER_PERFORMER: &str = "other performer";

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
    // The composer's name fits every recording of a classical piece
    if catalog::classical_performers(artist, title).is_some_and(|performers| !has_performer(entry, &performers)) {
        reasons.push(OTHER_PERFORMER.into());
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
    resolve_ytmatch_on_album(http, daemon, spec, None, dead).await
}

/// The same with the album of the song, which is not part of `spec`: remembered matches are kept by `spec`.
pub async fn resolve_ytmatch_on_album(
    http: &Client,
    daemon: Option<&WarmYtDlpDaemon>,
    spec: &str,
    album: Option<&str>,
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
        find_best_audio_source(http, daemon, artist, title, expected_dur_sec, album, &exclude).await?;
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
    static LINK_RE: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
        regex::Regex::new(r"open\.spotify\.com/(?:intl-[a-z]{2}/)?(track|album|playlist)/([a-zA-Z0-9]+)").unwrap()
    });
    let caps = LINK_RE.captures(raw_url)?;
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

pub(crate) fn extract_spotify_track_id(uri_or_url: &str) -> Option<String> {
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
    // Spotify gives 300x300 (ab67616d00001e02); swap prefix to 640x640 HD (ab67616d0000b273).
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
        .timeout(Duration::from_secs(12))
        .send()
        .await
        .map_err(|e| format!("Pathfinder HTTP error: {}", e))?;

    if !resp.status().is_success() {
        return Err(format!("Pathfinder HTTP {}", resp.status().as_u16()));
    }

    let mut j: Value = resp
        .json()
        .await
        .map_err(|e| format!("Pathfinder JSON error: {}", e))?;

    if j.get("errors").is_some() {
        return Err("Pathfinder GraphQL returned errors".into());
    }

    let content = &mut j["data"]["playlistV2"]["content"];
    let total = content["totalCount"].as_u64().unwrap_or(0) as usize;
    let items = content["items"].as_array_mut().map(std::mem::take).unwrap_or_default();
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
        let mut fetches = stream::iter(offsets)
            .map(|off| async move {
                let mut res = Err(String::new());
                for delay_ms in [0, 700, 2000] {
                    tokio::time::sleep(Duration::from_millis(delay_ms)).await;
                    res = fetch_spotify_pathfinder_page(http, token, playlist_id, off, PAGE_SIZE).await;
                    if res.is_ok() {
                        break;
                    }
                }
                (off, res)
            })
            .buffer_unordered(4)
            .boxed();

        while let Some((off, res)) = fetches.next().await {
            match res {
                Ok((_t, items)) => pages.push((off, items)),
                Err(_) => missing += PAGE_SIZE.min(total - off),
            }
        }
        pages.sort_by_key(|(off, _)| *off);
    }

    let mut tracks = Vec::with_capacity(total);
    for (idx, item) in pages.iter().flat_map(|(_, items)| items).enumerate() {
        let td = &item["itemV2"]["data"];
        let Some(title) = td["name"].as_str().map(str::trim).filter(|s| !s.is_empty()) else {
            continue;
        };
        let artist = td["artists"]["items"]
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
        let album = td["albumOfTrack"]["name"].as_str().map(str::trim).filter(|s| !s.is_empty());

        // Largest cover art (640x640) and medium (300x300) directly from albumOfTrack.coverArt.sources
        let covers = || {
            let sources = td["albumOfTrack"]["coverArt"]["sources"].as_array().into_iter().flatten();
            sources.filter_map(|s| Some((s["width"].as_u64().unwrap_or(0), s["url"].as_str()?)))
        };
        let largest = covers().rev().max_by_key(|(width, _)| *width).map(|(_, url)| url.to_string());
        let medium = covers().rfind(|(width, _)| (250..=400).contains(width)).map(|(_, url)| url.to_string());

        let uri = td["uri"].as_str().unwrap_or("");
        let duration_ms = td["trackDuration"]["totalMilliseconds"].as_u64().unwrap_or(0);
        tracks.push(TrackInfo {
            album: Some(album.unwrap_or(title).to_string()),
            year: fallback_year,
            permalink_url: spotify_track_page(uri).unwrap_or_else(|| format!("https://open.spotify.com/playlist/{}", playlist_id)),
            artwork_url: medium.or_else(|| largest.clone()),
            artwork_url_hi_res: largest,
            // The place on the album, never on the playlist
            track_number: td["trackNumber"].as_u64().map(|n| n as u32).filter(|n| *n > 0),
            ..catalog_track(&format!("spotify:playlist:{}:{}", uri, idx), title, &artist, duration_ms)
        });
    }

    Ok((tracks, missing))
}

/// A song of a catalog whose recording is looked up on YouTube Music when it is played or downloaded.
pub(super) fn catalog_track(id: &str, title: &str, artist: &str, duration_ms: u64) -> TrackInfo {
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
    TrackInfo {
        id: hash_str_to_u64(id),
        title: title.into(),
        raw_title: title.into(),
        artist: artist.into(),
        uploader: artist.into(),
        album: Some(title.into()),
        genre: None,
        year: None,
        duration_ms,
        playback_count: None,
        permalink_url: String::new(),
        artwork_url: None,
        artwork_url_hi_res: None,
        waveform_url: None,
        track_number: None,
        track_total: None,
        best_stream: Some(stream.clone()),
        streams: vec![stream],
        duplicate_status: DuplicateStatus::None,
        suggested_filename: sanitize_filename(title),
        bpm: None,
        initial_key: None,
        source_url: None,
    }
}

fn spotify_track_page(uri: &str) -> Option<String> {
    extract_spotify_track_id(uri).map(|id| format!("https://open.spotify.com/track/{}", id))
}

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

/// Lightning-fast (~0.3s) Spotify Track, Album, and Playlist resolver using Spotify's public
/// embed `__NEXT_DATA__` JSON + paginated Pathfinder GraphQL for full playlists (>100 tracks).
/// Matches audio lazily via strict YT Music verification on Play/Download.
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
            .timeout(Duration::from_secs(4))
            .send()
            .await
            .ok()?;
        let page_html = resp.text().await.ok()?;
        extract_spotify_og_album(&page_html)
    };
    let (html_res, page_album) = tokio::join!(embed_fut, track_album_fut);
    let html = html_res?;

    static NEXT_DATA_RE: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
        regex::Regex::new(r#"<script id="__NEXT_DATA__" type="application/json">(.+?)</script>"#).unwrap()
    });
    let json_str = NEXT_DATA_RE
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
    let cover_hd = cover.as_deref().map(upgrade_spotify_cover_hd);
    let year = ent["releaseDate"]["isoString"]
        .as_str()
        .and_then(|s| s.get(0..4))
        .and_then(|y| y.parse::<u32>().ok());

    if kind == "track" {
        let title = ent["name"].as_str().or_else(|| ent["title"].as_str()).unwrap_or("Untitled").trim();
        let artist = ent["artists"]
            .as_array()
            .map(|arr| arr.iter().filter_map(|a| a["name"].as_str()).collect::<Vec<_>>().join(", "))
            .filter(|s| !s.is_empty())
            .or_else(|| ent["subtitle"].as_str().map(|s| s.to_string()))
            .unwrap_or_else(|| "Unknown Artist".into());
        let permalink_url = format!("https://open.spotify.com/track/{}", id);
        let track = TrackInfo {
            album: page_album.or_else(|| Some(title.to_string())),
            year,
            permalink_url: permalink_url.clone(),
            artwork_url: cover.clone(),
            artwork_url_hi_res: cover_hd,
            ..catalog_track(&format!("spotify:track:{}", id), title, &artist, ent["duration"].as_u64().unwrap_or(0))
        };
        return Ok(ResolveResult {
            kind: "track".into(),
            title: title.to_string(),
            artist,
            artwork_url: cover,
            permalink_url,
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

    let list = |tracks: Vec<TrackInfo>, missing_count: usize| ResolveResult {
        kind: "playlist".into(),
        title: coll_title.clone(),
        artist: coll_artist.clone(),
        artwork_url: cover.clone(),
        permalink_url: format!("https://open.spotify.com/{}/{}", kind, id),
        tracks,
        duplicate_count: 0,
        missing_count,
    };

    // Spotify's /embed/playlist/ HTML caps `trackList` at 100 tracks. Use the anonymous session
    // `accessToken` already present in `__NEXT_DATA__` to paginate ALL tracks (100, 255, 1000+!)
    // via Spotify's Pathfinder GraphQL endpoint, including each track's real album & 640px cover!
    let is_playlist = kind == "playlist";
    let token = root["props"]["pageProps"]["state"]["settings"]["session"]["accessToken"].as_str().unwrap_or("");
    if is_playlist && !token.is_empty() {
        match fetch_all_spotify_playlist_tracks_pathfinder(http, token, id, &coll_artist, year).await {
            Ok((tracks, missing_count)) if !tracks.is_empty() => return Ok(list(tracks, missing_count)),
            _ => {}
        }
    }

    // Fallback (or Album): use the embed trackList + per-track oEmbed covers for playlists
    let items = ent["trackList"].as_array().map(Vec::as_slice).unwrap_or_default();
    let uri = |item: &Value| item["uri"].as_str().unwrap_or("").to_string();
    let covers: Vec<Option<String>> = if is_playlist {
        let ids: Vec<Option<String>> = items.iter().map(|item| extract_spotify_track_id(&uri(item))).collect();
        stream::iter(ids)
            .map(|id| async move { fetch_spotify_track_oembed_cover(http, &id?).await })
            .buffered(12)
            .collect()
            .await
    } else {
        // For albums, the album cover IS the cover for every track on the album.
        vec![cover.clone(); items.len()]
    };

    let tracks = items
        .iter()
        .zip(covers)
        .enumerate()
        .map(|(idx, (item, cover))| {
            let title = item["title"].as_str().unwrap_or("Untitled").trim();
            let artist = item["subtitle"].as_str().unwrap_or(&coll_artist).replace('\u{a0}', " ");
            let uri = uri(item);
            TrackInfo {
                album: Some(if is_playlist { title } else { &coll_title }.to_string()),
                year,
                permalink_url: spotify_track_page(&uri).unwrap_or_else(|| format!("https://open.spotify.com/{}/{}", kind, id)),
                artwork_url_hi_res: cover.as_deref().map(upgrade_spotify_cover_hd),
                artwork_url: cover,
                track_number: (!is_playlist).then_some((idx + 1) as u32),
                track_total: (!is_playlist).then_some(items.len() as u32),
                ..catalog_track(
                    &format!("spotify:{}:{}:{}", kind, uri, idx),
                    title,
                    artist.trim(),
                    item["duration"].as_u64().unwrap_or(0),
                )
            }
        })
        .collect();
    Ok(list(tracks, 0))
}

/// Resolve any non-SoundCloud URL (Spotify tracks/albums/playlists, YouTube, YT Music, Bandcamp, TikTok, 1000+ sites).
pub async fn resolve_universal(
    http: &Client,
    daemon: Option<&WarmYtDlpDaemon>,
    raw_url: &str,
    smart_artist_split: bool,
) -> Result<ResolveResult, String> {
    let url = raw_url.trim();
    if url.is_empty() {
        return Err("The link is empty".into());
    }
    let url = web_url(url)?;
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
    if catalog::is_link(url) {
        return catalog::resolve(http, url).await;
    }
    if url.to_lowercase().contains("open.spotify.com/") {
        return resolve_catalog_via_youtube(http, url, smart_artist_split).await;
    }
    if let Some(daemon) = daemon {
        // Playlists, age limits, private videos and whatever else is not plain go on to yt-dlp
        if let Ok(video) = daemon.arch6.describe_video(http, url).await {
            return Ok(single_track(&video, "Youtube", smart_artist_split));
        }
    }
    resolve_universal_direct(http, url, smart_artist_split).await
}

fn single_track(json: &Value, extractor: &str, smart_artist_split: bool) -> ResolveResult {
    let track = parse_ytdlp_track(json, extractor, None, None, None, smart_artist_split);
    ResolveResult {
        kind: "track".into(),
        title: track.title.clone(),
        artist: track.artist.clone(),
        artwork_url: track.artwork_url_hi_res.clone().or(track.artwork_url.clone()),
        permalink_url: track.permalink_url.clone(),
        tracks: vec![track],
        duplicate_count: 0,
        missing_count: 0,
    }
}

async fn resolve_universal_direct(
    http: &Client,
    url: &str,
    smart_artist_split: bool,
) -> Result<ResolveResult, String> {
    let ytdlp = ensure_ytdlp(http).await?;

    let out = child_job::output(&mut list_command(&ytdlp, url))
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

    let mut json: Value = serde_json::from_slice(&out.stdout)
        .map_err(|e| format!("Could not parse yt-dlp metadata: {}", e))?;

    let extractor = json["extractor_key"]
        .as_str()
        .or_else(|| json["extractor"].as_str())
        .unwrap_or("Web")
        .to_string();

    if json["_type"].as_str() == Some("playlist") || json["entries"].is_array() {
        if extractor == "BandcampAlbum" {
            let link = json["webpage_url"].as_str().unwrap_or(url).to_string();
            catalog::complete_bandcamp_album(http, &link, &mut json).await;
        }
        let pl_title = json["title"]
            .as_str()
            .unwrap_or("Playlist")
            .to_string();
        let pl_artist = json["uploader"]
            .as_str()
            .or_else(|| json["channel"].as_str())
            .unwrap_or(&extractor)
            .to_string();
        let entries = json["entries"].as_array().map(Vec::as_slice).unwrap_or_default();
        let total = entries.len() as u32;
        // Only an album gives its tracks numbers
        let is_album = extractor == "BandcampAlbum" || json["id"].as_str().is_some_and(|id| id.starts_with("OLAK5uy_"));
        let mut tracks = Vec::with_capacity(entries.len());

        for (idx, entry) in entries.iter().enumerate() {
            if entry.is_null() {
                continue;
            }
            let t = parse_ytdlp_track(
                entry,
                &extractor,
                Some(&pl_title),
                is_album.then_some((idx + 1) as u32),
                is_album.then_some(total),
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
        Ok(single_track(&json, &extractor, smart_artist_split))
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

/// Must come last: after `--` nothing counts as an option any more.
fn add_download_args(cmd: &mut Command, format: &str, dest_path: &Path, page_url: &str) {
    cmd.args([
        "-f",
        format,
        "--no-playlist",
        "--no-part",
        "--concurrent-fragments",
        "8",
        "--newline",
        "--progress-template",
        "PROG:%(progress._percent_str)s|%(progress.downloaded_bytes)s",
        "-o",
    ])
    .arg(output_template(dest_path))
    .arg("--")
    .arg(page_url);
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
    const BEST_AUDIO: &str =
        "bestaudio[abr>=220]/bestaudio[acodec=opus]/bestaudio[ext=webm]/bestaudio[ext=m4a]/bestaudio/best";
    // (format, with the fast client that needs no JS challenge)
    let attempts = [(BEST_AUDIO, true), (BEST_AUDIO, false), ("bestaudio[ext=m4a]/bestaudio/best", false)];

    let page_url = web_url(page_url)?;
    let ytdlp = ensure_ytdlp(http).await?;
    let mut last_err = String::from("yt-dlp failed while downloading audio");

    for (attempt_idx, (format, use_fast_client)) in attempts.into_iter().skip(usize::from(!fast_mode)).enumerate() {
        let attempt_start = Instant::now();
        if attempt_idx > 0 {
            let _ = tokio::fs::remove_file(dest_path).await;
        }
        let mut cmd = ytdlp_command(&ytdlp);

        if !use_fast_client {
            let qjs = js_runtime::for_full_profile(http, page_url).await;
            cmd.args(js_runtime::ytdlp_args(qjs.as_deref()));
        }

        apply_cookies_arg(&mut cmd, cookies_browser);

        add_download_args(&mut cmd, format, dest_path, page_url);

        let (ok, errors) = run_with_progress(cmd, &cancel, &mut on_progress).await?;
        trace::event("ytdlp_exe", json!({
            "try": attempt_idx, "ms": trace::ms(attempt_start), "ok": ok, "error": errors,
        }));
        if ok && dest_path.exists() {
            *extractor_errors() = ExtractorErrors::new();
            on_progress(100.0, 0.0);
            return Ok(());
        }
        let err = errors.trim();
        if !err.is_empty() {
            last_err = err.strip_prefix("ERROR:").unwrap_or(err).trim().to_string();
            let low = last_err.to_ascii_lowercase();
            if cookies_browser.is_none()
                && (low.contains("confirm your age") || low.contains("age-restricted"))
            {
                return Err(last_err);
            }
        }
    }

    let is_youtube = crate::universal::arch6::extract_youtube_video_id(page_url).is_some();
    Err(if is_youtube { extractor_errors().mark(last_err) } else { last_err })
}

/// yt-dlp reports every step and gives up on a dead connection after 20 s, so this long without a line means it hangs.
const MAX_SILENCE: Duration = Duration::from_secs(120);

/// Runs yt-dlp to its end: whether it succeeded, and its "ERROR:" lines. `Err` = not started or cancelled.
async fn run_with_progress(
    mut cmd: Command,
    cancel: &AtomicBool,
    on_progress: &mut impl FnMut(f32, f32),
) -> Result<(bool, String), String> {
    let mut child = child_job::spawn(cmd.stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true))
        .map_err(|e| format!("Could not start yt-dlp: {}", e))?;
    let mut stdout = BufReader::new(child.stdout.take().expect("piped"));
    let mut stderr = BufReader::new(child.stderr.take().expect("piped"));

    let progress = async {
        let mut meter = SpeedMeter::default();
        while let Some(line) = tokio::time::timeout(MAX_SILENCE, next_line(&mut stdout)).await.map_err(|_| ())? {
            let Some((percent, downloaded)) = progress_of(&line) else { continue };
            on_progress(percent, downloaded.map_or(0.0, |bytes| meter.update(Instant::now(), bytes)));
        }
        Ok::<(), ()>(())
    };
    let errors = async {
        let mut errors = Vec::new();
        while let Some(line) = next_line(&mut stderr).await {
            if line.contains("ERROR:") {
                errors.push(line);
            }
        }
        Ok(errors.join(" | "))
    };

    let output = tokio::select! {
        output = async { tokio::try_join!(progress, errors) } => Some(output),
        _ = cancelled(cancel) => None,
    };
    let Some(Ok((_, errors))) = output else {
        kill_tree(&mut child).await;
        // The pipe closes when the last of its processes is gone, and with it the unfinished file
        let _ = tokio::time::timeout(Duration::from_secs(2), async { while next_line(&mut stderr).await.is_some() {} }).await;
        return if output.is_none() { Err("Cancelled".into()) } else { Ok((false, "yt-dlp timed out".into())) };
    };
    let status = child.wait().await.map_err(|e| format!("yt-dlp did not finish: {}", e))?;
    Ok((status.success(), errors))
}

/// Percent and bytes so far, when they are known, from a line made by `add_download_args`.
fn progress_of(line: &str) -> Option<(f32, Option<u64>)> {
    let (percent, bytes) = line.strip_prefix("PROG:")?.split_once('|')?;
    let percent = percent.trim().trim_end_matches('%').parse::<f32>().unwrap_or(0.0);
    Some((percent.clamp(0.0, 100.0), bytes.trim().parse().ok()))
}

/// An older yt-dlp from the PATH may print file paths in the Windows code page, so a line does not have to be valid UTF-8.
async fn next_line(reader: &mut (impl AsyncBufRead + Unpin)) -> Option<String> {
    let mut line = Vec::new();
    let read = reader.read_until(b'\n', &mut line).await.ok()?;
    (read > 0).then(|| String::from_utf8_lossy(&line).trim_end().to_string())
}

/// yt-dlp.exe starts itself a second time. That copy does the work and survives, with the file still open,
/// when only the first one is killed.
async fn kill_tree(child: &mut Child) {
    #[cfg(target_os = "windows")]
    if let Some(pid) = child.id() {
        let mut cmd = Command::new("taskkill");
        cmd.creation_flags(CREATE_NO_WINDOW).args(["/T", "/F", "/PID", &pid.to_string()]);
        let _ = cmd.output().await;
    }
    let _ = child.kill().await;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn test_ytdlp_with_wrong_checksum_keeps_the_old_version() {
        let dir = tempfile::tempdir().unwrap();
        let local = dir.path().join("yt-dlp.exe");
        std::fs::write(&local, b"old").unwrap();
        let sum = checksum::sha256_hex(b"new");
        let list = format!("{sum}  yt-dlp.exe\n{sum}  yt-dlp\n");
        let http = Client::new();

        let files = |body: &[u8]| vec![("SHA2-256SUMS", list.clone().into_bytes()), ("yt-dlp.exe", body.to_vec()), ("yt-dlp", body.to_vec())];
        let base = checksum::serve_for_test(files(b"tampered")).await;
        assert!(install_ytdlp(&http, &base, &local).await.is_err());
        assert_eq!(std::fs::read(&local).unwrap(), b"old");
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1);

        let base = checksum::serve_for_test(files(b"new")).await;
        install_ytdlp(&http, &base, &local).await.unwrap();
        assert_eq!(std::fs::read(&local).unwrap(), b"new");
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn test_cancel_ends_a_silent_program_and_what_it_started() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("a.raw");
        // Like yt-dlp.exe: the second process has the file open, and nothing is printed
        let mut cmd = Command::new("cmd");
        cmd.raw_arg(format!("/c ping -n 30 127.0.0.1 > \"{}\"", file.display()));
        let cancel = AtomicBool::new(false);
        let started = Instant::now();
        let mut no_progress = |_, _| {};
        let (res, _) = tokio::join!(run_with_progress(cmd, &cancel, &mut no_progress), async {
            tokio::time::sleep(Duration::from_millis(500)).await;
            assert!(file.exists());
            cancel.store(true, std::sync::atomic::Ordering::Relaxed);
        });
        assert_eq!(res, Err("Cancelled".into()));
        assert!(started.elapsed().as_secs() < 5, "{:?}", started.elapsed());
        std::fs::remove_file(&file).expect("the second process is gone too");
    }

    #[tokio::test]
    async fn test_a_path_in_the_windows_code_page_does_not_end_the_output() {
        let mut out: &[u8] = b"Destination: C:\\Users\\\xa3ukasz\\a.raw\r\nPROG: 50.0%|1048576\n";
        assert!(next_line(&mut out).await.unwrap().starts_with("Destination"));
        assert_eq!(next_line(&mut out).await.as_deref(), Some("PROG: 50.0%|1048576"));
        assert_eq!(next_line(&mut out).await, None);
    }

    #[test]
    fn test_progress_lines_tell_percent_and_bytes() {
        assert_eq!(progress_of("PROG: 50.0%|1048576"), Some((50.0, Some(1_048_576))));
        assert_eq!(progress_of("PROG:Unknown %|NA"), Some((0.0, None)));
        assert_eq!(progress_of("[download] 12.0MiB at 600.42MiB/s"), None);
    }

    #[test]
    fn test_a_series_of_extractor_errors_recommends_an_update() {
        let is_marked = |errors: &mut ExtractorErrors, text: &str| errors.mark(text.into()).contains(UPDATE_RECOMMENDED);
        let mut errors = ExtractorErrors::new();
        assert!(!is_marked(&mut errors, "unable to download video data: HTTP Error 403: Forbidden"));
        assert!(!is_marked(&mut errors, "Video unavailable"), "not about yt-dlp");
        assert!(!is_marked(&mut errors, "[youtube] x: Requested format is not available"));
        assert_eq!(
            errors.mark("HTTP Error 403: Forbidden".into()),
            "HTTP Error 403: Forbidden (yt-dlp update recommended)",
            "the third in a row"
        );
        // Old failures do not add up with new ones
        errors.last = Instant::now().checked_sub(SERIES_GAP + Duration::from_secs(1));
        assert!(!is_marked(&mut errors, "HTTP Error 403: Forbidden"));
        assert!(is_marked(&mut ExtractorErrors::new(), "nsig extraction failed"), "needs no series");
    }

    #[test]
    fn test_only_one_search_tries_again_after_a_pause() {
        let gate = SearchGate::new();
        assert!(gate.may_ask() && gate.may_ask(), "open until the first refusal");
        gate.answered(false);
        assert!(!gate.may_ask());

        let pause_is_over = || *gate.0.lock().unwrap() = Some(Instant::now());
        pause_is_over();
        assert!(gate.may_ask());
        assert!(!gate.may_ask(), "the others must not wait for a refused address too");
        gate.answered(false);
        assert!(!gate.may_ask());

        pause_is_over();
        assert!(gate.may_ask());
        gate.answered(true);
        assert!(gate.may_ask() && gate.may_ask());
    }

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

    fn args_of(cmd: &Command) -> Vec<String> {
        cmd.as_std().get_args().map(|a| a.to_string_lossy().into_owned()).collect()
    }

    #[test]
    fn test_ytdlp_never_reads_a_link_as_an_option() {
        for target in ["ytsearch8:abc", "--exec=calc"] {
            let args = args_of(&list_command("yt-dlp", target));
            assert_eq!(args[args.len() - 2..], ["--", target]);
        }
        let mut cmd = ytdlp_command("yt-dlp");
        add_download_args(&mut cmd, "best", Path::new("C:/100% me/a.raw"), "https://a.example/");
        let args = args_of(&cmd);
        assert_eq!(args[args.len() - 4..], ["-o", "C:/100%% me/a.raw", "--", "https://a.example/"]);
    }

    #[tokio::test]
    async fn test_options_and_other_schemes_are_refused_before_anything_starts() {
        let http = Client::new();
        for bad in ["--config-locations=C:/x", "file:///C:/a.mp3", "-U"] {
            let err = resolve_universal(&http, None, bad, true).await.unwrap_err();
            assert!(err.contains("http://"), "{err}");
            let dest = Path::new("never-made.raw");
            let res = download_with_ytdlp(&http, bad, dest, true, None, Default::default(), |_, _| {}).await;
            assert!(res.unwrap_err().contains("http://"));
        }
    }

    #[test]
    fn test_ytdlp_answers_in_utf8() {
        let cmd = ytdlp_command("yt-dlp");
        let env: Vec<_> = cmd.as_std().get_envs().map(|(k, v)| (k.to_str().unwrap(), v.unwrap().to_str().unwrap())).collect();
        assert_eq!(env, [("PYTHONIOENCODING", "utf-8"), ("PYTHONUTF8", "1")]);
    }

    #[test]
    fn test_album_and_all_artists_of_a_music_search() {
        let run = |text: &str, page: &str| json!({ "text": text, "navigationEndpoint": { "browseEndpoint": { "browseId": page } } });
        let answer = json!([{ "musicResponsiveListItemRenderer": {
            "playlistItemData": { "videoId": "aaaaaaaaaaa" },
            "flexColumns": [
                { "musicResponsiveListItemFlexColumnRenderer": { "text": { "runs": [{ "text": "Get Lucky" }] } } },
                { "musicResponsiveListItemFlexColumnRenderer": { "text": { "runs": [
                    run("Daft Punk", "UC1"), { "text": " oraz " }, run("Nile Rodgers", "UC2"), { "text": " • " },
                    run("Random Access Memories", "MPREb_1"), { "text": " • " }, { "text": "6:10" }] } } },
            ] } }]);
        let mut songs = Vec::new();
        collect_ytm_songs(&answer, &mut songs);
        let song = &songs[0];
        assert_eq!((&song["uploader"], &song["duration"]), (&json!("Daft Punk"), &json!(370.0)));
        assert_eq!((&song["artists"], &song["album"]), (&json!("Daft Punk, Nile Rodgers"), &json!("Random Access Memories")));

        let points = |album: Option<&str>| album_points(song, album);
        assert_eq!([points(None), points(Some("random access memories")), points(Some("Discovery"))], [0, 40, 0]);
        assert_eq!(points(Some("Random Access Memories (10th Anniversary Edition)")), 25);
        // A partner counts although the channel belongs to the first artist
        let score = |song: &Value| score_yt_music_candidate(song, "Daft Punk, Nile Rodgers", "Get Lucky", Some(370.0));
        let mut alone = song.clone();
        alone["artists"] = json!("Daft Punk");
        assert_eq!(score(song) - score(&alone), 45);
    }

    #[tokio::test]
    #[ignore]
    async fn test_live_classical_and_album_matches() {
        let http = Client::new();
        let songs = search_ytmusic_songs(&http, "Daft Punk Aerodynamic").await;
        println!("{:?}", songs.iter().map(|s| format!("{} | {} | {}", s["title"], s["artists"], s["album"])).collect::<Vec<_>>());
        assert!(songs.iter().any(|s| s["album"] == "Discovery" && s["artists"] == "Daft Punk"));
        for (spec, player) in [
            ("Johann Sebastian Bach, Glenn Gould|||Goldberg Variations, BWV 988 (1981 Recording): Aria|||185", "gould"),
            ("Ludwig van Beethoven, Berliner Philharmoniker, Herbert von Karajan|||Symphony No. 5 in C Minor, Op. 67: I. Allegro con brio|||440", "karajan"),
        ] {
            let found = resolve_ytmatch_url(&http, None, spec, &[]).await.unwrap();
            println!("{player}: {found:?}");
            assert!(!found.url.is_empty());
        }
    }

    #[tokio::test]
    #[ignore]
    async fn test_live_candidates_come_from_both_searches() {
        let http = Client::new();
        for query in ["Mezo Tabb Kasia Wilk Ważne", "Lombard Przeżyj to sam"] {
            let found = search_ytmatch_candidates(&http, query).await;
            for c in &found {
                println!("{query}: {} | {} | {} s | {}", c.title, c.channel, c.duration_sec, c.is_ytm);
            }
            assert!(found.len() > 6 && found.iter().any(|c| c.is_ytm) && found.iter().any(|c| !c.is_ytm));
        }
    }

    #[test]
    fn test_classical_piece_by_other_musicians_is_doubtful() {
        let review = |uploader: &str, artists: &str| {
            let entry = json!({ "title": "Piano Concerto No. 21, K. 467: II. Andante", "uploader": uploader, "artists": artists, "duration": 400.0 });
            review_match(&entry, "Wolfgang Amadeus Mozart, Maurizio Pollini, Wiener Philharmoniker", "Piano Concerto No. 21, K. 467: II. Andante", Some(400.0), 300).0
        };
        assert_eq!(review("Wolfgang Amadeus Mozart", "Wolfgang Amadeus Mozart, Géza Anda"), [OTHER_PERFORMER]);
        assert!(review("Wolfgang Amadeus Mozart", "Wolfgang Amadeus Mozart, Maurizio Pollini").is_empty());
        assert!(review("Wiener Philharmoniker - Topic", "").is_empty());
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
    fn test_fitting_length_beats_an_official_upload_of_another_version() {
        let score = |title: &str, uploader: &str, sec: f64, official: bool| {
            let desc = if official { "Provided to YouTube by Universal Music" } else { "" };
            let entry = json!({ "title": title, "uploader": uploader, "duration": sec, "is_ytm_song": official, "description": desc });
            score_yt_music_candidate(&entry, "Mezo, Tabb, Kasia Wilk", "Ważne", Some(212.0))
        };
        let longer = score("Ważne", "Tabb - Topic", 224.0, true);
        assert!(longer >= 40, "still good enough when there is nothing else: {longer}");
        for (title, uploader) in [
            ("Ważne", "Mezo"),
            ("Mezo & Tabb feat. Kasia Wilk - Ważne", "Some Fan"),
            ("Mezo - Ważne", "Some Fan"),
        ] {
            let fitting = score(title, uploader, 214.0, false);
            assert!(fitting > longer, "{title} by {uploader}: {fitting} vs {longer}");
        }
        assert!(score("Ważne", "Tabb - Topic", 214.0, true) > score("Ważne", "Mezo", 214.0, false), "official wins at the same length");
    }

    #[test]
    fn test_candidates_are_songs_first_without_repeats() {
        let entries = |prefix: &str, count: usize, is_song: bool| -> Vec<Value> {
            (0..count).map(|i| json!({ "id": format!("{prefix}{i}"), "title": "T", "uploader": "U", "duration": 211.6, "is_ytm_song": is_song })).collect()
        };
        let ids = |found: &[YtMatchCandidate]| found.iter().map(|c| c.id.clone()).collect::<Vec<_>>();

        let mut videos = vec![json!({ "id": "s1", "title": "The same" }), json!({ "id": "" })];
        videos.extend(entries("v", 2, false));
        let found = merge_candidates(entries("s", 2, true), videos);
        assert_eq!(ids(&found), ["s0", "s1", "v0", "v1"]);
        assert_eq!(found.iter().map(|c| c.is_ytm).collect::<Vec<_>>(), [true, true, false, false]);
        assert_eq!((found[0].duration_sec, found[0].url.as_str()), (212, "https://www.youtube.com/watch?v=s0"));

        let both = merge_candidates(entries("s", 8, true), entries("v", 8, false));
        assert_eq!((both.len(), both.iter().filter(|c| c.is_ytm).count()), (10, 6), "videos keep their place");
        assert_eq!(merge_candidates(entries("s", 8, true), vec![]).len(), 8);
        assert_eq!(merge_candidates(vec![], entries("v", 12, false)).len(), 10);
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
