//! SHA-256 checks for the tools Phazmo downloads and runs. A file that does not match is never saved
//! under its final name, so the version that worked before stays in place.

use reqwest::{Client, Response};
use sha2::{Digest, Sha256};
use std::path::Path;

pub const YTDLP_RELEASE: &str = "https://github.com/yt-dlp/yt-dlp/releases/latest/download";
const YTDLP_SUMS: &str = "SHA2-256SUMS";

pub fn hex(digest: &[u8]) -> String {
    digest.iter().map(|b| format!("{:02x}", b)).collect()
}

pub fn sha256_hex(bytes: &[u8]) -> String {
    hex(&Sha256::digest(bytes))
}

pub async fn get(http: &Client, url: &str) -> Result<Response, String> {
    http.get(url)
        .header("User-Agent", concat!("Phazmo/", env!("CARGO_PKG_VERSION")))
        .send()
        .await
        .and_then(Response::error_for_status)
        .map_err(|e| format!("Network error: {}", e))
}

/// The hash of `file` in a published list ("<hash>  <file>" lines) or in a file with one bare hash.
fn find_sum(list: &str, file: &str) -> Option<String> {
    let is_hash = |s: &str| s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit());
    let bare = Some(list.trim()).filter(|s| is_hash(s));
    list.lines()
        .filter_map(|line| line.trim().split_once(char::is_whitespace))
        .find(|(hash, name)| is_hash(hash) && name.trim_start().trim_start_matches('*') == file)
        .map(|(hash, _)| hash)
        .or(bare)
        .map(str::to_ascii_lowercase)
}

pub async fn published_sum(http: &Client, sums_url: &str, file: &str) -> Result<String, String> {
    let list = get(http, sums_url).await?.text().await.map_err(|e| format!("Network error: {}", e))?;
    find_sum(&list, file).ok_or_else(|| format!("No published checksum for {}", file))
}

/// Download a small tool into memory and return it only if its hash is right.
pub async fn download(http: &Client, url: &str, sha256: &str) -> Result<Vec<u8>, String> {
    let bytes = get(http, url).await?.bytes().await.map_err(|e| format!("Network error: {}", e))?;
    if sha256_hex(&bytes) != sha256 {
        return Err("The downloaded file does not match its checksum, so it was not used".into());
    }
    Ok(bytes.into())
}

/// `file` from the latest yt-dlp release, checked against the list published with it.
pub async fn download_ytdlp(http: &Client, release: &str, file: &str) -> Result<Vec<u8>, String> {
    let sum = published_sum(http, &format!("{release}/{YTDLP_SUMS}"), file).await?;
    download(http, &format!("{release}/{file}"), &sum).await
}

/// Put a checked file in place through a temp file, so a failed write leaves the old one alone.
pub async fn replace_file(path: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(dir) = path.parent() {
        tokio::fs::create_dir_all(dir).await.map_err(|e| e.to_string())?;
    }
    let tmp = path.with_extension(format!("{}.tmp", uuid::Uuid::new_v4()));
    let res = match tokio::fs::write(&tmp, bytes).await {
        Ok(()) => tokio::fs::rename(&tmp, path).await,
        Err(e) => Err(e),
    };
    if res.is_err() {
        let _ = tokio::fs::remove_file(&tmp).await;
    }
    res.map_err(|e| e.to_string())
}

/// Serves fixed files on this PC, so tests can hand out a wrong checksum.
#[cfg(test)]
pub async fn serve_for_test(files: Vec<(&'static str, Vec<u8>)>) -> String {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move {
        while let Ok((mut stream, _)) = listener.accept().await {
            let mut head = Vec::new();
            while !head.ends_with(b"\r\n\r\n") {
                let Ok(byte) = stream.read_u8().await else { break };
                head.push(byte);
            }
            let head = String::from_utf8_lossy(&head).into_owned();
            let path = head.split_whitespace().nth(1).unwrap_or("").trim_start_matches('/');
            let (status, body) = match files.iter().find(|(name, _)| *name == path) {
                Some((_, body)) => ("200 OK", body.as_slice()),
                None => ("404 Not Found", &[][..]),
            };
            let head = format!("HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", body.len());
            let _ = stream.write_all(head.as_bytes()).await;
            let _ = stream.write_all(body).await;
        }
    });
    base
}

#[cfg(test)]
mod tests {
    use super::*;

    const ABC: &str = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";

    #[test]
    fn finds_the_exact_file_in_a_published_list() {
        assert_eq!(sha256_hex(b"abc"), ABC);
        let other = "0".repeat(64);
        let list = format!("{other}  yt-dlp\n{}  yt-dlp.exe\n{other} *yt-dlp_x86.exe\n", ABC.to_uppercase());
        assert_eq!(find_sum(&list, "yt-dlp.exe").as_deref(), Some(ABC));
        assert_eq!(find_sum(&list, "yt-dlp_x86.exe"), Some(other));
        assert_eq!(find_sum(&list, "dlp.exe"), None);
        assert_eq!(find_sum(&format!("{ABC}\n"), "ffmpeg.zip").as_deref(), Some(ABC));
        assert_eq!(find_sum("<html>Not found</html>", "ffmpeg.zip"), None);
    }

    #[tokio::test]
    async fn wrong_or_missing_checksum_gives_no_file() {
        let http = Client::new();
        let good = serve_for_test(vec![("SHA2-256SUMS", format!("{ABC}  tool").into()), ("tool", b"abc".to_vec())]).await;
        assert_eq!(download_ytdlp(&http, &good, "tool").await.unwrap(), b"abc");
        let changed = serve_for_test(vec![("SHA2-256SUMS", format!("{ABC}  tool").into()), ("tool", b"abd".to_vec())]).await;
        assert!(download_ytdlp(&http, &changed, "tool").await.unwrap_err().contains("checksum"));
        let renamed = serve_for_test(vec![("tool", b"abc".to_vec())]).await;
        assert!(download_ytdlp(&http, &renamed, "tool").await.is_err());
    }

    /// Checks the real published lists: downloads about 21 MB and 11 MB.
    #[tokio::test]
    #[ignore]
    async fn test_live_ytdlp_matches_published_sums() {
        let http = Client::new();
        for file in ["yt-dlp.exe", "yt-dlp"] {
            assert!(download_ytdlp(&http, YTDLP_RELEASE, file).await.unwrap().len() > 1_000_000);
        }
    }
}
