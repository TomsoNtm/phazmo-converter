//! Small covers over plain HTTP on 127.0.0.1. WebView2 sends every request of a custom scheme such as
//! `phazmo-media` through the UI thread, which costs too much while the library scrolls; these skip it.
//!
//! `http://127.0.0.1:<port>/t/<token>/cover?path=<encodeURIComponent(path)>&v=<mtimeMs>-<size>`, with `&s=128` for the small size
//!
//! The browser keeps a cover for good, so `v` has to change with the file. The token is new on every start and
//! keeps other programs and web pages out.

use crate::local_media::{allowed_origin, thumbnail_for, KEEP_FOREVER};
use http_body_util::Full;
use hyper::{
    body::{Bytes, Incoming},
    header, Method, Request, Response, StatusCode,
};
use hyper_util::rt::TokioIo;
use std::convert::Infallible;
use std::sync::Arc;
use std::time::Duration;

/// `http://127.0.0.1:<port>/t/<token>`, or why the server does not run.
pub struct ThumbServer(Result<String, String>);

/// Start of the address of every thumbnail; add `/cover?path=...&v=...`.
#[tauri::command]
pub fn get_thumb_server_url(server: tauri::State<'_, ThumbServer>) -> Result<String, String> {
    server.0.clone()
}

/// The port is open when this returns, so the page can ask for the address at once.
pub fn start() -> ThumbServer {
    ThumbServer(listen().map_err(|e| format!("The cover server could not start: {e}")))
}

fn listen() -> std::io::Result<String> {
    let listener = std::net::TcpListener::bind("127.0.0.1:0")?;
    listener.set_nonblocking(true)?;
    let port = listener.local_addr()?.port();
    let token = uuid::Uuid::new_v4().simple().to_string();
    let url = format!("http://127.0.0.1:{port}/t/{token}");
    let cover_path: Arc<str> = format!("/t/{token}/cover").into();
    tauri::async_runtime::spawn(async move {
        match tokio::net::TcpListener::from_std(listener) {
            Ok(listener) => serve(listener, cover_path).await,
            Err(e) => eprintln!("[Thumbs] {e}"),
        }
    });
    Ok(url)
}

async fn serve(listener: tokio::net::TcpListener, cover_path: Arc<str>) {
    loop {
        let Ok((stream, _)) = listener.accept().await else {
            // Out of sockets; trying again at once would only burn the CPU
            tokio::time::sleep(Duration::from_millis(50)).await;
            continue;
        };
        let _ = stream.set_nodelay(true);
        let cover_path = cover_path.clone();
        tokio::spawn(async move {
            let answer = hyper::service::service_fn(move |request| respond(request, cover_path.clone()));
            // Fails when the browser drops the connection, which is fine
            let _ = hyper::server::conn::http1::Builder::new().serve_connection(TokioIo::new(stream), answer).await;
        });
    }
}

