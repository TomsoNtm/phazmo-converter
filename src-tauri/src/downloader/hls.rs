use futures::stream::{self, StreamExt};
use reqwest::Client;
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Instant;
use thiserror::Error;
use tokio::io::AsyncWriteExt;

#[derive(Debug, Error)]
pub enum DownloadError {
    #[error("Błąd sieciowy podczas pobierania: {0}")]
    Http(#[from] reqwest::Error),
    #[error("Błąd zapisu pliku: {0}")]
    Io(#[from] std::io::Error),
    #[error("Pusty lub nieprawidłowy plik playlisty HLS (.m3u8)")]
    EmptyPlaylist,
    #[error("Pobieranie zostało anulowane")]
    Cancelled,
}

/// Download a direct progressive audio stream with progress & speed callbacks.
pub async fn download_progressive<F>(
    http: &Client,
    url: &str,
    dest_path: &Path,
    cancel: Arc<AtomicBool>,
    mut on_progress: F,
) -> Result<(), DownloadError>
where
    F: FnMut(f32, f32), // (percent 0..100, speed MB/s)
{
    let resp = http.get(url).send().await?.error_for_status()?;
    let total = resp.content_length().unwrap_or(0);
    let mut file = tokio::fs::File::create(dest_path).await?;
    let mut stream = resp.bytes_stream();

    let start = Instant::now();
    let mut downloaded: u64 = 0;
    let mut last_emit = Instant::now();

    while let Some(chunk) = stream.next().await {
        if cancel.load(Ordering::Relaxed) {
            return Err(DownloadError::Cancelled);
        }
        let bytes = chunk?;
        file.write_all(&bytes).await?;
        downloaded += bytes.len() as u64;

        if last_emit.elapsed().as_millis() >= 100 {
            let elapsed = start.elapsed().as_secs_f32().max(0.05);
            let mbps = (downloaded as f32 / 1_048_576.0) / elapsed;
            let pct = if total > 0 {
                (downloaded as f32 / total as f32) * 100.0
            } else {
                50.0
            };
            on_progress(pct.min(99.0), mbps);
            last_emit = Instant::now();
        }
    }

    file.flush().await?;
    let elapsed = start.elapsed().as_secs_f32().max(0.05);
    let mbps = (downloaded as f32 / 1_048_576.0) / elapsed;
    on_progress(100.0, mbps);
    Ok(())
}

/// Download an HLS (.m3u8) stream concurrently (up to 8 segments in parallel),
/// preserving exact segment order (including #EXT-X-MAP init segment for fMP4/AAC).
pub async fn download_hls<F>(
    http: &Client,
    m3u8_url: &str,
    dest_path: &Path,
    cancel: Arc<AtomicBool>,
    on_progress: F,
) -> Result<(), DownloadError>
where
    F: Fn(f32, f32) + Send + Sync + 'static,
{
    let playlist_text = http
        .get(m3u8_url)
        .send()
        .await?
        .error_for_status()?
        .text()
        .await?;

    let base_url = url::Url::parse(m3u8_url).ok();
    let mut segment_urls: Vec<String> = Vec::new();

    for line in playlist_text.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        // Handle fMP4 initialization segment (#EXT-X-MAP:URI="...")
        if trimmed.starts_with("#EXT-X-MAP:") {
            if let Some(uri_start) = trimmed.find("URI=\"") {
                let rest = &trimmed[uri_start + 5..];
                if let Some(uri_end) = rest.find('"') {
                    let raw = &rest[..uri_end];
                    segment_urls.push(resolve_segment_url(base_url.as_ref(), raw));
                }
            }
            continue;
        }
        if trimmed.starts_with('#') {
            continue;
        }
        segment_urls.push(resolve_segment_url(base_url.as_ref(), trimmed));
    }

    if segment_urls.is_empty() {
        return Err(DownloadError::EmptyPlaylist);
    }

    let total_segments = segment_urls.len();
    let completed = Arc::new(AtomicU64::new(0));
    let total_bytes = Arc::new(AtomicU64::new(0));
    let start = Instant::now();
    let cb = Arc::new(on_progress);

    // Fetch up to 8 segments concurrently while preserving order with `buffered(8)`!
    let mut segment_stream = stream::iter(segment_urls.into_iter().enumerate())
        .map(|(_idx, seg_url)| {
            let client = http.clone();
            let cancel_flag = cancel.clone();
            let completed_ref = completed.clone();
            let bytes_ref = total_bytes.clone();
            let cb_ref = cb.clone();
            async move {
                if cancel_flag.load(Ordering::Relaxed) {
                    return Err(DownloadError::Cancelled);
                }
                // Simple 2-attempt retry for transient CDN hiccups
                let mut last_err = None;
                for _ in 0..2 {
                    match client.get(&seg_url).send().await {
                        Ok(resp) => match resp.error_for_status() {
                            Ok(ok_resp) => match ok_resp.bytes().await {
                                Ok(b) => {
                                    let done = completed_ref.fetch_add(1, Ordering::Relaxed) + 1;
                                    let bytes_so_far =
                                        bytes_ref.fetch_add(b.len() as u64, Ordering::Relaxed)
                                            + b.len() as u64;
                                    let elapsed = start.elapsed().as_secs_f32().max(0.05);
                                    let mbps = (bytes_so_far as f32 / 1_048_576.0) / elapsed;
                                    let pct = (done as f32 / total_segments as f32) * 100.0;
                                    cb_ref(pct.min(100.0), mbps);
                                    return Ok(b);
                                }
                                Err(e) => last_err = Some(e),
                            },
                            Err(e) => last_err = Some(e),
                        },
                        Err(e) => last_err = Some(e),
                    }
                }
                Err(DownloadError::Http(last_err.unwrap()))
            }
        })
        .buffered(8);

    let mut file = tokio::fs::File::create(dest_path).await?;
    while let Some(res) = segment_stream.next().await {
        if cancel.load(Ordering::Relaxed) {
            return Err(DownloadError::Cancelled);
        }
        let bytes = res?;
        file.write_all(&bytes).await?;
    }
    file.flush().await?;
    Ok(())
}

fn resolve_segment_url(base: Option<&url::Url>, raw: &str) -> String {
    if raw.starts_with("http://") || raw.starts_with("https://") {
        return raw.to_string();
    }
    if let Some(b) = base {
        if let Ok(joined) = b.join(raw) {
            return joined.to_string();
        }
    }
    raw.to_string()
}
