use crate::trace;
use futures::StreamExt;
use reqwest::Client;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Instant;
use tokio::io::AsyncWriteExt;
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
    pub user_agent: String,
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
            .timeout(std::time::Duration::from_secs(6))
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
                tokio::time::sleep(std::time::Duration::from_millis(delay_ms)).await;
            }
            let visitor = self
                .get_or_fetch_visitor_data(http)
                .await
                .ok_or_else(|| "Failed to obtain visitorData".to_string())?;

            let payload = serde_json::json!({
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
                .timeout(std::time::Duration::from_secs(8))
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

            let mut candidates: Vec<(&Value, u8, u64)> = Vec::new();
            for f in formats {
                let mime = f["mimeType"].as_str().unwrap_or("");
                if !mime.starts_with("audio/") {
                    continue;
                }
                // Must have explicit direct `url` (no signatureCipher)
                let Some(url) = f["url"].as_str() else {
                    continue;
                };
                if url.is_empty() {
                    continue;
                }
                let itag = f["itag"].as_u64().unwrap_or(0);
                let bitrate = f["bitrate"].as_u64().unwrap_or(0);
                // Prefer itag 251 (Opus ~20 kHz) and itag 140 (M4A AAC)
                let tier = if itag == 251 {
                    2
                } else if itag == 140 {
                    1
                } else {
                    0
                };
                candidates.push((f, tier, bitrate));
            }

            candidates.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| b.2.cmp(&a.2)));
            let best = candidates
                .first()
                .ok_or_else(|| "Arch6 no direct audio stream".to_string())?
                .0;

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
                user_agent: UA_VISIONOS.to_string(),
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