async fn respond(request: Request<Incoming>, cover_path: Arc<str>) -> Result<Response<Full<Bytes>>, Infallible> {
    let origin = request.headers().get(header::ORIGIN).map(|v| v.to_str().unwrap_or(""));
    let Some(origin) = allowed_origin(origin, tauri::is_dev()) else {
        let mut refused = Response::new(Full::default());
        *refused.status_mut() = StatusCode::FORBIDDEN;
        return Ok(refused);
    };
    let result = if request.uri().path() != &*cover_path {
        Err(StatusCode::FORBIDDEN)
    } else if request.method() != Method::GET && request.method() != Method::HEAD {
        Err(StatusCode::METHOD_NOT_ALLOWED)
    } else {
        let query = request.uri().query().unwrap_or("").to_string();
        tokio::task::spawn_blocking(move || thumbnail_for(&query))
            .await
            .unwrap_or(Err(StatusCode::INTERNAL_SERVER_ERROR))
    };
    let response = Response::builder().header(header::ACCESS_CONTROL_ALLOW_ORIGIN, origin).header(header::CONNECTION, "keep-alive");
    let response = match result {
        Ok(jpeg) => response
            .header(header::CONTENT_TYPE, "image/jpeg")
            .header(header::CACHE_CONTROL, KEEP_FOREVER)
            .body(Full::from(jpeg)),
        Err(status) => response.status(status).header(header::CACHE_CONTROL, "no-store").body(Full::default()),
    };
    Ok(response.expect("static headers are always valid"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;
    use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
    use tokio::net::TcpStream;

    /// Sends one request on an open connection and reads the status, the headers in lower case and the body.
    async fn get(connection: &mut BufReader<TcpStream>, target: &str) -> (u16, String, Vec<u8>) {
        get_from(connection, target, "").await
    }

    async fn get_from(connection: &mut BufReader<TcpStream>, target: &str, headers: &str) -> (u16, String, Vec<u8>) {
        let request = format!("GET {target} HTTP/1.1\r\nHost: 127.0.0.1\r\n{headers}\r\n");
        connection.get_mut().write_all(request.as_bytes()).await.unwrap();
        let mut head = String::new();
        while !head.ends_with("\r\n\r\n") {
            assert_ne!(connection.read_line(&mut head).await.unwrap(), 0, "the connection was closed");
        }
        let head = head.to_lowercase();
        let length = head.lines().find_map(|l| l.strip_prefix("content-length: ")).unwrap().parse().unwrap();
        let mut body = vec![0; length];
        connection.read_exact(&mut body).await.unwrap();
        (head.split(' ').nth(1).unwrap().parse().unwrap(), head, body)
    }

    async fn connect() -> (BufReader<TcpStream>, String) {
        let url = start().0.unwrap();
        let (address, base) = url.strip_prefix("http://").unwrap().split_once('/').unwrap();
        (BufReader::new(TcpStream::connect(address).await.unwrap()), format!("/{base}"))
    }

    fn cover_of(base: &str, path: &Path) -> String {
        let query: String = url::form_urlencoded::Serializer::new(String::new()).append_pair("path", &path.to_string_lossy()).finish();
        format!("{base}/cover?{query}&v=1")
    }

    #[tokio::test]
    async fn only_covers_with_the_token_are_served() {
        let (mut connection, base) = connect().await;
        assert_eq!(base.strip_prefix("/t/").unwrap().len(), 32);
        let dir = tempfile::tempdir().unwrap();
        let text = dir.path().join("secret.txt");
        std::fs::write(&text, b"x").unwrap();
        let wrong = format!("/t/{}", "0".repeat(32));
        for (target, status) in [
            (cover_of(&wrong, &text), 403),
            ("/".to_string(), 403),
            (cover_of(&base, &text), 403),
            (cover_of(&base, &dir.path().join("missing.mp3")), 404),
            (format!("{base}/cover"), 404),
        ] {
            let (got, head, body) = get(&mut connection, &target).await;
            assert_eq!((got, body.len()), (status, 0), "{target}");
            assert!(head.contains("cache-control: no-store\r\n"));
        }
    }

    #[tokio::test]
    async fn one_connection_serves_many_covers() {
        use crate::downloader::metadata::{edit_tags, tests::small_jpeg, TagEdit};
        let dir = tempfile::tempdir().unwrap();
        let song = dir.path().join("Zażółć a+b & c.wav");
        std::fs::write(&song, silent_wav()).unwrap();
        edit_tags(&song, &TagEdit { cover: Some(small_jpeg(9)), ..Default::default() }).unwrap();

        let (mut connection, base) = connect().await;
        for _ in 0..3 {
            let (status, head, body) = get(&mut connection, &cover_of(&base, &song)).await;
            assert_eq!(status, 200);
            for header in [
                "content-type: image/jpeg",
                "cache-control: public, max-age=31536000, immutable",
                "connection: keep-alive",
                &format!("access-control-allow-origin: {}", allowed_origin(None, tauri::is_dev()).unwrap()),
            ] {
                assert!(head.contains(&format!("{header}\r\n")), "{header} in {head}");
            }
            assert!(body.starts_with(&[0xff, 0xd8]));
        }
        let app = "Origin: http://tauri.localhost\r\n";
        let (status, head, _) = get_from(&mut connection, &cover_of(&base, &song), app).await;
        assert!(status == 200 && head.contains("access-control-allow-origin: http://tauri.localhost\r\n"));
        for foreign in ["https://evil.example", "null", "http://tauri.localhost.evil.example"] {
            let (status, head, body) = get_from(&mut connection, &cover_of(&base, &song), &format!("Origin: {foreign}\r\n")).await;
            assert_eq!((status, body.len(), head.contains("access-control")), (403, 0, false), "{foreign}");
        }
    }

    /// Needs no FFmpeg, so the test always runs.
    fn silent_wav() -> Vec<u8> {
        let samples = [0u8; 1600];
        let mut wav = b"RIFF".to_vec();
        wav.extend((36 + samples.len() as u32).to_le_bytes());
        wav.extend(b"WAVEfmt \x10\0\0\0\x01\0\x01\0");
        wav.extend(8000u32.to_le_bytes());
        wav.extend(16000u32.to_le_bytes());
        wav.extend(b"\x02\0\x10\0data");
        wav.extend((samples.len() as u32).to_le_bytes());
        wav.extend(samples);
        wav
    }
}
