use crate::trace;
use crate::temp_files::create_scratch;
use crate::universal::cancelled;
use futures_util::stream::{self, StreamExt, TryStreamExt};
use reqwest::{Client, Response};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::OnceLock;
use std::time::{Duration, Instant};
use tokio::io::{AsyncSeekExt, AsyncWriteExt};
use tokio::sync::{Mutex, RwLock};

pub const UA_VISIONOS: &str = "Mozilla/5.0 (Macintosh; Intel Mac OS X 15_7_3) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15";

/// YouTube's wording for a video that guests cannot open; no client or new session changes that.
pub const AGE_RESTRICTED: &str = "confirm your age";
/// YouTube's answer to a connection that downloaded too much (seen after about 950 tracks). The video itself is fine.
pub const TRY_LATER: &str = "try again later";

const YOUTUBE: &str = "https://www.youtube.com";

#[derive(Debug, Clone)]
pub struct Arch6Stream {
    pub url: String,
    pub content_length: u64,
    pub itag: u64,
    pub visitor: String,
    /// The address only works for the program it was given to.
    pub user_agent: String,
}

/// How this client introduces itself to YouTube.
#[derive(Debug, Clone, PartialEq)]
struct ClientConfig {
    /// `INNERTUBE_CONTEXT.client`, without the guest session.
    client: serde_json::Map<String, Value>,
    number: u64,
}

impl Default for ClientConfig {
    fn default() -> Self {
        let client = json!({
            "clientName": "VISIONOS",
            "clientVersion": "1.02",
            "deviceMake": "Apple",
            "deviceModel": "RealityDevice17,1",
            "userAgent": UA_VISIONOS,
            "osName": "visionOS",
            "osVersion": "26.5.23O471",
            "hl": "en",
        });
        let Value::Object(client) = client else { unreachable!() };
        Self { client, number: 101 }
    }
}

impl ClientConfig {
    fn text(&self, key: &str) -> &str {
        self.client.get(key).and_then(Value::as_str).unwrap_or("")
    }

    fn version(&self) -> Vec<u64> {
        self.text("clientVersion").split('.').map(|part| part.parse().unwrap_or(0)).collect()
    }

    /// `{"client": {...}, "number": 101}` as the Python worker reads it from yt-dlp. None when it is not usable,
    /// or older than what Phazmo already has.
    fn from_ytdlp(found: &Value) -> Option<Self> {
        let config = Self { client: found["client"].as_object()?.clone(), number: found["number"].as_u64()? };
        let is_header = |key| reqwest::header::HeaderValue::from_str(config.text(key)).is_ok_and(|v| !v.is_empty());
        let is_complete = config.text("clientName") == "VISIONOS" && is_header("userAgent") && is_header("clientVersion");
        (is_complete && config.version() >= Self::default().version()).then_some(config)
    }
}

/// Zero-Python YouTube InnerTube Fast Path (Arch 6) using the JSLESS `VISIONOS` client
/// with session-cached `visitorData` and `&range=start-end` dynamic chunking.
pub struct Arch6Client {
    base_url: String,
    config: std::sync::RwLock<ClientConfig>,
    visitor_data: RwLock<Option<String>>,
    /// Held while a new session is asked for; remembers when that last failed.
    visitor_request: Mutex<Option<Instant>>,
    /// YouTube asked for a break (HTTP 429 with Retry-After).
    rest_until: std::sync::Mutex<Option<Instant>>,
}

impl Default for Arch6Client {
    fn default() -> Self {
        Self::new()
    }
}

impl Arch6Client {
    pub fn new() -> Self {
        Self::with_base_url(YOUTUBE)
    }

    /// Another server instead of YouTube, for tests.
    pub fn with_base_url(base_url: &str) -> Self {
        Self {
            base_url: base_url.trim_end_matches('/').to_string(),
            config: Default::default(),
            visitor_data: RwLock::new(None),
            visitor_request: Mutex::new(None),
            rest_until: Default::default(),
        }
    }

    fn config(&self) -> ClientConfig {
        self.config.read().unwrap_or_else(|e| e.into_inner()).clone()
    }

    /// yt-dlp is refreshed every two weeks, so its description of the client may be newer than the built-in one.
    pub fn update_config(&self, found: &Value) {
        let config = ClientConfig::from_ytdlp(found);
        trace::event("client_config", json!({ "version": config.as_ref().map(|c| c.text("clientVersion")) }));
        if let Some(config) = config {
            *self.config.write().unwrap_or_else(|e| e.into_inner()) = config;
        }
    }

    pub async fn get_or_fetch_visitor_data(&self, http: &Client) -> Option<String> {
        let cached = || async { self.visitor_data.read().await.clone().filter(|v| !v.is_empty()) };
        if let Some(visitor) = cached().await {
            return Some(visitor);
        }
        // Tracks that lost their session together wait here for one new session
        let mut failed_at = self.visitor_request.lock().await;
        if let Some(visitor) = cached().await {
            return Some(visitor);
        }
        if failed_at.is_some_and(|at| at.elapsed() < Duration::from_secs(2)) {
            return None;
        }
        let visitor = self.fetch_visitor_data(http).await;
        *failed_at = visitor.is_none().then(Instant::now);
        if visitor.is_some() {
            *self.visitor_data.write().await = visitor.clone();
        }
        visitor
    }