/// Stream audio directly to disk using `&range=start-end` query parameters (bypassing YouTube's
/// 49s un-ranged throttling and Range-header 403s!) with zero full-file RAM buffering and
/// direct offset writes (`FileExt::seek_write` on Windows) for 0ms assembly.
pub async fn download_query_range_streaming<F>(
    http: &Client,
    url: &str,
    content_length: u64,
    user_agent: &str,
    extra_headers: &HashMap<String, String>,
    dest_path: &Path,
    cancel: Arc<AtomicBool>,
    on_progress: F,
) -> Result<(), String>
where
    F: Fn(f32, f32) + Send + Sync + 'static,
{
    let t0 = std::time::Instant::now();
    let on_prog = Arc::new(on_progress);
    // Only use `&range=` multi-chunking on YouTube/GoogleVideo URLs (other CDNs ignore `?range=`
    // and return byte 0 on every worker, which would corrupt multi-range writes!).
    let is_googlevideo = url.contains("googlevideo.com") && !url.contains("range=");
    let ranges = if is_googlevideo {
        compute_dynamic_query_ranges(content_length)
    } else {
        vec![]
    };

    // Single-stream path (either < 2 MB or unknown content_length)
    if ranges.len() <= 1 {
        let target_url = if let Some((s, e)) = ranges.first() {
            let sep = if url.contains('?') { '&' } else { '?' };
            format!("{}{}range={}-{}", url, sep, s, e)
        } else {
            url.to_string()
        };
        let mut req = http
            .get(&target_url)
            .header("User-Agent", user_agent)
            .header("Accept-Encoding", "identity");
        for (k, v) in extra_headers {
            if !k.eq_ignore_ascii_case("range")
                && !k.eq_ignore_ascii_case("accept-encoding")
                && !k.eq_ignore_ascii_case("user-agent")
            {
                req = req.header(k.as_str(), v.as_str());
            }
        }
        // Only the connect/headers phase is capped at 6s; the body has its own stall timeouts below.
        let resp = tokio::time::timeout(std::time::Duration::from_secs(6), req.send())
            .await
            .map_err(|_| "Arch6 GET connect/send timed out".to_string())?
            .map_err(|e| format!("Arch6 GET failed: {}", e))?;
        if !resp.status().is_success() {
            return Err(format!("Arch6 CDN HTTP {}", resp.status().as_u16()));
        }
        let total = resp.content_length().unwrap_or(content_length);
        let file = tokio::fs::File::create(dest_path)
            .await
            .map_err(|e| e.to_string())?;
        let mut writer = tokio::io::BufWriter::with_capacity(64 * 1024, file);
        let mut stream = resp.bytes_stream();
        let mut done: u64 = 0;
        let mut got_first_chunk = false;
        while let Some(chunk_res) = tokio::time::timeout(
            std::time::Duration::from_secs(if got_first_chunk { 8 } else { 5 }),
            stream.next(),
        )
        .await
        .map_err(|_| "Arch6 single-stream chunk timed out".to_string())?
        {
            got_first_chunk = true;
            if cancel.load(Ordering::Relaxed) {
                return Err("Cancelled".into());
            }
            let chunk = chunk_res.map_err(|e| format!("Stream read failed: {}", e))?;
            writer.write_all(&chunk).await.map_err(|e| e.to_string())?;
            done += chunk.len() as u64;
            if total > 0 {
                let elapsed = t0.elapsed().as_secs_f32().max(0.03);
                let mbps = (done as f32 / 1_048_576.0) / elapsed;
                on_prog(((done as f32 / total as f32) * 100.0).min(99.5), mbps);
            }
        }
        writer.flush().await.map_err(|e| e.to_string())?;
        if done < 4096 {
            return Err("Downloaded stream was unexpectedly small".into());
        }
        on_prog(100.0, 0.0);
        return Ok(());
    }

    // Multi-range parallel streaming directly to exact byte offsets in ONE output file
    // (0ms assembly, zero .part concatenation, zero full-file RAM buffering!)
    let std_file = std::fs::OpenOptions::new()
        .create(true)
        .write(true)
        .truncate(true)
        .open(dest_path)
        .map_err(|e| e.to_string())?;
    let _ = std_file.set_len(content_length);
    let shared_file = Arc::new(std_file);
    let downloaded = Arc::new(AtomicU64::new(0));
    let range_abort = Arc::new(AtomicBool::new(false));
    let sem = Arc::new(tokio::sync::Semaphore::new(4));
    let mut handles = Vec::with_capacity(ranges.len());

    for (start, end) in ranges {
        let permit = sem
            .clone()
            .acquire_owned()
            .await
            .map_err(|_| "Arch6 semaphore closed".to_string())?;
        let http_c = http.clone();
        let sep = if url.contains('?') { '&' } else { '?' };
        let chunk_url = format!("{}{}range={}-{}", url, sep, start, end);
        let ua_c = user_agent.to_string();
        let hdrs_c = extra_headers.clone();
        let file_c = shared_file.clone();
        let cancel_c = cancel.clone();
        let abort_c = range_abort.clone();
        let dl_c = downloaded.clone();
        let prog_c = on_prog.clone();

        handles.push(tokio::spawn(async move {
            let _permit = permit;
            if cancel_c.load(Ordering::Relaxed) || abort_c.load(Ordering::Relaxed) {
                return Err("Cancelled".to_string());
            }
            let mut req = http_c
                .get(&chunk_url)
                .header("User-Agent", &ua_c)
                .header("Accept-Encoding", "identity");
            for (k, v) in &hdrs_c {
                if !k.eq_ignore_ascii_case("range")
                    && !k.eq_ignore_ascii_case("accept-encoding")
                    && !k.eq_ignore_ascii_case("user-agent")
                {
                    req = req.header(k.as_str(), v.as_str());
                }
            }
            let resp = tokio::time::timeout(
                std::time::Duration::from_secs(6),
                req.send(),
            )
            .await
            .map_err(|_| format!("Arch6 range {}-{} connect/send timed out", start, end))?
            .map_err(|e| format!("Arch6 range {}-{} failed: {}", start, end, e))?;
            if !resp.status().is_success() {
                return Err(format!("Arch6 CDN HTTP {}", resp.status().as_u16()));
            }
            let mut stream = resp.bytes_stream();
            let mut offset = start;
            const FLUSH_THRESHOLD: usize = 384 * 1024;
            let mut write_buf: Vec<u8> = Vec::with_capacity(FLUSH_THRESHOLD + 64 * 1024);

            async fn flush_range_buf(
                file_c: &Arc<std::fs::File>,
                buf: &mut Vec<u8>,
                write_off: u64,
            ) -> Result<(), String> {
                if buf.is_empty() {
                    return Ok(());
                }
                let data = std::mem::take(buf);
                let f_write = file_c.clone();
                tokio::task::spawn_blocking(move || -> Result<(), String> {
                    #[cfg(target_os = "windows")]
                    {
                        use std::os::windows::fs::FileExt;
                        let mut written = 0usize;
                        while written < data.len() {
                            let n = f_write
                                .seek_write(&data[written..], write_off + written as u64)
                                .map_err(|e| e.to_string())?;
                            if n == 0 {
                                return Err("Zero-byte write".into());
                            }
                            written += n;
                        }
                    }
                    #[cfg(not(target_os = "windows"))]
                    {
                        use std::os::unix::fs::FileExt;
                        f_write
                            .write_all_at(&data, write_off)
                            .map_err(|e| e.to_string())?;
                    }
                    Ok(())
                })
                .await
                .map_err(|e| e.to_string())??;
                Ok(())
            }

            let mut buf_start_offset = start;
            let mut got_first_chunk = false;
            while let Some(chunk_res) = tokio::time::timeout(
                std::time::Duration::from_secs(if got_first_chunk { 8 } else { 5 }),
                stream.next(),
            )
            .await
            .map_err(|_| format!("Arch6 range {}-{} chunk timed out", start, end))?
            {
                got_first_chunk = true;
                if cancel_c.load(Ordering::Relaxed) || abort_c.load(Ordering::Relaxed) {
                    return Err("Cancelled".into());
                }
                let chunk = chunk_res.map_err(|e| format!("Range read failed: {}", e))?;
                let len = chunk.len() as u64;
                write_buf.extend_from_slice(&chunk);
                offset += len;

                if write_buf.len() >= FLUSH_THRESHOLD {
                    let flush_len = write_buf.len() as u64;
                    flush_range_buf(&file_c, &mut write_buf, buf_start_offset).await?;
                    buf_start_offset += flush_len;
                }

                let done_now = dl_c.fetch_add(len, Ordering::Relaxed) + len;
                let elapsed = t0.elapsed().as_secs_f32().max(0.03);
                let mbps = (done_now as f32 / 1_048_576.0) / elapsed;
                let pct = ((done_now as f32 / content_length as f32) * 100.0).min(99.5);
                prog_c(pct, mbps);
            }
            if !write_buf.is_empty() {
                flush_range_buf(&file_c, &mut write_buf, buf_start_offset).await?;
            }
            if offset != end + 1 {
                return Err(format!(
                    "Truncated range {}-{}: got {} bytes",
                    start,
                    end,
                    offset.saturating_sub(start)
                ));
            }
            Ok::<(), String>(())
        }));
    }

    join_ranges(handles, &range_abort).await?;
    if downloaded.load(Ordering::Relaxed) < content_length {
        return Err("Incomplete multi-range download".into());
    }
    on_prog(100.0, 0.0);
    Ok(())
}

