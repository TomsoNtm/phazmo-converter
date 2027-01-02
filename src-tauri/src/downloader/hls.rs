use crate::temp_files::create_scratch;
use crate::universal::cancelled;
use futures_util::stream::{self, StreamExt};
use reqwest::{Client, StatusCode};
use std::path::Path;
use std::sync::atomic::AtomicBool;
use std::sync::Arc;
use std::time::{Duration, Instant};
use thiserror::Error;
use tokio::io::{AsyncSeekExt, AsyncWriteExt, BufWriter};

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

impl DownloadError {
    /// Another stream of the same track would fail too: cancelled, no connection, or the disk does not take the file.
    pub fn is_final(&self) -> bool {
        match self {
            Self::Cancelled => true,
            Self::Http(e) => e.is_connect(),
            Self::Io(e) => e.raw_os_error().is_some(),
            Self::EmptyPlaylist => false,
        }
    }
}

/// Network chunks are small; the disk gets them in pieces of this size.
const WRITE_BUFFER: usize = 256 * 1024;

/// Breaks before the second and the third try.
const RETRY_BREAKS: [Duration; 2] = [Duration::from_millis(500), Duration::from_secs(2)];

/// False for an address that is refused or gone: asking again gives the same answer.
fn is_passing(err: &reqwest::Error) -> bool {
    err.status().is_none_or(|s| s.is_server_error() || s == StatusCode::TOO_MANY_REQUESTS || s == StatusCode::REQUEST_TIMEOUT)
}

/// First byte and full length from "bytes 100-199/200".
fn content_range(resp: &reqwest::Response) -> Option<(u64, Option<u64>)> {
    let (range, total) = resp.headers().get("content-range")?.to_str().ok()?.strip_prefix("bytes ")?.split_once('/')?;
    Some((range.split('-').next()?.parse().ok()?, total.parse().ok()))
}

