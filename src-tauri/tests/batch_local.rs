//! The batch engine on local files: no network, own data folder.

use sounddrop_lib::downloader::{control::QueueControl, engine::run_download_batch, ffmpeg::detect_ffmpeg};
use sounddrop_lib::models::{DownloadBatchRequest, DownloadProgressEvent};
use sounddrop_lib::soundcloud::api::SoundCloudClient;
use sounddrop_lib::universal::daemon::WarmYtDlpDaemon;
use lofty::prelude::*;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// A folder with a sine tone of the given length, or `None` without FFmpeg.
async fn setup(seconds: u32) -> Option<(tempfile::TempDir, PathBuf)> {
    static DATA: std::sync::OnceLock<tempfile::TempDir> = std::sync::OnceLock::new();
    let data = DATA.get_or_init(|| tempfile::tempdir().unwrap());
    std::env::set_var("PHAZMO_DATA_DIR", data.path());
    let ffmpeg = detect_ffmpeg().await.path?;
    let dir = tempfile::tempdir().unwrap();
    let input = dir.path().join("input.flac");
    let made = std::process::Command::new(ffmpeg)
        .args(["-v", "error", "-f", "lavfi", "-i", &format!("sine=frequency=440:sample_rate=48000:duration={seconds}")])
        .arg(&input)
        .status();
    made.is_ok_and(|s| s.success()).then_some((dir, input))
}

fn request(input: &Path, out: &Path, names: &[&str]) -> DownloadBatchRequest {
    let tracks: Vec<_> = names
        .iter()
        .map(|name| {
            let stream = serde_json::json!({
                "kind": "original", "protocol": "progressive", "codec": "original", "bitrateKbps": 0,
                "url": format!("local::{}", input.display()), "badge": "", "isOriginalDownload": true,
            });
            serde_json::json!({ "jobId": name, "track": {
                "id": 0, "title": name, "rawTitle": name, "artist": "Artist", "uploader": "Artist", "durationMs": 0,
                "permalinkUrl": input, "sourceUrl": "https://example.com/song", "bestStream": stream, "streams": [], "duplicateStatus": "none", "suggestedFilename": name,
            }})
        })
        .collect();
    serde_json::from_value(serde_json::json!({
        "playlistTitle": null, "tracks": tracks, "outputDir": out, "format": "mp3", "quality": "320", "embedArtwork": true,
        "embedMetadata": true, "createPlaylistSubfolder": false, "concurrency": 3, "encodingSpeed": "turbo",
    }))
    .unwrap()
}

async fn run(req: DownloadBatchRequest, cancel: Vec<Arc<AtomicBool>>, emit: impl Fn(DownloadProgressEvent) + Send + Sync + 'static) {
    run_download_batch(
        Arc::new(SoundCloudClient::new(None, String::new())),
        Arc::new(WarmYtDlpDaemon::new()),
        Default::default(),
        Arc::new(QueueControl::default()),
        cancel,
        req,
        emit,
    )
    .await
    .unwrap();
}

fn files_in(dir: &Path) -> Vec<String> {
    std::fs::read_dir(dir).unwrap().flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect()
}

#[tokio::test(flavor = "multi_thread")]
async fn a_track_that_panics_is_reported_and_leaves_nothing_behind() {
    let Some((dir, input)) = setup(1).await else { return };
    let out = dir.path().join("out");
    let ends = Arc::new(Mutex::new(Vec::new()));
    let seen = ends.clone();
    run(request(&input, &out, &["Good", "Bad"]), vec![], move |ev| {
        assert!(ev.stage != "tagging" || ev.job_id != "Bad", "a bug in one track");
        if ["done", "error", "cancelled"].contains(&ev.stage.as_str()) {
            seen.lock().unwrap().push((ev.job_id, ev.stage));
        }
    })
    .await;
    let mut ends = ends.lock().unwrap().clone();
    ends.sort();
    assert_eq!(ends, [("Bad".to_string(), "error".to_string()), ("Good".into(), "done".into())]);
    assert_eq!(files_in(&out), ["Good.mp3"]);
    // The comment names the page of the song, never the path on this computer
    let comment = lofty::read_from_path(out.join("Good.mp3")).unwrap();
    let comment = comment.primary_tag().unwrap().comment().unwrap().into_owned();
    assert_eq!(comment, "https://example.com/song");
}

/// Conversion and beat detection take their processor slots one after the other, also when all tracks want both.
#[tokio::test(flavor = "multi_thread")]
async fn wav_files_with_markers_do_not_block_each_other() {
    let Some((dir, input)) = setup(8).await else { return };
    let out = dir.path().join("out");
    let names = ["A", "B", "C", "D", "E", "F", "G", "H"];
    let mut req = request(&input, &out, &names);
    (req.format, req.embed_wav_markers, req.encoding_speed) =
        (sounddrop_lib::models::AudioFormat::Wav, true, sounddrop_lib::models::EncodingSpeed::Eco);
    let done = Arc::new(Mutex::new(0));
    let count = done.clone();
    let batch = run(req, vec![], move |ev| {
        assert_ne!(ev.stage, "error", "{:?}", ev.error);
        *count.lock().unwrap() += usize::from(ev.stage == "done");
    });
    tokio::time::timeout(Duration::from_secs(60), batch).await.expect("nobody waits forever");
    assert_eq!((*done.lock().unwrap(), files_in(&out).len()), (names.len(), names.len()));
}

#[tokio::test(flavor = "multi_thread")]
async fn cancel_stops_a_running_conversion_at_once() {
    let Some((dir, input)) = setup(1800).await else { return };
    let out = dir.path().join("out");
    let cancel = Arc::new(AtomicBool::new(false));
    let cancelled_at = Arc::new(Mutex::new(None));
    let (flag, at) = (cancel.clone(), cancelled_at.clone());
    run(request(&input, &out, &["Long"]), vec![cancel], move |ev| {
        if ev.stage == "converting" {
            let (flag, at) = (flag.clone(), at.clone());
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_millis(500));
                *at.lock().unwrap() = Some(Instant::now());
                flag.store(true, Ordering::Relaxed);
            });
        }
    })
    .await;
    let waited = cancelled_at.lock().unwrap().expect("the conversion started").elapsed();
    assert!(waited < Duration::from_secs(2), "{waited:?}");
    // Windows frees the file of a stopped FFmpeg a moment later
    std::thread::sleep(Duration::from_millis(700));
    assert!(files_in(&out).is_empty(), "{:?}", files_in(&out));
}