/// Await every range task exactly once. On the first failure the remaining tasks are aborted and
/// drained; a finished `JoinHandle` must never be polled again, because that panics.
async fn join_ranges(
    handles: Vec<tokio::task::JoinHandle<Result<(), String>>>,
    range_abort: &AtomicBool,
) -> Result<(), String> {
    let mut first_err: Option<String> = None;
    for h in handles {
        if first_err.is_some() {
            h.abort();
            let _ = h.await;
            continue;
        }
        let res = match h.await {
            Ok(r) => r,
            Err(e) => Err(e.to_string()),
        };
        if let Err(e) = res {
            range_abort.store(true, Ordering::Relaxed);
            first_err = Some(e);
        }
    }
    first_err.map_or(Ok(()), Err)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn test_join_ranges_failure_does_not_panic() {
        let abort = AtomicBool::new(false);
        let handles = vec![
            tokio::spawn(async { Ok(()) }),
            tokio::spawn(async { Err("HTTP 403".to_string()) }),
            tokio::spawn(async {
                tokio::time::sleep(std::time::Duration::from_secs(60)).await;
                Ok(())
            }),
        ];
        let res = tokio::time::timeout(
            std::time::Duration::from_secs(5),
            join_ranges(handles, &abort),
        )
        .await
        .expect("must not wait for the aborted task");
        assert_eq!(res, Err("HTTP 403".to_string()));
        assert!(abort.load(Ordering::Relaxed));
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