    async fn fetch_visitor_data(&self, http: &Client) -> Option<String> {
        static VISITOR_RE: OnceLock<regex::Regex> = OnceLock::new();
        let resp = http
            .get(format!("{}/sw.js_data", self.base_url))
            .header("User-Agent", self.config().text("userAgent"))
            .timeout(Duration::from_secs(6))
            .send()
            .await
            .ok()?;
        let body = resp.text().await.ok()?;
        let re = VISITOR_RE.get_or_init(|| regex::Regex::new(r#""(Cg[a-zA-Z0-9_%-]+)""#).unwrap());
        Some(re.captures(&body)?.get(1)?.as_str().to_string())
    }

    /// Waits for the end of a break YouTube asked for. False when that would take longer than `max`.
    async fn wait_for_rest(&self, max: Duration) -> bool {
        let until = *self.rest_until.lock().unwrap_or_else(|e| e.into_inner());
        let left = until.map_or(Duration::ZERO, |until| until.saturating_duration_since(Instant::now()));
        if left > max {
            return false;
        }
        tokio::time::sleep(left).await;
        true
    }

    /// Drop a guest session that YouTube refuses. Only if it is still the current one, so parallel
    /// tracks that failed together share one new session instead of asking for several.
    pub async fn discard_visitor_data(&self, refused: &str) {
        let mut current = self.visitor_data.write().await;
        if current.as_deref() == Some(refused) {
            *current = None;
        }
    }

    /// Pre-warm TLS/HTTP2 + `visitorData` silently on app startup (~115 ms).
    pub async fn prewarm(&self, http: &Client) {
        let _ = self.get_or_fetch_visitor_data(http).await;
    }

    /// Extract highest-quality direct audio stream (itag 251 WebM/Opus, or itag 140 M4A/AAC first with
    /// `prefer_aac`, so an M4A can be made from it without encoding again) directly via YouTube's InnerTube `VISIONOS` client (~120 ms, ZERO Python, ZERO JS).
    /// Includes automatic HTTP 429 exponential backoff + `visitorData` rotation for 200+ track batches.
    pub async fn extract_visionos(&self, http: &Client, page_url: &str, prefer_aac: bool) -> Result<Arch6Stream, String> {
        let video_id = extract_youtube_video_id(page_url)
            .ok_or_else(|| "Not a YouTube video URL".to_string())?;
        let (json, visitor, user_agent) = self.ask_player(http, &video_id, 3, MAX_RETRY_WAIT).await?;

        // Audio with a direct `url` (no signatureCipher): itag 251 (Opus ~20 kHz), then 140 (M4A AAC), then by bitrate.
        // With `prefer_aac` the first two change places.
        let (first, second) = if prefer_aac { (140, 251) } else { (251, 140) };
        let rank = |f: &Value| {
            let tier = match f["itag"].as_u64() {
                Some(itag) if itag == first => 2,
                Some(itag) if itag == second => 1,
                _ => 0,
            };
            (tier, f["bitrate"].as_u64().unwrap_or(0))
        };
        let best = direct_audio(&json)?
            .into_iter()
            .rev() // of equal ones the first wins
            .max_by_key(|f| rank(f))
            .ok_or_else(|| "Arch6 no direct audio stream".to_string())?;

        let url = best["url"].as_str().unwrap_or("").to_string();
        let itag = best["itag"].as_u64().unwrap_or(0);
        let content_length = best["contentLength"]
            .as_str()
            .and_then(|s| s.parse::<u64>().ok())
            .or_else(|| best["contentLength"].as_u64())
            .unwrap_or(0);

        Ok(Arch6Stream { url, content_length, itag, visitor, user_agent })
    }

    /// What `yt-dlp --dump-single-json` tells about one video, as far as Phazmo reads it, in ~150 ms instead of ~2.5 s.
    /// An error whenever yt-dlp could know more or something else, so the caller asks it instead.
    pub async fn describe_video(&self, http: &Client, page_url: &str) -> Result<Value, String> {
        let video_id = single_video_id(page_url).ok_or("Not a link to a single YouTube video")?;
        let (player, page) = tokio::try_join!(
            // One try: yt-dlp is there at once, so nobody has to wait for the end of a break
            self.ask_player(http, &video_id, 1, Duration::ZERO),
            self.ask_microformat(http, &video_id),
        )?;
        describe(&video_id, &player.0, &page)
    }

    /// The date and the largest cover, which only the WEB client tells. It does so without a session, even though
    /// it refuses to play.
    async fn ask_microformat(&self, http: &Client, video_id: &str) -> Result<Value, String> {
        let payload = json!({
            "context": { "client": { "clientName": "WEB", "clientVersion": "2.20260701.01.00", "hl": "en" } },
            "videoId": video_id,
        });
        let failed = |e: reqwest::Error| format!("Arch6 microformat failed: {}", e);
        let mut json: Value = http
            .post(format!("{}/youtubei/v1/player?prettyPrint=false", self.base_url))
            .timeout(Duration::from_secs(8))
            .json(&payload)
            .send()
            .await
            .and_then(Response::error_for_status)
            .map_err(failed)?
            .json()
            .await
            .map_err(failed)?;
        Ok(json["microformat"]["playerMicroformatRenderer"].take())
    }

    /// The answer of the player for a video that can be played, with the session and the program it was given to.
    async fn ask_player(&self, http: &Client, video_id: &str, tries: u8, max_rest: Duration) -> Result<(Value, String, String), String> {
        let mut last_err = String::new();
        for attempt in 0..tries {
            // After HTTP 429 every track waits; the refused visitorData is already gone
            if !self.wait_for_rest(max_rest).await {
                return Err("Arch6 HTTP 429 (YouTube asked for a longer break)".into());
            }
            let visitor = self
                .get_or_fetch_visitor_data(http)
                .await
                .ok_or_else(|| "Failed to obtain visitorData".to_string())?;

            let config = self.config();
            let mut client = config.client.clone();
            client.insert("visitorData".into(), json!(visitor));
            let payload = json!({
                "context": { "client": client },
                "videoId": video_id,
                "contentCheckOk": true,
                "racyCheckOk": true,
            });

            let sent = Instant::now();
            let resp = http
                .post(format!("{}/youtubei/v1/player?prettyPrint=false", self.base_url))
                .header("Content-Type", "application/json")
                .header("User-Agent", config.text("userAgent"))
                .header("X-YouTube-Client-Name", config.number.to_string())
                .header("X-YouTube-Client-Version", config.text("clientVersion"))
                .header("X-Goog-Visitor-Id", &visitor)
                .json(&payload)
                .timeout(Duration::from_secs(8))
                .send()
                .await
                .map_err(|e| {
                    trace::event("player", json!({ "ms": trace::ms(sent), "try": attempt, "error": e.to_string() }));
                    format!("Arch6 player POST failed: {}", e)
                })?;

            let code = resp.status().as_u16();
            let retry_after = resp.headers().get("retry-after").and_then(|v| v.to_str().ok()).map(str::to_string);
            if !resp.status().is_success() {
                trace::event("player", json!({ "ms": trace::ms(sent), "try": attempt, "http": code, "retry_after": retry_after }));
            }
            if code == 429 {
                last_err = "Arch6 HTTP 429 (rate limited)".into();
                let rest = rest_after_429(retry_after.as_deref(), attempt);
                *self.rest_until.lock().unwrap_or_else(|e| e.into_inner()) = Some(Instant::now() + rest);
                self.discard_visitor_data(&visitor).await;
                continue;
            }
            if !resp.status().is_success() {
                return Err(format!("Arch6 HTTP {}", code));
            }
            let json: Value = resp
                .json()
                .await
                .map_err(|e| format!("Arch6 JSON parse error: {}", e))?;

            let status = json["playabilityStatus"]["status"]
                .as_str()
                .unwrap_or("UNKNOWN");
            let reason = json["playabilityStatus"]["reason"].as_str().unwrap_or("");
            trace::event("player", json!({
                "ms": trace::ms(sent), "try": attempt, "http": code, "status": status, "reason": reason,
            }));
            if status == "LOGIN_REQUIRED" && !reason.contains(AGE_RESTRICTED) {
                // "Sign in to confirm you're not a bot": the next track starts with a new guest session
                self.discard_visitor_data(&visitor).await;
            }
            if status != "OK" {
                return Err(format!("Arch6 playability: {} ({})", status, reason));
            }

            return Ok((json, visitor, config.text("userAgent").to_string()));
        }
        Err(if last_err.is_empty() {
            "Arch6 failed after retries".into()
        } else {
            last_err
        })
    }
}

/// Audio formats with a direct address.
fn direct_audio(player: &Value) -> Result<Vec<&Value>, String> {
    let formats = player["streamingData"]["adaptiveFormats"]
        .as_array()
        .ok_or_else(|| "Arch6 missing adaptiveFormats".to_string())?;
    Ok(formats
        .iter()
        .filter(|f| f["mimeType"].as_str().is_some_and(|m| m.starts_with("audio/")))
        .filter(|f| f["url"].as_str().is_some_and(|u| !u.is_empty()))
        .collect())
}

/// The video of a link that yt-dlp would open as one track. A link with a `list` is a playlist, also when it names a video.
fn single_video_id(page_url: &str) -> Option<String> {
    let link = url::Url::parse(page_url.trim()).ok()?;
    let host = link.host_str()?;
    let is_short_link = host == "youtu.be";
    let is_page = (host == "youtube.com" || host.ends_with(".youtube.com"))
        && (link.path() == "/watch" || link.path().starts_with("/shorts/"));
    if !(is_short_link || is_page) || link.query_pairs().any(|(key, _)| key == "list") {
        return None;
    }
    extract_youtube_video_id(page_url).filter(|id| id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_'))
}

/// Puts the two answers together in the form of yt-dlp's JSON.
fn describe(video_id: &str, player: &Value, page: &Value) -> Result<Value, String> {
    let details = &player["videoDetails"];
    let text = |key: &str| details[key].as_str().map(str::trim).filter(|s| !s.is_empty()).ok_or(format!("Arch6 no {key}"));
    let number = |key: &str| details[key].as_str().and_then(|s| s.parse::<u64>().ok());

    if text("videoId")? != video_id {
        return Err("Arch6 answered with another video".into());
    }
    if ["isLiveContent", "isLive", "isUpcoming", "isPrivate"].iter().any(|key| details[key].as_bool() == Some(true)) {
        return Err("Arch6 leaves live and private videos to yt-dlp".into());
    }
    let (title, author) = (text("title")?, text("author")?);
    if author.to_lowercase().ends_with("vevo") {
        // The page shows such a channel under the name of the artist, and only yt-dlp reads the page
        return Err("Arch6 does not know the name of this channel".into());
    }
    let seconds = number("lengthSeconds").filter(|s| *s > 0).ok_or("Arch6 no lengthSeconds")?;
    let year = page["uploadDate"].as_str().and_then(utc_year).ok_or("Arch6 no uploadDate")?;
    let cover = page["thumbnail"]["thumbnails"]
        .as_array()
        .and_then(|all| all.iter().max_by_key(|t| t["width"].as_u64()))
        .and_then(|t| t["url"].as_str())
        .filter(|u| u.starts_with("https://"))
        .ok_or("Arch6 no cover")?;
    let formats: Vec<Value> = direct_audio(player)?
        .into_iter()
        .map(|f| {
            let codec = f["mimeType"].as_str().and_then(|m| m.split("codecs=\"").nth(1)).map(|c| c.trim_end_matches('"'));
            let bitrate = f["averageBitrate"].as_f64().or_else(|| f["bitrate"].as_f64()).unwrap_or(0.0);
            json!({ "acodec": codec.unwrap_or("unknown"), "vcodec": "none", "abr": bitrate / 1000.0 })
        })
        .collect();
    if formats.is_empty() {
        return Err("Arch6 no direct audio stream".into());
    }

    let mut video = json!({
        "id": video_id,
        "extractor_key": "Youtube",
        "title": title,
        "uploader": author,
        "duration": seconds,
        "view_count": number("viewCount"),
        "upload_date": format!("{year:04}"),
        "webpage_url": format!("{YOUTUBE}/watch?v={video_id}"),
        "thumbnail": cover,
        "formats": formats,
    });
    if let Some(song) = details["shortDescription"].as_str().and_then(song_in_description) {
        video.as_object_mut().unwrap().extend(song);
    }
    Ok(video)
}

/// Tags in the description that YouTube writes for the songs of a label. The same pattern as in yt-dlp.
fn song_in_description(text: &str) -> Option<serde_json::Map<String, Value>> {
    static SONG: OnceLock<regex::Regex> = OnceLock::new();
    if !text.trim().ends_with("\nAuto-generated by YouTube.") {
        return None;
    }
    let song = SONG.get_or_init(|| {
        regex::Regex::new(concat!(
            r"(?s)(?:\n|^)(?P<track>[^\n·]+) · (?P<artist>[^\n]+)\n+",
            r"(?P<album>[^\n]+)\n+",
            r"(?:℗\s*(?P<year>[0-9]{4}))?",
            r"(?:.+?\nReleased on\s*:\s*(?P<released>[0-9]{4})-[0-9]{2}-[0-9]{2})?",
            r"(?:.+?\nArtist\s*:\s*(?P<clean_artist>[^\n]+)\n)?",
            r".+\nAuto-generated by YouTube\.\s*$",
        ))
        .unwrap()
    });
    let found = song.captures(text)?;
    let part = |name: &str| found.name(name).map(|m| m.as_str().trim());
    let artist = match part("clean_artist") {
        Some(artist) => artist.to_string(),
        None => part("artist")?.split(" · ").map(str::trim).collect::<Vec<_>>().join(", "),
    };
    let year = part("year").or(part("released")).and_then(|y| y.parse::<u32>().ok());
    let tags = json!({ "track": part("track"), "artist": artist, "album": part("album"), "release_year": year });
    let Value::Object(tags) = tags else { unreachable!() };
    Some(tags)
}

/// The year in UTC of a time like `2026-12-31T20:03:25-07:00`.
fn utc_year(time: &str) -> Option<u32> {
    static TIME: OnceLock<regex::Regex> = OnceLock::new();
    let time = TIME
        .get_or_init(|| {
            regex::Regex::new(r"^([0-9]{4})-([0-9]{2}-[0-9]{2})T([0-9]{2}):([0-9]{2})(?::[0-9.]+)?(?:Z|([+-])([0-9]{2}):?([0-9]{2}))$").unwrap()
        })
        .captures(time)?;
    let number = |i: usize| time.get(i).and_then(|m| m.as_str().parse::<i32>().ok()).unwrap_or(0);
    let ahead = (number(6) * 60 + number(7)) * if time.get(5).is_some_and(|m| m.as_str() == "-") { -1 } else { 1 };
    let minutes = number(3) * 60 + number(4) - ahead;
    let year = match &time[2] {
        "12-31" if minutes >= 24 * 60 => number(1) + 1,
        "01-01" if minutes < 0 => number(1) - 1,
        _ => number(1),
    };
    u32::try_from(year).ok()
}

/// A track waits this long at most for a break to end; with a longer one it goes on to the next method.
const MAX_RETRY_WAIT: Duration = Duration::from_secs(10);

/// How long to leave YouTube alone after HTTP 429: as long as it asks for, but never more than a minute.
fn rest_after_429(retry_after: Option<&str>, attempt: u8) -> Duration {
    let asked = retry_after.and_then(|v| v.trim().parse::<u64>().ok());
    Duration::from_secs(asked.map_or(if attempt == 0 { 2 } else { 5 }, |secs| secs.clamp(1, 60)))
}

/// Extract 11-char YouTube video ID from standard watch, music.youtube, youtu.be, or shorts URLs.
pub fn extract_youtube_video_id(raw_url: &str) -> Option<String> {
    let u = raw_url.trim();
    let lower = u.to_lowercase();
    if !lower.contains("youtube.com/") && !lower.contains("youtu.be/") {
        return None;
    }
    if let Ok(parsed) = url::Url::parse(u) {
        if let Some(host) = parsed.host_str() {
            if host.ends_with("youtu.be") {
                let seg = parsed.path().trim_start_matches('/').split('/').next()?;
                if seg.len() == 11 {
                    return Some(seg.to_string());
                }
            }
        }
        for (k, v) in parsed.query_pairs() {
            if k == "v" && v.len() == 11 {
                return Some(v.to_string());
            }
        }
        let segs: Vec<&str> = parsed.path().split('/').filter(|s| !s.is_empty()).collect();
        if segs.len() >= 2 && (segs[0] == "shorts" || segs[0] == "embed") && segs[1].len() == 11 {
            return Some(segs[1].to_string());
        }
    }
    None
}

/// Dynamic `&range=start-end` split strictly respecting YouTube's <10 MB anti-throttling threshold:
/// - < 2 MB: 1 stream
/// - 2–8 MB: 2 parallel streams
/// - > 8 MB: chunks of <= 8 MB (capped at 4 concurrent workers)
pub fn compute_dynamic_query_ranges(content_length: u64) -> Vec<(u64, u64)> {
    if content_length == 0 {
        return vec![];
    }
    const TWO_MB: u64 = 2 * 1024 * 1024;
    const EIGHT_MB: u64 = 8 * 1024 * 1024;

    if content_length < TWO_MB {
        return vec![(0, content_length - 1)];
    }
    if content_length <= EIGHT_MB {
        let mid = content_length / 2;
        return vec![(0, mid - 1), (mid, content_length - 1)];
    }

    let mut out = Vec::new();
    let mut pos = 0;
    while pos < content_length {
        let end = (pos + EIGHT_MB - 1).min(content_length - 1);
        out.push((pos, end));
        pos = end + 1;
    }
    out
}

/// What to fetch: a file address and the headers its server expects.
pub struct RangeSource<'a> {
    pub url: &'a str,
    /// 0 when unknown.
    pub content_length: u64,
    pub user_agent: &'a str,
    pub extra_headers: &'a HashMap<String, String>,
}

/// Stream audio directly to disk using `&range=start-end` query parameters (bypassing YouTube's
/// 49s un-ranged throttling and Range-header 403s!) without ever holding the whole file in memory.
/// Several ranges are written side by side to their places in one file.
pub async fn download_query_range_streaming<F>(
    http: &Client,
    source: RangeSource<'_>,
    dest_path: &Path,
    cancel: &AtomicBool,
    on_progress: F,
) -> Result<(), String>
where
    F: Fn(f32, f32) + Sync,
{
    // Dropping the transfer closes its connections
    tokio::select! {
        res = transfer(http, &source, dest_path, on_progress) => res,
        _ = cancelled(cancel) => Err("Cancelled".into()),
    }
}

async fn transfer<F>(http: &Client, source: &RangeSource<'_>, dest_path: &Path, on_progress: F) -> Result<(), String>
where
    F: Fn(f32, f32) + Sync,
{
    let started = Instant::now();
    let RangeSource { url, content_length, .. } = *source;
    // Only use `&range=` multi-chunking on YouTube/GoogleVideo URLs (other CDNs ignore `?range=`
    // and return byte 0 on every worker, which would corrupt multi-range writes!).
    let ranges = if url.contains("googlevideo.com") && !url.contains("range=") {
        compute_dynamic_query_ranges(content_length)
    } else {
        vec![]
    };
    let done = AtomicU64::new(0);
    let report = |bytes: usize, total: u64| {
        let done = done.fetch_add(bytes as u64, Ordering::Relaxed) + bytes as u64;
        if total > 0 {
            let mbps = (done as f32 / 1_048_576.0) / started.elapsed().as_secs_f32().max(0.03);
            on_progress(((done as f32 / total as f32) * 100.0).min(99.5), mbps);
        }
    };

    // Not a file of YouTube, or its length is unknown
    if ranges.is_empty() {
        let resp = open_range(http, source, None).await?;
        let total = resp.content_length().unwrap_or(content_length);
        let mut writer = file_writer(create_scratch(dest_path).await.map_err(|e| e.to_string())?);
        let mut got = 0;
        save_body(resp, &mut writer, &mut got, u64::MAX, &|n| report(n, total)).await?;
        writer.flush().await.map_err(|e| e.to_string())?;
        if got < 4096 {
            return Err(TOO_SMALL.into());
        }
        on_progress(100.0, 0.0);
        return Ok(());
    }

    let file = create_scratch(dest_path).await.map_err(|e| e.to_string())?;
    if ranges.len() > 1 {
        let _ = file.set_len(content_length).await;
    }
    let report = &report;
    // The first range that cannot be completed ends the whole transfer
    let got: Vec<u64> = stream::iter(ranges)
        .map(|range| async move { fetch_range(http, source, dest_path, range, range.1 + 1 == content_length, &|n| report(n, content_length)).await })
        .buffer_unordered(4)
        .try_collect()
        .await?;
    let total = got.iter().sum::<u64>();
    if total < 4096 {
        return Err(TOO_SMALL.into());
    }
    if total < content_length {
        // Only the last range may be short, so this cuts off the empty rest
        file.set_len(total).await.map_err(|e| e.to_string())?;
    }
    on_progress(100.0, 0.0);
    Ok(())
}

const TOO_SMALL: &str = "Downloaded stream was unexpectedly small";
/// How often the rest of one range is asked for again.
const RANGE_RETRIES: u32 = 2;

/// Why a part of a file did not arrive.
#[derive(Debug)]
struct Failure {
    message: String,
    /// A broken connection or a busy server. A refusal (403, 410) stays a refusal.
    passing: bool,
}

impl Failure {
    fn passing(message: String) -> Self {
        Self { message, passing: true }
    }

    fn lasting(message: String) -> Self {
        Self { message, passing: false }
    }
}

impl From<Failure> for String {
    fn from(failure: Failure) -> Self {
        failure.message
    }
}

fn file_writer(file: tokio::fs::File) -> tokio::io::BufWriter<tokio::fs::File> {
    tokio::io::BufWriter::with_capacity(384 * 1024, file)
}

/// Writes one range to its place in the file and returns its size. When it breaks off, only what is missing is
/// asked for again. `may_be_short`: the last range, because the length of
/// the file may be only an estimate.
async fn fetch_range(
    http: &Client,
    source: &RangeSource<'_>,
    dest_path: &Path,
    (start, end): (u64, u64),
    may_be_short: bool,
    on_chunk: &(impl Fn(usize) + Sync),
) -> Result<u64, String> {
    let mut file = tokio::fs::OpenOptions::new().write(true).open(dest_path).await.map_err(|e| e.to_string())?;
    file.seek(std::io::SeekFrom::Start(start)).await.map_err(|e| e.to_string())?;
    let mut writer = file_writer(file);
    let wanted = end - start + 1;
    let mut got = 0;
    let mut retries = 0;
    loop {
        let part = async {
            let resp = open_range(http, source, Some((start + got, end))).await?;
            let promised = resp.content_length();
            let before = got;
            save_body(resp, &mut writer, &mut got, wanted, on_chunk).await?;
            Ok::<_, Failure>(may_be_short && promised == Some(got - before))
        };
        let failure = match part.await {
            Ok(is_whole_file) if got == wanted || is_whole_file => break,
            Ok(_) => Failure::passing(format!("Truncated range {}-{}: got {} bytes", start, end, got)),
            Err(failure) => failure,
        };
        if !failure.passing || retries == RANGE_RETRIES {
            return Err(failure.message);
        }
        retries += 1;
        trace::event("range_retry", json!({ "try": retries, "got": got, "of": wanted, "error": failure.message }));
        tokio::time::sleep(Duration::from_millis(250 * u64::from(retries))).await;
    }
    writer.flush().await.map_err(|e| e.to_string())?;
    Ok(got)
}

async fn open_range(http: &Client, source: &RangeSource<'_>, range: Option<(u64, u64)>) -> Result<Response, Failure> {
    let url = match range {
        Some((start, end)) => {
            let sep = if source.url.contains('?') { '&' } else { '?' };
            format!("{}{}range={}-{}", source.url, sep, start, end)
        }
        None => source.url.to_string(),
    };
    let mut req = http.get(url).header("User-Agent", source.user_agent).header("Accept-Encoding", "identity");
    for (k, v) in source.extra_headers {
        if !["range", "accept-encoding", "user-agent"].iter().any(|own| k.eq_ignore_ascii_case(own)) {
            req = req.header(k.as_str(), v.as_str());
        }
    }
    // Only the connect/headers phase is capped at 6s; the body has its own stall timeouts
    let resp = tokio::time::timeout(Duration::from_secs(6), req.send())
        .await
        .map_err(|_| Failure::passing("Arch6 GET connect/send timed out".into()))?
        .map_err(|e| Failure::passing(format!("Arch6 GET failed: {}", e)))?;
    let status = resp.status();
    if !status.is_success() {
        let message = format!("Arch6 CDN HTTP {}", status.as_u16());
        return Err(Failure { message, passing: status.is_server_error() });
    }
    Ok(resp)
}

/// Writes a response and adds its size to `got`, also when it breaks off. Never more than `limit` in all, because
/// the next range starts there.
async fn save_body(
    resp: Response,
    writer: &mut (impl AsyncWriteExt + Unpin),
    got: &mut u64,
    limit: u64,
    on_chunk: &impl Fn(usize),
) -> Result<(), Failure> {
    let mut body = resp.bytes_stream();
    let mut is_first = true;
    loop {
        let patience = Duration::from_secs(if is_first { 5 } else { 8 });
        let next = tokio::time::timeout(patience, body.next()).await;
        let next = next.map_err(|_| Failure::passing("Arch6 stream chunk timed out".into()))?;
        let Some(chunk) = next else { return Ok(()) };
        let chunk = chunk.map_err(|e| Failure::passing(format!("Stream read failed: {}", e)))?;
        if *got + chunk.len() as u64 > limit {
            return Err(Failure::lasting("The server sent more than it was asked for".into()));
        }
        writer.write_all(&chunk).await.map_err(|e| Failure::lasting(e.to_string()))?;
        *got += chunk.len() as u64;
        is_first = false;
        on_chunk(chunk.len());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Answers `?range=a-b` with these bytes of `body`. A range that starts at `bad` gets 403, one at `stuck` never ends.
    async fn serve_ranges(body: Vec<u8>, bad: Option<u64>, stuck: Option<u64>) -> String {
        use tokio::io::{AsyncBufReadExt, BufReader};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}/?host=googlevideo.com", listener.local_addr().unwrap());
        let body = std::sync::Arc::new(body);
        tokio::spawn(async move {
            while let Ok((stream, _)) = listener.accept().await {
                let body = body.clone();
                tokio::spawn(async move {
                    let mut stream = BufReader::new(stream);
                    let mut request = String::new();
                    stream.read_line(&mut request).await.unwrap();
                    let mut line = String::new();
                    while stream.read_line(&mut line).await.unwrap() > 2 {
                        line.clear();
                    }
                    let range = request.split("range=").nth(1).unwrap().split(' ').next().unwrap();
                    let (start, end) = range.split_once('-').unwrap();
                    let (start, end) = (start.parse::<u64>().unwrap(), end.parse::<u64>().unwrap());
                    let part = &body[start as usize..body.len().min(end as usize + 1)];
                    let status = if bad == Some(start) { "403 Forbidden" } else { "200 OK" };
                    let head = format!("HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", part.len());
                    let _ = stream.write_all(head.as_bytes()).await;
                    if stuck == Some(start) {
                        let _ = stream.write_all(&part[..1000]).await;
                        tokio::time::sleep(Duration::from_secs(60)).await;
                    }
                    let _ = stream.write_all(part).await;
                });
            }
        });
        base
    }

    async fn fetch(url: &str, content_length: u64, dest: &Path, cancel: &AtomicBool) -> Result<(), String> {
        let source = RangeSource { url, content_length, user_agent: "test", extra_headers: &HashMap::new() };
        download_query_range_streaming(&Client::new(), source, dest, cancel, |_, _| {}).await
    }

    #[tokio::test]
    async fn test_ranges_end_up_in_their_places() {
        let dir = tempfile::tempdir().unwrap();
        let dest = dir.path().join("a.raw");
        for len in [100_000, 5_000_001, 20_000_000] {
            let body: Vec<u8> = (0..len as u64).map(|i| (i * 31 % 251) as u8).collect();
            let url = serve_ranges(body.clone(), None, None).await;
            fetch(&url, len as u64, &dest, &AtomicBool::new(false)).await.unwrap();
            assert!(std::fs::read(&dest).unwrap() == body, "{len}");
        }
    }

    #[tokio::test]
    async fn test_a_file_shorter_than_announced_is_complete() {
        let dir = tempfile::tempdir().unwrap();
        let dest = dir.path().join("a.raw");
        for len in [100_000, 5_000_000, 20_000_000] {
            let body: Vec<u8> = (0..len as u64).map(|i| (i * 31 % 251) as u8).collect();
            let url = serve_ranges(body.clone(), None, None).await;
            fetch(&url, len as u64 + 700, &dest, &AtomicBool::new(false)).await.unwrap();
            assert!(std::fs::read(&dest).unwrap() == body, "{len}");
        }
        // Too short by more than the last range: something is missing
        let url = serve_ranges(vec![7; 2_000_000], None, None).await;
        assert!(fetch(&url, 5_000_000, &dest, &AtomicBool::new(false)).await.is_err());
    }

    #[tokio::test]
    async fn test_failed_range_and_cancel_do_not_wait_for_a_stuck_one() {
        let dir = tempfile::tempdir().unwrap();
        let dest = dir.path().join("a.raw");
        let url = serve_ranges(vec![7; 4_000_000], Some(2_000_000), Some(0)).await;
        let started = Instant::now();
        assert_eq!(fetch(&url, 4_000_000, &dest, &AtomicBool::new(false)).await, Err("Arch6 CDN HTTP 403".into()));

        let url = serve_ranges(vec![7; 4_000_000], None, Some(0)).await;
        let cancel = AtomicBool::new(false);
        let (res, _) = tokio::join!(fetch(&url, 4_000_000, &dest, &cancel), async {
            tokio::time::sleep(Duration::from_millis(300)).await;
            cancel.store(true, Ordering::Relaxed);
        });
        assert_eq!(res, Err("Cancelled".into()));
        assert!(started.elapsed().as_secs() < 4, "both took {:?}", started.elapsed());
        std::fs::remove_file(&dest).expect("nothing keeps the file open");
    }

    /// Pretends to be YouTube: the answers are given in order, the last one again and again.
    /// Also counts the requests by path and keeps the `range=` of every download.
    struct FakeYouTube {
        base: String,
        seen: std::sync::Arc<std::sync::Mutex<Vec<String>>>,
    }

    struct Answer {
        status: &'static str,
        headers: String,
        body: Vec<u8>,
        /// Closes the connection after this many bytes.
        cut: Option<usize>,
    }

    fn answer(status: &'static str, headers: &str, body: impl Into<Vec<u8>>) -> Answer {
        Answer { status, headers: headers.into(), body: body.into(), cut: None }
    }

    impl FakeYouTube {
        /// `reply` gets the number of the request for its path, counted from 0, and the request line.
        async fn start(reply: impl Fn(&str, usize, &str) -> Answer + Send + Sync + 'static) -> Self {
            use tokio::io::{AsyncBufReadExt, AsyncReadExt, BufReader};
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let base = format!("http://{}", listener.local_addr().unwrap());
            let seen = std::sync::Arc::new(std::sync::Mutex::new(Vec::<String>::new()));
            let (log, reply) = (seen.clone(), std::sync::Arc::new(reply));
            tokio::spawn(async move {
                while let Ok((stream, _)) = listener.accept().await {
                    let (log, reply) = (log.clone(), reply.clone());
                    tokio::spawn(async move {
                        let mut stream = BufReader::new(stream);
                        let (mut line, mut request, mut length) = (String::new(), String::new(), 0);
                        while stream.read_line(&mut line).await.unwrap_or(0) > 2 {
                            if request.is_empty() {
                                request = line.split(' ').nth(1).unwrap().to_string();
                            }
                            if let Some(n) = line.to_lowercase().strip_prefix("content-length:") {
                                length = n.trim().parse().unwrap();
                            }
                            line.clear();
                        }
                        let _ = stream.read_exact(&mut vec![0; length]).await;
                        let path = request.split('?').next().unwrap().to_string();
                        let n = {
                            let mut log = log.lock().unwrap();
                            log.push(request.clone());
                            log.iter().filter(|r| r.split('?').next() == Some(&path)).count() - 1
                        };
                        let Answer { status, headers, body, cut } = reply(&path, n, &request);
                        let head = format!("HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n{headers}\r\n", body.len());
                        // Time for others to ask at the same moment
                        tokio::time::sleep(Duration::from_millis(50)).await;
                        let _ = stream.write_all(head.as_bytes()).await;
                        let _ = stream.write_all(&body[..cut.unwrap_or(body.len())]).await;
                    });
                }
            });
            Self { base, seen }
        }

        fn requests(&self, path: &str) -> Vec<String> {
            self.seen.lock().unwrap().iter().filter(|r| r.starts_with(path)).cloned().collect()
        }
    }

    const VIDEO: &str = "https://music.youtube.com/watch?v=1ai06SJMNA8";
    const PLAYER: &str = "/youtubei/v1/player";

    fn session(n: usize) -> Answer {
        answer("200 OK", "", format!(r#")]}}' [["x","CgSession{n}%3D%3D"]]"#))
    }

    fn playable(url: &str, len: usize) -> Answer {
        let format = json!({ "itag": 251, "mimeType": "audio/webm", "bitrate": 1, "url": url, "contentLength": len.to_string() });
        let body = json!({ "playabilityStatus": { "status": "OK" }, "streamingData": { "adaptiveFormats": [format] } });
        answer("200 OK", "", body.to_string())
    }

    fn part(body: &[u8], request: &str) -> Vec<u8> {
        let (start, end) = request.split("range=").nth(1).unwrap().split_once('-').unwrap();
        body[start.parse().unwrap()..=end.parse().unwrap()].to_vec()
    }

    #[tokio::test]
    async fn test_tracks_that_start_together_share_one_session() {
        let yt = FakeYouTube::start(|path, n, _| if path == PLAYER { playable("https://x", 1) } else { session(n) }).await;
        let (client, http) = (Arch6Client::with_base_url(&yt.base), Client::new());
        let all = futures_util::future::join_all((0..8).map(|_| client.extract_visionos(&http, VIDEO, false))).await;
        assert!(all.iter().all(|r| r.as_ref().is_ok_and(|s| s.visitor == "CgSession0%3D%3D" && s.user_agent == UA_VISIONOS)));
        assert_eq!(yt.requests("/sw.js_data").len(), 1);

        // The same after a refusal of that session
        futures_util::future::join_all((0..8).map(|_| async {
            client.discard_visitor_data("CgSession0%3D%3D").await;
            assert_eq!(client.get_or_fetch_visitor_data(&http).await.as_deref(), Some("CgSession1%3D%3D"));
        }))
        .await;
        assert_eq!(yt.requests("/sw.js_data").len(), 2);

        // Nor does everybody wait for its own answer of a server that gives none
        let silent = FakeYouTube::start(|_, _, _| answer("403 Forbidden", "", "")).await;
        let client = Arch6Client::with_base_url(&silent.base);
        let all = futures_util::future::join_all((0..8).map(|_| client.get_or_fetch_visitor_data(&http))).await;
        assert!(all.iter().all(Option::is_none));
        assert_eq!(silent.requests("/sw.js_data").len(), 1);
    }

    #[tokio::test]
    async fn test_aac_is_taken_only_when_asked_for() {
        let yt = FakeYouTube::start(|path, n, _| {
            if path != PLAYER {
                return session(n);
            }
            let format = |itag: u64, mime: &str, bitrate: u64| json!({ "itag": itag, "mimeType": mime, "bitrate": bitrate, "url": "https://x" });
            let formats = [format(139, "audio/mp4", 50_000), format(140, "audio/mp4", 130_000), format(251, "audio/webm", 160_000)];
            let body = json!({ "playabilityStatus": { "status": "OK" }, "streamingData": { "adaptiveFormats": formats } });
            answer("200 OK", "", body.to_string())
        })
        .await;
        let (client, http) = (Arch6Client::with_base_url(&yt.base), Client::new());
        for (prefer_aac, itag) in [(true, 140), (false, 251)] {
            assert_eq!(client.extract_visionos(&http, VIDEO, prefer_aac).await.unwrap().itag, itag, "{prefer_aac}");
        }
    }

    const LABEL_TEXT: &str = "Provided to YouTube by Columbia\n\nGet Lucky (feat. X) · Daft Punk · Nile Rodgers\n\nRandom Access Memories\n\n℗ 2013 Daft Life\n\nReleased on: 2014-05-20\n\nProducer: Someone\n\nAuto-generated by YouTube.";

    fn full_answers() -> (Value, Value) {
        let player = json!({
            "playabilityStatus": { "status": "OK" },
            "videoDetails": {
                "videoId": "1ai06SJMNA8", "title": "Get Lucky (feat. X)", "lengthSeconds": "370", "viewCount": "1200",
                "author": "Daft Punk - Topic", "shortDescription": LABEL_TEXT, "isPrivate": false, "isLiveContent": false,
            },
            "streamingData": { "adaptiveFormats": [
                { "itag": 140, "mimeType": "audio/mp4; codecs=\"mp4a.40.2\"", "bitrate": 137000, "averageBitrate": 129512, "url": "https://x" },
                { "itag": 251, "mimeType": "audio/webm; codecs=\"opus\"", "bitrate": 146460, "averageBitrate": 134492, "url": "https://x" },
            ] },
        });
        let page = json!({ "microformat": { "playerMicroformatRenderer": {
            "uploadDate": "2014-12-31T19:18:11-08:00",
            "thumbnail": { "thumbnails": [{ "url": "https://i.ytimg.com/vi/1ai06SJMNA8/maxresdefault.jpg", "width": 1280 }] },
        } } });
        (player, page)
    }

    /// Both questions go to one path and arrive in any order, so one answer has everything.
    fn whole_answer() -> Value {
        let (mut player, mut page) = full_answers();
        player["microformat"] = page["microformat"].take();
        player
    }

    #[tokio::test]
    async fn test_a_video_is_described_like_by_ytdlp() {
        let body = whole_answer().to_string();
        let yt = FakeYouTube::start(move |path, n, _| if path == PLAYER { answer("200 OK", "", body.clone()) } else { session(n) }).await;
        let (client, http) = (Arch6Client::with_base_url(&yt.base), Client::new());
        assert_eq!(
            client.describe_video(&http, VIDEO).await.unwrap(),
            json!({
                "id": "1ai06SJMNA8", "extractor_key": "Youtube", "title": "Get Lucky (feat. X)", "uploader": "Daft Punk - Topic",
                "duration": 370, "view_count": 1200, "upload_date": "2015", "webpage_url": "https://www.youtube.com/watch?v=1ai06SJMNA8",
                "thumbnail": "https://i.ytimg.com/vi/1ai06SJMNA8/maxresdefault.jpg",
                "formats": [
                    { "acodec": "mp4a.40.2", "vcodec": "none", "abr": 129.512 },
                    { "acodec": "opus", "vcodec": "none", "abr": 134.492 },
                ],
                "track": "Get Lucky (feat. X)", "artist": "Daft Punk, Nile Rodgers", "album": "Random Access Memories", "release_year": 2013,
            })
        );
        // A playlist is not even asked for
        assert!(client.describe_video(&http, &format!("{VIDEO}&list=RD1ai06SJMNA8")).await.is_err());
        assert_eq!(yt.requests(PLAYER).len(), 2);
    }

    #[tokio::test]
    async fn test_a_break_or_a_refusal_is_not_waited_for() {
        let refused = json!({ "playabilityStatus": { "status": "LOGIN_REQUIRED", "reason": "Sign in to confirm your age" } }).to_string();
        for (status, body) in [("429 Too Many Requests", String::new()), ("200 OK", refused)] {
            let yt = FakeYouTube::start(move |path, n, _| if path == PLAYER { answer(status, "", body.clone()) } else { session(n) }).await;
            let (client, http, started) = (Arch6Client::with_base_url(&yt.base), Client::new(), Instant::now());
            assert!(client.describe_video(&http, VIDEO).await.is_err());
            assert!(client.describe_video(&http, VIDEO).await.is_err());
            assert!(started.elapsed().as_millis() < 1500, "{status}: {:?}", started.elapsed());
        }
    }

    #[test]
    fn test_ytdlp_is_asked_when_anything_is_unclear() {
        let (player, page) = full_answers();
        let page = &page["microformat"]["playerMicroformatRenderer"];
        assert!(describe("1ai06SJMNA8", &player, page).is_ok());
        assert!(describe("another_id1", &player, page).is_err());
        for (key, value) in [
            ("title", json!("")),
            ("title", json!(null)),
            ("lengthSeconds", json!("0")),
            ("lengthSeconds", json!(null)),
            ("author", json!("DaftPunkVEVO")),
            ("isLiveContent", json!(true)),
            ("isPrivate", json!(true)),
        ] {
            let mut player = player.clone();
            player["videoDetails"][key] = value.clone();
            assert!(describe("1ai06SJMNA8", &player, page).is_err(), "{key}: {value}");
        }
        let mut locked = player.clone();
        for format in locked["streamingData"]["adaptiveFormats"].as_array_mut().unwrap() {
            format["url"].take();
        }
        assert!(describe("1ai06SJMNA8", &locked, page).is_err());
        for key in ["uploadDate", "thumbnail"] {
            let mut page = page.clone();
            page[key].take();
            assert!(describe("1ai06SJMNA8", &player, &page).is_err(), "{key}");
        }
    }

    #[test]
    fn test_only_links_to_one_video_are_described() {
        for link in [
            "https://www.youtube.com/watch?v=1ai06SJMNA8&t=10s",
            "https://music.youtube.com/watch?v=1ai06SJMNA8&feature=share",
            "https://youtu.be/1ai06SJMNA8?si=abc",
            "https://www.youtube.com/shorts/1ai06SJMNA8",
        ] {
            assert_eq!(single_video_id(link).as_deref(), Some("1ai06SJMNA8"), "{link}");
        }
        for link in [
            "https://www.youtube.com/playlist?list=PL123",
            "https://www.youtube.com/watch?v=1ai06SJMNA8&list=PL123",
            "https://youtu.be/1ai06SJMNA8?list=PL123",
            "https://www.youtube.com/@artist/videos",
            "https://example.com/youtube.com/watch?v=1ai06SJMNA8",
            "youtube.com/watch?v=1ai06SJMNA8",
        ] {
            assert_eq!(single_video_id(link), None, "{link}");
        }
    }

    #[test]
    fn test_song_tags_in_a_description() {
        let artist = |text: &str| song_in_description(text).map(|tags| tags["artist"].clone());
        assert_eq!(artist(LABEL_TEXT), Some(json!("Daft Punk, Nile Rodgers")));
        assert_eq!(artist(&LABEL_TEXT.replace("Producer: Someone", "Artist: half·alive\nProducer: Someone")), Some(json!("half·alive")));
        assert_eq!(artist("My song · me\n\nAlbum\n\nhello"), None);
        let undated = song_in_description(&LABEL_TEXT.replace("℗ 2013 Daft Life", "℗ Daft Life")).unwrap();
        assert_eq!(undated["release_year"], json!(2014));
    }

    #[test]
    fn test_year_in_utc() {
        for (time, year) in [
            ("2014-11-07T19:18:11-08:00", Some(2014)),
            ("2014-12-31T16:00:00-08:00", Some(2015)),
            ("2014-12-31T15:59:59-08:00", Some(2014)),
            ("2015-01-01T00:30:00+01:00", Some(2014)),
            ("2015-01-01T00:30:00Z", Some(2015)),
            ("2015-01-01", None),
        ] {
            assert_eq!(utc_year(time), year, "{time}");
        }
    }

    #[tokio::test]
    async fn test_429_waits_as_long_as_asked_and_takes_a_new_session() {
        let yt = FakeYouTube::start(|path, n, _| match (path, n) {
            (PLAYER, 0) => answer("429 Too Many Requests", "Retry-After: 1\r\n", ""),
            (PLAYER, _) => playable("https://x", 1),
            _ => session(n),
        })
        .await;
        let started = Instant::now();
        let stream = Arch6Client::with_base_url(&yt.base).extract_visionos(&Client::new(), VIDEO, false).await.unwrap();
        assert_eq!(stream.visitor, "CgSession1%3D%3D");
        assert!((900..1900).contains(&started.elapsed().as_millis()), "{:?}", started.elapsed());

        // A long break: this track and the next ones go on to another method at once
        let yt = FakeYouTube::start(|path, n, _| if path == PLAYER { answer("429 Too Many Requests", "Retry-After: 3600\r\n", "") } else { session(n) }).await;
        let (client, http, started) = (Arch6Client::with_base_url(&yt.base), Client::new(), Instant::now());
        for _ in 0..3 {
            assert!(client.extract_visionos(&http, VIDEO, false).await.unwrap_err().contains("429"));
        }
        assert!(started.elapsed().as_secs() < 2);
        assert_eq!(yt.requests(PLAYER).len(), 1);
        assert_eq!(rest_after_429(Some("3600"), 0).as_secs(), 60);
        assert_eq!([rest_after_429(None, 0), rest_after_429(Some("Wed, 21 Oct"), 1)].map(|d| d.as_secs()), [2, 5]);
    }

    #[tokio::test]
    async fn test_refusals_keep_their_reason() {
        let refuse = |status: &'static str, reason: &'static str| {
            let body = json!({ "playabilityStatus": { "status": status, "reason": reason } }).to_string();
            FakeYouTube::start(move |path, n, _| if path == PLAYER { answer("200 OK", "", body.clone()) } else { session(n) })
        };
        let http = Client::new();
        for (status, reason, new_session) in [
            ("ERROR", "This content isn't available, try again later.", false),
            ("LOGIN_REQUIRED", "Sign in to confirm you're not a bot", true),
            ("LOGIN_REQUIRED", "Sign in to confirm your age", false),
        ] {
            let yt = refuse(status, reason).await;
            let client = Arch6Client::with_base_url(&yt.base);
            let err = client.extract_visionos(&http, VIDEO, false).await.unwrap_err();
            assert!(err.contains(reason), "{err}");
            assert_eq!(client.visitor_data.read().await.is_none(), new_session, "{reason}");
            assert_eq!(yt.requests(PLAYER).len(), 1, "asking again changes nothing");
        }
        assert!("This content isn't available, try again later.".contains(TRY_LATER));

        let yt = FakeYouTube::start(|path, n, _| if path == PLAYER { answer("403 Forbidden", "", "") } else { session(n) }).await;
        assert_eq!(Arch6Client::with_base_url(&yt.base).extract_visionos(&http, VIDEO, false).await.unwrap_err(), "Arch6 HTTP 403");
    }

    #[tokio::test]
    async fn test_only_the_missing_end_of_a_range_is_asked_for_again() {
        let dir = tempfile::tempdir().unwrap();
        let dest = dir.path().join("a.raw");
        let body: Vec<u8> = (0..4_000_000u64).map(|i| (i * 31 % 251) as u8).collect();
        let file = body.clone();
        // The first range breaks off after 700000 bytes, and only its rest is asked for
        let yt = FakeYouTube::start(move |_, _, request| {
            let data = part(&file, request);
            match request.split("range=").nth(1).unwrap() {
                "0-1999999" => Answer { cut: Some(700_000), ..answer("200 OK", "", data) },
                _ => answer("200 OK", "", data),
            }
        })
        .await;
        fetch(&format!("{}/v?host=googlevideo.com", yt.base), 4_000_000, &dest, &AtomicBool::new(false)).await.unwrap();
        assert!(std::fs::read(&dest).unwrap() == body);
        let mut ranges: Vec<_> = yt.requests("/v").iter().map(|r| r.split("range=").nth(1).unwrap().to_string()).collect();
        ranges.sort();
        assert_eq!(ranges, ["0-1999999", "2000000-3999999", "700000-1999999"]);

        // Busy (503): two more tries. Refused (403, 410): none.
        for (status, tries) in [("503 Service Unavailable", 3), ("403 Forbidden", 1), ("410 Gone", 1)] {
            let yt = FakeYouTube::start(move |_, _, _| answer(status, "", "")).await;
            let err = fetch(&format!("{}/v?host=googlevideo.com", yt.base), 100_000, &dest, &AtomicBool::new(false)).await.unwrap_err();
            assert!(err.contains(&status[..3]), "{err}");
            assert_eq!(yt.requests("/v").len(), tries, "{status}");
        }
    }

    #[tokio::test]
    async fn test_a_file_shorter_than_estimated_is_complete() {
        let dir = tempfile::tempdir().unwrap();
        let dest = dir.path().join("a.raw");
        let yt = FakeYouTube::start(|_, _, _| answer("200 OK", "", vec![5; 90_000])).await;
        fetch(&format!("{}/v?host=googlevideo.com", yt.base), 100_000, &dest, &AtomicBool::new(false)).await.unwrap();
        assert_eq!((std::fs::metadata(&dest).unwrap().len(), yt.requests("/v").len()), (90_000, 1));
    }

    /// The whole way of `fast_download_audio` without Python: a session whose files are refused is replaced.
    #[tokio::test]
    async fn test_refused_file_is_downloaded_with_a_new_session() {
        let dir = tempfile::tempdir().unwrap();
        let dest = dir.path().join("a.raw");
        let address = std::sync::Arc::new(OnceLock::<String>::new());
        let own = address.clone();
        let yt = FakeYouTube::start(move |path, n, request| match path {
            PLAYER => playable(&format!("{}/v?host=googlevideo.com", own.get().unwrap()), 50_000),
            "/v" if n == 0 => answer("403 Forbidden", "", ""),
            "/v" => answer("200 OK", "", part(&[9; 50_000], request)),
            _ => session(n),
        })
        .await;
        address.set(yt.base.clone()).unwrap();
        let mut daemon = crate::universal::daemon::WarmYtDlpDaemon::new();
        daemon.arch6 = std::sync::Arc::new(Arch6Client::with_base_url(&yt.base));
        daemon.fast_download_audio(&Client::new(), VIDEO, &dest, false, Default::default(), |_, _| {}).await.unwrap();
        assert_eq!(std::fs::read(&dest).unwrap(), [9; 50_000]);
        assert_eq!((yt.requests("/sw.js_data").len(), yt.requests("/v").len()), (2, 2));
    }

    #[test]
    fn test_client_description_from_ytdlp() {
        let found = |version: &str, name: &str| json!({ "number": 101, "client": {
            "clientName": name, "clientVersion": version, "userAgent": "New Safari", "osName": "visionOS" } });
        let client = Arch6Client::new();
        for unusable in [json!(null), json!({}), found("1.01", "VISIONOS"), found("9", "WEB"), found("1.10\n", "VISIONOS")] {
            client.update_config(&unusable);
            assert_eq!(client.config(), ClientConfig::default(), "{unusable}");
        }
        client.update_config(&found("1.10", "VISIONOS"));
        assert_eq!((client.config().text("clientVersion"), client.config().text("userAgent")), ("1.10", "New Safari"));
    }

    #[tokio::test]
    async fn test_discard_visitor_data_keeps_a_newer_session() {
        let client = Arch6Client::new();
        *client.visitor_data.write().await = Some("new".into());
        client.discard_visitor_data("old").await;
        assert_eq!(client.visitor_data.read().await.as_deref(), Some("new"));
        client.discard_visitor_data("new").await;
        assert_eq!(*client.visitor_data.read().await, None);
    }

    #[test]
    fn test_extract_youtube_video_id() {
        assert_eq!(
            extract_youtube_video_id("https://music.youtube.com/watch?v=1ai06SJMNA8&feature=share"),
            Some("1ai06SJMNA8".into())
        );
        assert_eq!(
            extract_youtube_video_id("https://youtu.be/g2DE56UK1QI?si=abc"),
            Some("g2DE56UK1QI".into())
        );
        assert_eq!(
            extract_youtube_video_id("https://www.youtube.com/shorts/rArpPMQQ9SI"),
            Some("rArpPMQQ9SI".into())
        );
        assert_eq!(extract_youtube_video_id("https://soundcloud.com/artist/track"), None);
    }

    #[test]
    fn test_compute_dynamic_query_ranges() {
        // < 2 MB -> 1 stream
        let r1 = compute_dynamic_query_ranges(1_500_000);
        assert_eq!(r1, vec![(0, 1_499_999)]);

        // 2-8 MB -> 2 streams
        let r2 = compute_dynamic_query_ranges(4_000_000);
        assert_eq!(r2.len(), 2);
        assert_eq!(r2[0], (0, 1_999_999));
        assert_eq!(r2[1], (2_000_000, 3_999_999));

        // > 8 MB -> chunks <= 8 MB contiguous
        let r3 = compute_dynamic_query_ranges(20_000_000);
        assert_eq!(r3.len(), 3);
        assert_eq!(r3.first().unwrap().0, 0);
        assert_eq!(r3.last().unwrap().1, 19_999_999);
        for w in r3.windows(2) {
            assert_eq!(w[0].1 + 1, w[1].0);
            assert!(w[0].1 - w[0].0 < 9 * 1024 * 1024);
        }
    }
}
