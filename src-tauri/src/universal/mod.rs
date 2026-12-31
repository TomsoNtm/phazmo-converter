pub mod arch6;
pub mod catalog;
pub mod checksum;
pub mod daemon;
pub mod js_runtime;
pub mod matches;
pub mod recording_check;
pub mod ytdlp;

use std::sync::atomic::{AtomicBool, Ordering};

/// Ends soon after the user cancels, whatever the other side of a `select!` is waiting for.
pub(crate) async fn cancelled(flag: &AtomicBool) {
    while !flag.load(Ordering::Relaxed) {
        tokio::time::sleep(std::time::Duration::from_millis(150)).await;
    }
}

/// The address when it is a web address. yt-dlp must never get anything else from outside: a text that starts
/// with `-` would be read as one of its options.
pub(crate) fn web_url(raw: &str) -> Result<&str, String> {
    let link = raw.trim();
    let is_web = !link.starts_with('-') && url::Url::parse(link).is_ok_and(|u| matches!(u.scheme(), "http" | "https") && u.has_host());
    if is_web { Ok(link) } else { Err("Only links that start with http:// or https:// are supported.".into()) }
}

/// A path for yt-dlp's `-o` and `outtmpl`, which are templates: a plain `%` has to be doubled.
pub(crate) fn output_template(path: &std::path::Path) -> String {
    path.to_string_lossy().replace('%', "%%")
}

/// The whole answer of a server, or an error as soon as it is larger than `max` bytes.
pub(crate) async fn read_body(mut answer: reqwest::Response, max: usize) -> Result<Vec<u8>, String> {
    const TOO_LARGE: &str = "The server sent much more than expected";
    if answer.content_length().is_some_and(|length| length > max as u64) {
        return Err(TOO_LARGE.into());
    }
    let mut body = Vec::new();
    while let Some(chunk) = answer.chunk().await.map_err(|e| format!("Network error: {e}"))? {
        if body.len() + chunk.len() > max {
            return Err(TOO_LARGE.into());
        }
        body.extend_from_slice(&chunk);
    }
    Ok(body)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    #[test]
    fn only_web_addresses_reach_ytdlp() {
        for link in ["https://youtu.be/dQw4w9WgXcQ", "http://a.example/x?y=-1", " HTTPS://A.example/ "] {
            assert_eq!(web_url(link), Ok(link.trim()));
        }
        for text in [
            "", "-", "--config-locations=C:\\x", "--batch-file=https://a.example/", "-ohttps://a.example/", " --exec=calc",
            "file:///C:/a.mp3", "ytsearch:abc", "javascript:alert(1)", "ftp://a.example/", "C:\\a.mp3", "youtube.com/watch", "https://",
        ] {
            assert!(web_url(text).is_err(), "{text}");
        }
    }

    #[test]
    fn a_percent_sign_in_a_path_is_no_template() {
        assert_eq!(output_template(std::path::Path::new("C:/100% %(title)s/a%%.raw")), "C:/100%% %%(title)s/a%%%%.raw");
        assert_eq!(output_template(std::path::Path::new("C:/plain/a.raw")), "C:/plain/a.raw");
    }

    #[tokio::test]
    async fn a_huge_answer_is_not_taken_into_memory() {
        let base = checksum::serve_for_test(vec![("a", vec![1; 1000])]).await;
        let get = || async { reqwest::get(format!("{base}/a")).await.unwrap() };
        assert_eq!(read_body(get().await, 1000).await.unwrap().len(), 1000);
        assert!(read_body(get().await, 999).await.is_err());

        // A server that does not tell the length and never stops
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move {
            let (mut stream, _) = listener.accept().await.unwrap();
            let _ = stream.read(&mut [0; 1024]).await;
            let _ = stream.write_all(b"HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n").await;
            while stream.write_all(&[0; 4096]).await.is_ok() {}
        });
        let endless = read_body(reqwest::get(url).await.unwrap(), 100_000);
        assert!(tokio::time::timeout(std::time::Duration::from_secs(10), endless).await.unwrap().is_err());
    }
}
