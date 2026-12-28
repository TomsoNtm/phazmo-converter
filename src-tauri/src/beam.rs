use serde::Serialize;
use std::net::UdpSocket;
use std::path::PathBuf;
use std::sync::Arc;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::TcpListener;
use tokio::sync::{watch, Mutex};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BeamSessionInfo {
    pub url: String,
    pub manifest_url: String,
    pub pin: String,
    pub track_count: usize,
    pub qr_svg: String,
}

#[derive(Clone)]
struct BeamFile {
    filename: String,
    path: PathBuf,
    size_bytes: u64,
}

pub struct BeamServerState {
    shutdown_tx: Mutex<Option<watch::Sender<bool>>>,
}

impl BeamServerState {
    pub fn new() -> Self {
        Self {
            shutdown_tx: Mutex::new(None),
        }
    }

    pub async fn stop(&self) {
        if let Some(tx) = self.shutdown_tx.lock().await.take() {
            let _ = tx.send(true);
        }
    }

    pub async fn start(&self, paths: Vec<String>) -> Result<BeamSessionInfo, String> {
        self.stop().await;

        let mut files = Vec::new();
        for raw in paths {
            let p = PathBuf::from(&raw);
            if let Ok(meta) = std::fs::metadata(&p) {
                if meta.is_file() {
                    let fname = p
                        .file_name()
                        .and_then(|n| n.to_str())
                        .unwrap_or("track.mp3")
                        .to_string();
                    files.push(BeamFile {
                        filename: fname,
                        path: p,
                        size_bytes: meta.len(),
                    });
                }
            }
        }
        if files.is_empty() {
            return Err("No valid audio files to beam.".into());
        }

        let ip = detect_local_lan_ip().unwrap_or_else(|| "127.0.0.1".to_string());
        let listener = TcpListener::bind("0.0.0.0:0")
            .await
            .map_err(|e| format!("Failed to start Beam LAN server: {}", e))?;
        let port = listener.local_addr().map_err(|e| e.to_string())?.port();
        let pin = format!("{:06}", (uuid::Uuid::new_v4().as_u128() % 900_000) + 100_000);

        let url = format!("http://{}:{}/?token={}", ip, port, pin);
        let manifest_url = format!("http://{}:{}/api/manifest?token={}", ip, port, pin);
        let qr_svg = qrcode::QrCode::new(url.as_bytes())
            .map(|code| {
                code.render::<qrcode::render::svg::Color>()
                    .min_dimensions(200, 200)
                    .dark_color(qrcode::render::svg::Color("#f4f2ef"))
                    .light_color(qrcode::render::svg::Color("#121116"))
                    .build()
            })
            .unwrap_or_default();

        let (tx, mut rx) = watch::channel(false);
        *self.shutdown_tx.lock().await = Some(tx);

        let files_arc = Arc::new(files);
        let pin_arc = Arc::new(pin.clone());
        let track_count = files_arc.len();

        tokio::spawn(async move {
            loop {
                tokio::select! {
                    _ = rx.changed() => {
                        if *rx.borrow() {
                            break;
                        }
                    }
                    accept_res = listener.accept() => {
                        let Ok((stream, _)) = accept_res else { continue };
                        let files_c = files_arc.clone();
                        let pin_c = pin_arc.clone();
                        tokio::spawn(async move {
                            let _ = handle_beam_conn(stream, files_c, pin_c).await;
                        });
                    }
                }
            }
        });

        Ok(BeamSessionInfo {
            url,
            manifest_url,
            pin,
            track_count,
            qr_svg,
        })
    }
}

fn detect_local_lan_ip() -> Option<String> {
    let sock = UdpSocket::bind("0.0.0.0:0").ok()?;
    sock.connect("8.8.8.8:80").ok()?;
    let addr = sock.local_addr().ok()?;
    Some(addr.ip().to_string())
}

