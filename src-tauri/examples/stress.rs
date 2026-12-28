//! Headless playlist stress test with the real download engine:
//! `cargo run --release --example stress -- <url> <out_dir> [format] [skip] [take] [concurrency]`
//! Every finished file is checked and deleted at once, so even a huge playlist needs little disk space.
//! Set `PHAZMO_DATA_DIR` to keep the user's own archive and log untouched.

use sounddrop_lib::downloader::engine::run_download_batch;
use sounddrop_lib::models::{AudioFormat, DownloadBatchRequest, DownloadTrackRequest};
use sounddrop_lib::soundcloud::api::SoundCloudClient;
use sounddrop_lib::storage::dedup::DuplicateArchive;
use sounddrop_lib::universal::{daemon::WarmYtDlpDaemon, ytdlp::resolve_universal};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering::Relaxed};
use std::sync::{Arc, Mutex};
use std::time::Instant;

/// Decodes the header and the last seconds, so a truncated file does not count as a success.
fn is_playable(path: &str, expected_ms: u64) -> Result<(), String> {
    use lofty::file::AudioFile;
    let tagged = lofty::read_from_path(path).map_err(|e| e.to_string())?;
    let got = tagged.properties().duration().as_millis() as u64;
    if got + 15_000 < expected_ms || got < 1000 {
        return Err(format!("short: {} ms instead of {} ms", got, expected_ms));
    }
    Ok(())
}

#[tokio::main]
async fn main() {
    if std::env::var_os("PHAZMO_DATA_DIR").is_none() {
        eprintln!("Set PHAZMO_DATA_DIR first: this test would write to the real download archive.");
        std::process::exit(2);
    }
    let args: Vec<String> = std::env::args().skip(1).collect();
    let arg = |i: usize, default: &str| args.get(i).cloned().unwrap_or_else(|| default.to_string());
    let (url, out_dir) = (arg(0, ""), arg(1, ""));
    let format: AudioFormat = serde_json::from_value(serde_json::json!(arg(2, "mp3"))).expect("format");
    let (skip, take): (usize, usize) = (arg(3, "0").parse().unwrap(), arg(4, "100000").parse().unwrap());

    let sc = Arc::new(SoundCloudClient::new(None, String::new()));
    let resolving = Instant::now();
    let list = resolve_universal(&sc.http, &url, true).await.expect("resolve");
    println!("resolved {} tracks in {:.1}s", list.tracks.len(), resolving.elapsed().as_secs_f32());

    let tracks: Vec<DownloadTrackRequest> = list
        .tracks
        .into_iter()
        .skip(skip)
        .take(take)
        .enumerate()
        .map(|(i, track)| DownloadTrackRequest {
            job_id: Some(format!("{}", skip + i)),
            track,
            custom_filename: None,
            trim_start_sec: None,
            trim_end_sec: None,
            fade_in_sec: None,
            fade_out_sec: None,
        })
        .collect();
    let total = tracks.len();
    let durations: Vec<u64> = tracks.iter().map(|t| t.track.duration_ms as u64).collect();
    let cancel_flags = tracks.iter().map(|_| Arc::new(AtomicBool::new(false))).collect();
    let req: DownloadBatchRequest = serde_json::from_value(serde_json::json!({
        "playlistTitle": null, "tracks": tracks, "outputDir": out_dir, "format": format, "quality": "320",
        "embedArtwork": true, "embedMetadata": true, "createPlaylistSubfolder": false,
        "concurrency": arg(5, "3").parse::<usize>().unwrap(), "encodingSpeed": "turbo",
    }))
    .expect("request");

    // The app does this at launch: guest session, embedded Python worker and QuickJS
    let daemon = Arc::new(WarmYtDlpDaemon::new());
    daemon.clone().ensure_ready_background(sc.http.clone()).await;

    let start = Instant::now();
    let (ok, bytes) = (AtomicUsize::new(0), AtomicU64::new(0));
    let failed = Arc::new(Mutex::new(Vec::<String>::new()));
    let failed_c = failed.clone();
    let res = run_download_batch(
        sc,
        daemon,
        Arc::new(tokio::sync::RwLock::new(DuplicateArchive::default())),
        Arc::new(sounddrop_lib::downloader::control::QueueControl::default()),
        cancel_flags,
        req,
        move |ev| {
            let problem = match (ev.stage.as_str(), &ev.output_path) {
                ("done", Some(path)) => {
                    let size = std::fs::metadata(path).map(|m| m.len()).unwrap_or(0);
                    let checked = is_playable(path, durations[ev.job_id.parse::<usize>().unwrap() - skip]);
                    let _ = std::fs::remove_file(path);
                    let sum = bytes.fetch_add(size, Relaxed) + size;
                    let n = ok.fetch_add(1, Relaxed) + 1;
                    if n % 25 == 0 || n == total {
                        println!("{:7.1}s  {}/{}  {:.2} GB", start.elapsed().as_secs_f32(), n, total, sum as f64 / 1e9);
                    }
                    checked.err()
                }
                ("error", _) => ev.error.clone(),
                _ => None,
            };
            if let Some(problem) = problem {
                let line = format!("#{} {} - {}: {}", ev.job_id, ev.artist, ev.title, problem);
                println!("PROBLEM {}", line);
                failed_c.lock().unwrap().push(line);
            }
        },
    )
    .await;
    let failed = failed.lock().unwrap();
    println!("finished in {:.1} min, {} problems, result {:?}", start.elapsed().as_secs_f32() / 60.0, failed.len(), res);
}
