use crate::trace;
use crate::universal::cancelled;
use futures::stream::{self, StreamExt, TryStreamExt};
use reqwest::{Client, Response};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::{Duration, Instant};
use tokio::io::{AsyncSeekExt, AsyncWriteExt};
use tokio::sync::RwLock;

pub const UA_VISIONOS: &str = "Mozilla/5.0 (Macintosh; Intel Mac OS X 15_7_3) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15";

/// YouTube's wording for a video that guests cannot open; no client or new session changes that.
pub const AGE_RESTRICTED: &str = "confirm your age";
/// YouTube's answer to a connection that downloaded too much (seen after about 950 tracks). The video itself is fine.
pub const TRY_LATER: &str = "try again later";

#[derive(Debug, Clone)]
pub struct Arch6Stream {
    pub url: String,
    pub content_length: u64,
    pub itag: u64,
    pub visitor: String,
}

/// Zero-Python YouTube InnerTube Fast Path (Arch 6) using the JSLESS `VISIONOS` client
/// with session-cached `visitorData` and `&range=start-end` dynamic chunking.
pub struct Arch6Client {
    visitor_data: RwLock<Option<String>>,
}

impl Arch6Client {
    pub fn new() -> Self {
        Self {
            visitor_data: RwLock::new(None),
        }
    }

