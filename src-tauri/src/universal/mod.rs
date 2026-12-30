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
