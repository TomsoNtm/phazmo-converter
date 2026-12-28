use crate::universal::cancelled;
use futures::stream::{self, StreamExt};
use reqwest::Client;
use std::path::Path;
use std::sync::atomic::AtomicBool;
use std::sync::Arc;
use std::time::Instant;
use thiserror::Error;
use tokio::io::AsyncWriteExt;

#[derive(Debug, Error)]
pub enum DownloadError {
    #[error("Network error while downloading: {0}")]
    Http(#[from] reqwest::Error),
    #[error("Could not write the file: {0}")]
    Io(#[from] std::io::Error),
    #[error("Empty or invalid HLS playlist (.m3u8)")]
    EmptyPlaylist,
    #[error("Download cancelled")]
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
    let save = async {
        let resp = http.get(url).send().await?.error_for_status()?;
        let total = resp.content_length().unwrap_or(0);
        let mut file = tokio::fs::File::create(dest_path).await?;
        let mut stream = resp.bytes_stream();

        let start = Instant::now();
        let mut downloaded: u64 = 0;
        let mut last_emit = Instant::now();

        while let Some(chunk) = stream.next().await {
            let bytes = chunk?;
            file.write_all(&bytes).await?;
            downloaded += bytes.len() as u64;

            if last_emit.elapsed().as_millis() >= 100 {
                let pct = if total > 0 { downloaded as f32 / total as f32 * 100.0 } else { 50.0 };
                on_progress(pct.min(99.0), mbps(downloaded, start));
                last_emit = Instant::now();
            }
        }

        file.flush().await?;
        on_progress(100.0, mbps(downloaded, start));
        Ok(())
    };
    tokio::select! {
        res = save => res,
        _ = cancelled(&cancel) => Err(DownloadError::Cancelled),
    }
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
    F: Fn(f32, f32) + Send + Sync,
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
    let progress = std::sync::Mutex::new((0usize, 0u64)); // segments and bytes so far
    let start = Instant::now();

    let fetch = |url: String| async move {
        let once = || async { http.get(&url).send().await?.error_for_status()?.bytes().await };
        // Simple 2-attempt retry for transient CDN hiccups
        match once().await {
            Ok(bytes) => Ok(bytes),
            Err(_) => once().await,
        }
    };
    let save = async {
        // Up to 8 segments at a time; `buffered` keeps their order
        let mut segments = stream::iter(segment_urls)
            .map(fetch)
            .map(|segment| async {
                let bytes = segment.await?;
                let (done, total) = {
                    let mut progress = progress.lock().unwrap();
                    progress.0 += 1;
                    progress.1 += bytes.len() as u64;
                    *progress
                };
                on_progress(done as f32 / total_segments as f32 * 100.0, mbps(total, start));
                Ok::<_, DownloadError>(bytes)
            })
            .buffered(8)
            .boxed();
        let mut file = tokio::fs::File::create(dest_path).await?;
        while let Some(bytes) = segments.next().await {
            file.write_all(&bytes?).await?;
        }
        file.flush().await?;
        Ok(())
    };
    tokio::select! {
        res = save => res,
        _ = cancelled(&cancel) => Err(DownloadError::Cancelled),
    }
}

fn mbps(bytes: u64, since: Instant) -> f32 {
    (bytes as f32 / 1_048_576.0) / since.elapsed().as_secs_f32().max(0.05)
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::universal::checksum::serve_for_test;

    #[tokio::test]
    async fn segments_are_joined_in_the_order_of_the_playlist() {
        let list = "#EXTM3U\n#EXT-X-MAP:URI=\"init\"\n#EXTINF:1,\na\n#EXTINF:1,\nb\n#EXTINF:1,\nc\n";
        let base = serve_for_test(vec![
            ("list.m3u8", list.into()),
            ("init", b"0".to_vec()),
            ("a", vec![b'a'; 300_000]),
            ("b", b"b".to_vec()),
            ("c", b"c".to_vec()),
        ])
        .await;
        let dir = tempfile::tempdir().unwrap();
        let dest = dir.path().join("x.raw");
        let http = Client::new();
        let last = std::sync::Mutex::new(0.0);
        download_hls(&http, &format!("{base}/list.m3u8"), &dest, Default::default(), |pct, _| *last.lock().unwrap() = pct).await.unwrap();
        assert_eq!(std::fs::read(&dest).unwrap(), [b"0".to_vec(), vec![b'a'; 300_000], b"bc".to_vec()].concat());
        assert_eq!(*last.lock().unwrap(), 100.0);

        let gone = serve_for_test(vec![("list.m3u8", b"a\nb\n".to_vec()), ("a", b"a".to_vec())]).await;
        assert!(download_hls(&http, &format!("{gone}/list.m3u8"), &dest, Default::default(), |_, _| {}).await.is_err());
    }

    #[tokio::test]
    async fn cancel_does_not_wait_for_a_silent_server() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/a.mp3", listener.local_addr().unwrap());
        let dir = tempfile::tempdir().unwrap();
        let started = Instant::now();
        let cancel = Arc::new(AtomicBool::new(true));
        let res = download_progressive(&Client::new(), &url, &dir.path().join("a"), cancel, |_, _| {}).await;
        assert!(matches!(res, Err(DownloadError::Cancelled)));
        assert!(started.elapsed().as_secs() < 3);
    }
}