    pub async fn get_or_fetch_visitor_data(&self, http: &Client) -> Option<String> {
        if let Some(cached) = self.visitor_data.read().await.clone() {
            if !cached.is_empty() {
                return Some(cached);
            }
        }
        let resp = http
            .get("https://www.youtube.com/sw.js_data")
            .header("User-Agent", UA_VISIONOS)
            .timeout(Duration::from_secs(6))
            .send()
            .await
            .ok()?;
        let body = resp.text().await.ok()?;
        let re = regex::Regex::new(r#""(Cg[a-zA-Z0-9_%-]+)""#).ok()?;
        let vd = re.captures(&body)?.get(1)?.as_str().to_string();
        *self.visitor_data.write().await = Some(vd.clone());
        Some(vd)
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

    /// Extract highest-quality direct audio stream (preferring itag 251 WebM/Opus or 140 M4A/AAC)
    /// directly via YouTube's InnerTube `VISIONOS` client (~120 ms, ZERO Python, ZERO JS).
    /// Includes automatic HTTP 429 exponential backoff + `visitorData` rotation for 200+ track batches.
    pub async fn extract_visionos(&self, http: &Client, page_url: &str) -> Result<Arch6Stream, String> {
        let video_id = extract_youtube_video_id(page_url)
            .ok_or_else(|| "Not a YouTube video URL".to_string())?;

        let mut last_err = String::new();
        for attempt in 0..3u8 {
            if attempt > 0 {
                // Back off politely on HTTP 429 rate-limiting; the refused visitorData is already gone
                let delay_ms = if attempt == 1 { 2000 } else { 5000 };
                tokio::time::sleep(Duration::from_millis(delay_ms)).await;
            }
            let visitor = self
                .get_or_fetch_visitor_data(http)
                .await
                .ok_or_else(|| "Failed to obtain visitorData".to_string())?;

            let payload = json!({
                "context": {
                    "client": {
                        "clientName": "VISIONOS",
                        "clientVersion": "1.02",
                        "deviceMake": "Apple",
                        "deviceModel": "RealityDevice17,1",
                        "userAgent": UA_VISIONOS,
                        "osName": "visionOS",
                        "osVersion": "26.5.23O471",
                        "hl": "en",
                        "visitorData": visitor,
                    }
                },
                "videoId": video_id,
                "contentCheckOk": true,
                "racyCheckOk": true,
            });

            let sent = Instant::now();
            let resp = http
                .post("https://www.youtube.com/youtubei/v1/player?prettyPrint=false")
                .header("Content-Type", "application/json")
                .header("User-Agent", UA_VISIONOS)
                .header("X-YouTube-Client-Name", "101")
                .header("X-YouTube-Client-Version", "1.02")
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
            if !resp.status().is_success() {
                let retry_after = resp.headers().get("retry-after").and_then(|v| v.to_str().ok());
                trace::event("player", json!({ "ms": trace::ms(sent), "try": attempt, "http": code, "retry_after": retry_after }));
            }
            if code == 429 {
                last_err = "Arch6 HTTP 429 (rate limited)".into();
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

            let formats = json["streamingData"]["adaptiveFormats"]
                .as_array()
                .ok_or_else(|| "Arch6 missing adaptiveFormats".to_string())?;

            // Audio with a direct `url` (no signatureCipher): itag 251 (Opus ~20 kHz), then 140 (M4A AAC), then by bitrate
            let rank = |f: &Value| {
                let tier = match f["itag"].as_u64() {
                    Some(251) => 2,
                    Some(140) => 1,
                    _ => 0,
                };
                (tier, f["bitrate"].as_u64().unwrap_or(0))
            };
            let best = formats
                .iter()
                .filter(|f| f["mimeType"].as_str().is_some_and(|m| m.starts_with("audio/")))
                .filter(|f| f["url"].as_str().is_some_and(|u| !u.is_empty()))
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

            return Ok(Arch6Stream {
                url,
                content_length,
                itag,
                visitor,
            });
        }
        Err(if last_err.is_empty() {
            "Arch6 failed after retries".into()
        } else {
            last_err
        })
    }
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

    // Single-stream path (either < 2 MB or unknown content_length)
    if ranges.len() <= 1 {
        let resp = open_range(http, source, ranges.first().copied()).await?;
        let total = resp.content_length().unwrap_or(content_length);
        let file = tokio::fs::File::create(dest_path).await.map_err(|e| e.to_string())?;
        if save_body(resp, file, |n| report(n, total)).await? < 4096 {
            return Err("Downloaded stream was unexpectedly small".into());
        }
        on_progress(100.0, 0.0);
        return Ok(());
    }

    let file = tokio::fs::File::create(dest_path).await.map_err(|e| e.to_string())?;
    let _ = file.set_len(content_length).await;
    drop(file);
    let report = &report;
    // The first failed range ends the whole transfer
    stream::iter(ranges)
        .map(|(start, end)| async move {
            let resp = open_range(http, source, Some((start, end))).await?;
            let mut file = tokio::fs::OpenOptions::new().write(true).open(dest_path).await.map_err(|e| e.to_string())?;
            file.seek(std::io::SeekFrom::Start(start)).await.map_err(|e| e.to_string())?;
            let got = save_body(resp, file, |n| report(n, content_length)).await?;
            if got != end - start + 1 {
                return Err(format!("Truncated range {}-{}: got {} bytes", start, end, got));
            }
            Ok(())
        })
        .buffer_unordered(4)
        .try_collect::<()>()
        .await?;
    on_progress(100.0, 0.0);
    Ok(())
}

async fn open_range(http: &Client, source: &RangeSource<'_>, range: Option<(u64, u64)>) -> Result<Response, String> {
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
        .map_err(|_| "Arch6 GET connect/send timed out".to_string())?
        .map_err(|e| format!("Arch6 GET failed: {}", e))?;
    if !resp.status().is_success() {
        return Err(format!("Arch6 CDN HTTP {}", resp.status().as_u16()));
    }
    Ok(resp)
}

/// Writes a response from the current position of `file` on and returns its size.
async fn save_body(resp: Response, file: tokio::fs::File, on_chunk: impl Fn(usize)) -> Result<u64, String> {
    let mut writer = tokio::io::BufWriter::with_capacity(384 * 1024, file);
    let mut body = resp.bytes_stream();
    let mut done = 0;
    loop {
        let limit = Duration::from_secs(if done == 0 { 5 } else { 8 });
        let next = tokio::time::timeout(limit, body.next()).await.map_err(|_| "Arch6 stream chunk timed out".to_string())?;
        let Some(chunk) = next else { break };
        let chunk = chunk.map_err(|e| format!("Stream read failed: {}", e))?;
        writer.write_all(&chunk).await.map_err(|e| e.to_string())?;
        done += chunk.len() as u64;
        on_chunk(chunk.len());
    }
    writer.flush().await.map_err(|e| e.to_string())?;
    Ok(done)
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
                    let part = &body[start as usize..=end as usize];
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