/// Download a direct progressive audio stream with progress & speed callbacks. After a broken connection it goes on
/// where it stopped.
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
        let mut file = BufWriter::with_capacity(WRITE_BUFFER, create_scratch(dest_path).await?);
        let start = Instant::now();
        let mut total: u64 = 0;
        let mut downloaded: u64 = 0;
        let mut last_emit = Instant::now();
        let mut breaks = RETRY_BREAKS.iter();

        loop {
            let part = async {
                let mut req = http.get(url).header("Accept-Encoding", "identity");
                if downloaded > 0 {
                    req = req.header("Range", format!("bytes={downloaded}-"));
                }
                let resp = req.send().await?.error_for_status()?;
                let is_rest = resp.status() == StatusCode::PARTIAL_CONTENT
                    && content_range(&resp).is_some_and(|(from, all)| from == downloaded && all.is_none_or(|all| all == total || total == 0));
                if downloaded > 0 && !is_rest {
                    // This server only gives whole files
                    file.rewind().await?;
                    file.get_mut().set_len(0).await?;
                    downloaded = 0;
                    if resp.status() == StatusCode::PARTIAL_CONTENT {
                        return Ok(false);
                    }
                }
                if downloaded == 0 {
                    total = resp.content_length().unwrap_or(0);
                }
                let mut stream = resp.bytes_stream();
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
                Ok::<_, DownloadError>(true)
            };
            let err = match part.await {
                Ok(true) => break,
                Ok(false) => None,
                Err(DownloadError::Http(e)) if is_passing(&e) => Some(e),
                Err(e) => return Err(e),
            };
            match (breaks.next(), err) {
                (Some(pause), _) => tokio::time::sleep(*pause).await,
                (None, Some(e)) => return Err(e.into()),
                (None, None) => return Err(std::io::Error::other("the file changed while it was being downloaded").into()),
            }
        }

        file.flush().await?;
        on_progress(100.0, 0.0); // nothing is moving any more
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
    let playlist = async { http.get(m3u8_url).send().await?.error_for_status()?.text().await };
    let playlist_text = tokio::select! {
        res = playlist => res?,
        _ = cancelled(&cancel) => return Err(DownloadError::Cancelled),
    };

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
                    segment_urls.push(resolve_segment_url(base_url.as_ref(), raw)?);
                }
            }
            continue;
        }
        if trimmed.starts_with('#') {
            continue;
        }
        segment_urls.push(resolve_segment_url(base_url.as_ref(), trimmed)?);
    }

    if segment_urls.is_empty() {
        return Err(DownloadError::EmptyPlaylist);
    }

    let total_segments = segment_urls.len();
    let progress = std::sync::Mutex::new((0usize, 0u64)); // segments and bytes so far
    let start = Instant::now();

    let fetch = |url: String| async move {
        let once = || async { http.get(&url).send().await?.error_for_status()?.bytes().await };
        for pause in RETRY_BREAKS {
            match once().await {
                Err(e) if is_passing(&e) => tokio::time::sleep(pause).await,
                res => return res,
            }
        }
        once().await
    };
    let save = async {
        // Up to 8 segments at a time; `buffered` keeps their order
        let mut segments = stream::iter(segment_urls)
            .map(fetch)
            .map(|segment| async {
                let bytes = segment.await?;
                let (done, total) = {
                    let mut progress = progress.lock().unwrap_or_else(|e| e.into_inner());
                    progress.0 += 1;
                    progress.1 += bytes.len() as u64;
                    *progress
                };
                let speed = if done < total_segments { mbps(total, start) } else { 0.0 };
                on_progress(done as f32 / total_segments as f32 * 100.0, speed);
                Ok::<_, DownloadError>(bytes)
            })
            .buffered(8)
            .boxed();
        let mut file = BufWriter::with_capacity(WRITE_BUFFER, create_scratch(dest_path).await?);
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

fn resolve_segment_url(base: Option<&url::Url>, raw: &str) -> Result<String, DownloadError> {
    if raw.starts_with("http://") || raw.starts_with("https://") {
        return Ok(raw.to_string());
    }
    let joined = base.and_then(|base| base.join(raw).ok()).ok_or(DownloadError::EmptyPlaylist)?;
    Ok(joined.into())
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
        let last = std::sync::Mutex::new((0.0, 1.0));
        download_hls(&http, &format!("{base}/list.m3u8"), &dest, Default::default(), |pct, speed| *last.lock().unwrap() = (pct, speed)).await.unwrap();
        assert_eq!(std::fs::read(&dest).unwrap(), [b"0".to_vec(), vec![b'a'; 300_000], b"bc".to_vec()].concat());
        assert_eq!(*last.lock().unwrap(), (100.0, 0.0), "a finished download has no speed");

        let gone = serve_for_test(vec![("list.m3u8", b"a\nb\n".to_vec()), ("a", b"a".to_vec())]).await;
        assert!(download_hls(&http, &format!("{gone}/list.m3u8"), &dest, Default::default(), |_, _| {}).await.is_err());
    }

    #[test]
    fn a_segment_without_an_address_is_an_error() {
        let base = url::Url::parse("https://a.example/x/list.m3u8").unwrap();
        assert_eq!(resolve_segment_url(Some(&base), "1.ts").unwrap(), "https://a.example/x/1.ts");
        assert_eq!(resolve_segment_url(None, "https://b.example/1.ts").unwrap(), "https://b.example/1.ts");
        assert!(matches!(resolve_segment_url(None, "1.ts"), Err(DownloadError::EmptyPlaylist)));
        assert!(matches!(resolve_segment_url(Some(&base), "//["), Err(DownloadError::EmptyPlaylist)));
    }

    #[tokio::test]
    async fn a_malformed_playlist_ends_with_an_error() {
        let base = serve_for_test(vec![("list.m3u8", b"#EXTM3U\n//[\n".to_vec())]).await;
        let dir = tempfile::tempdir().unwrap();
        for url in [format!("{base}/list.m3u8"), "no address".into()] {
            assert!(download_hls(&Client::new(), &url, &dir.path().join("x"), Default::default(), |_, _| {}).await.is_err());
        }
    }

    /// Answers the requests in order with these raw answers and returns what was asked.
    async fn serve_raw(answers: Vec<Vec<u8>>) -> (String, Arc<std::sync::Mutex<Vec<String>>>) {
        use tokio::io::AsyncReadExt;
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let seen = Arc::new(std::sync::Mutex::new(Vec::new()));
        let log = seen.clone();
        tokio::spawn(async move {
            for answer in answers {
                let (mut stream, _) = listener.accept().await.unwrap();
                let mut head = Vec::new();
                while !head.ends_with(b"\r\n\r\n") {
                    head.push(stream.read_u8().await.unwrap());
                }
                log.lock().unwrap().push(String::from_utf8_lossy(&head).to_lowercase());
                let _ = stream.write_all(&answer).await;
            }
        });
        (base, seen)
    }

    fn raw(status: &str, headers: &str, length: usize, body: &[u8]) -> Vec<u8> {
        [format!("HTTP/1.1 {status}\r\nContent-Length: {length}\r\nConnection: close\r\n{headers}\r\n").as_bytes(), body].concat()
    }

    #[tokio::test]
    async fn a_broken_download_goes_on_where_it_stopped() {
        let dir = tempfile::tempdir().unwrap();
        let dest = dir.path().join("a.raw");
        let get = |base: String| {
            let dest = dest.clone();
            async move { download_progressive(&Client::new(), &format!("{base}/a.mp3"), &dest, Default::default(), |_, _| {}).await }
        };
        let (base, seen) = serve_raw(vec![
            raw("200 OK", "", 10, b"0123"),
            raw("206 Partial Content", "Content-Range: bytes 4-9/10\r\n", 6, b"456789"),
        ])
        .await;
        get(base).await.unwrap();
        assert_eq!(std::fs::read(&dest).unwrap(), b"0123456789");
        assert!(!seen.lock().unwrap()[0].contains("range:") && seen.lock().unwrap()[1].contains("range: bytes=4-\r\n"));

        // A server that starts from the beginning again
        let (base, _) = serve_raw(vec![raw("200 OK", "", 10, b"0123456"), raw("200 OK", "", 10, b"0123456789")]).await;
        get(base).await.unwrap();
        assert_eq!(std::fs::read(&dest).unwrap(), b"0123456789");

        let (base, seen) = serve_raw(vec![raw("403 Forbidden", "", 0, b""), raw("200 OK", "", 1, b"x")]).await;
        assert!(get(base).await.is_err());
        assert_eq!(seen.lock().unwrap().len(), 1, "a refusal is not repeated");
    }

    #[tokio::test]
    async fn a_segment_is_asked_for_again_after_a_break() {
        let dir = tempfile::tempdir().unwrap();
        let dest = dir.path().join("a.raw");
        let (base, seen) = serve_raw(vec![
            raw("200 OK", "", 2, b"a\n"),
            raw("503 Service Unavailable", "", 0, b""),
            raw("200 OK", "", 4, b"song"),
        ])
        .await;
        let started = Instant::now();
        download_hls(&Client::new(), &format!("{base}/list.m3u8"), &dest, Default::default(), |_, _| {}).await.unwrap();
        assert_eq!(std::fs::read(&dest).unwrap(), b"song");
        assert!(started.elapsed() >= RETRY_BREAKS[0] && seen.lock().unwrap().len() == 3);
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
        let res = download_hls(&Client::new(), &url, &dir.path().join("a"), Arc::new(AtomicBool::new(true)), |_, _| {}).await;
        assert!(matches!(res, Err(DownloadError::Cancelled)), "also while it waits for the playlist");
        assert!(started.elapsed().as_secs() < 3);
    }
}