fn html_escape(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

async fn handle_beam_conn(
    mut stream: tokio::net::TcpStream,
    files: Arc<Vec<BeamFile>>,
    pin: Arc<String>,
) -> Result<(), std::io::Error> {
    let mut reader = BufReader::new(&mut stream);
    let mut req_line = String::new();
    let head_ok = tokio::time::timeout(std::time::Duration::from_secs(5), async {
        if reader.read_line(&mut req_line).await? == 0 {
            return Ok::<bool, std::io::Error>(false);
        }
        for _ in 0..64 {
            let mut h = String::new();
            let n = reader.read_line(&mut h).await?;
            if n == 0 || h == "\r\n" || h == "\n" {
                break;
            }
        }
        Ok(true)
    })
    .await;
    if !matches!(head_ok, Ok(Ok(true))) {
        return Ok(());
    }
    let path_and_query = req_line.split_whitespace().nth(1).unwrap_or("/");
    let (path, query) = path_and_query.split_once('?').unwrap_or((path_and_query, ""));
    let token_ok = query
        .split('&')
        .any(|kv| kv == format!("token={}", pin.as_str()));

    if !token_ok {
        let body = "Unauthorized (invalid Beam PIN)";
        let resp = format!(
            "HTTP/1.1 403 Forbidden\r\nContent-Type: text/plain\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            body.len(),
            body
        );
        stream.write_all(resp.as_bytes()).await?;
        return Ok(());
    }

    if path == "/api/manifest" {
        let items: Vec<serde_json::Value> = files
            .iter()
            .enumerate()
            .map(|(i, f)| {
                serde_json::json!({
                    "id": i,
                    "filename": f.filename,
                    "sizeBytes": f.size_bytes,
                    "downloadPath": format!("/file/{}?token={}", i, pin.as_str()),
                })
            })
            .collect();
        let body = serde_json::json!({
            "app": "Phazmo Beam",
            "count": files.len(),
            "files": items,
        })
        .to_string();
        let resp = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: application/json; charset=utf-8\r\nAccess-Control-Allow-Origin: *\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            body.len(),
            body
        );
        stream.write_all(resp.as_bytes()).await?;
        return Ok(());
    }

    if let Some(id_str) = path.strip_prefix("/file/") {
        if let Ok(idx) = id_str.parse::<usize>() {
            if let Some(f) = files.get(idx) {
                if let Ok(mut file) = tokio::fs::File::open(&f.path).await {
                    let live_size = file.metadata().await.map(|m| m.len()).unwrap_or(f.size_bytes);
                    let safe_name: String = f
                        .filename
                        .chars()
                        .filter(|c| !matches!(c, '\r' | '\n' | '\0'))
                        .map(|c| if c == '"' { '\'' } else { c })
                        .collect();
                    let header = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\nContent-Disposition: attachment; filename=\"{}\"\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                        safe_name, live_size
                    );
                    stream.write_all(header.as_bytes()).await?;
                    let _ = tokio::io::copy(&mut file, &mut stream).await;
                    let _ = stream.flush().await;
                    return Ok(());
                }
            }
        }
        let body = "File not found";
        let resp = format!(
            "HTTP/1.1 404 Not Found\r\nContent-Type: text/plain\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            body.len(),
            body
        );
        stream.write_all(resp.as_bytes()).await?;
        return Ok(());
    }

    // Default "/" mobile web page (works on Android, iPhone, iPad, any Wi-Fi device!)
    let mut rows = String::new();
    for (i, f) in files.iter().enumerate() {
        let mb = f.size_bytes as f64 / 1_048_576.0;
        rows.push_str(&format!(
            "<a class='row' href='/file/{}?token={}' download><span class='name'>{}</span><span class='sz'>{:.1} MB ↓</span></a>",
            i,
            pin.as_str(),
            html_escape(&f.filename),
            mb
        ));
    }
    let html = format!(
        r#"<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Phazmo Beam</title><style>body{{margin:0;background:#0d0c10;color:#f4f2ef;font-family:system-ui,-apple-system,sans-serif;padding:20px;}}h1{{font-size:20px;margin:0 0 6px;color:#e78a53;}}p{{margin:0 0 18px;color:#9a96a0;font-size:13px;}}.row{{display:flex;justify-content:space-between;align-items:center;gap:12px;padding:13px 14px;margin-bottom:8px;border-radius:12px;background:#16151c;border:1px solid rgba(255,255,255,.08);color:#f4f2ef;text-decoration:none;}}.row:active{{background:#221d1a;border-color:#e78a53;}}.name{{font-size:14px;font-weight:600;word-break:break-word;}}.sz{{font-family:monospace;font-size:12px;color:#e78a53;white-space:nowrap;}}</style></head><body><h1>Phazmo Beam</h1><p>{} tracks ready over local Wi-Fi — tap any track to save.</p>{}</body></html>"#,
        files.len(),
        rows
    );
    let resp = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
        html.len(),
        html
    );
    stream.write_all(resp.as_bytes()).await?;
    Ok(())
}
