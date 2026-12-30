//! Measuring BPM and key of saved files, and correcting them by hand.

use crate::batch_tags::FileResult;
use crate::downloader::analysis::{analyze_track_musical, TrackMusicalAnalysis};
use crate::downloader::ffmpeg::detect_ffmpeg;
use crate::downloader::metadata::{edit_tags, lock_tags, read_existing_tags, TagEdit};
use crate::downloader::musical_key::MusicalKey;
use crate::models::LibraryTrack;
use crate::AppState;
use futures_util::StreamExt;
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use tauri::{AppHandle, Emitter, State};

const BPM_LIMITS: std::ops::RangeInclusive<f64> = 20.0..=400.0;

/// Measure a file and write only its BPM and key tags.
pub async fn analyze_and_tag(ffmpeg: &str, path: &Path) -> Result<TrackMusicalAnalysis, String> {
    let found = analyze_track_musical(ffmpeg, path).await?;
    let edit = TagEdit {
        bpm: Some(found.bpm).filter(|b| *b > 0.0),
        initial_key: MusicalKey::parse(&found.key).map(MusicalKey::tag_text),
        ..Default::default()
    };
    write(path, edit).await.map_err(|e| format!("Analyzed, but saving the tags failed: {e}"))?;
    Ok(found)
}

async fn write(path: &Path, edit: TagEdit) -> Result<(), String> {
    let path = path.to_path_buf();
    tokio::task::spawn_blocking(move || edit_tags(&path, &edit).map_err(|e| e.to_string())).await.map_err(|e| e.to_string())?
}

/// Every cancel makes older analyses stop.
static CANCELS: AtomicU64 = AtomicU64::new(0);
/// One list at a time; a second one waits.
static RUNNING: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AnalyzeProgress {
    pub done: usize,
    pub total: usize,
    pub failed: usize,
    /// The file that was just finished
    pub path: String,
    pub bpm: Option<f64>,
    pub key: Option<String>,
    pub camelot: Option<String>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AnalyzeReport {
    pub analyzed: usize,
    /// Files that already had both BPM and key
    pub skipped: usize,
    pub failed: usize,
    pub cancelled: bool,
    pub first_error: Option<String>,
}

async fn analyze_list(
    ffmpeg: &str,
    paths: Vec<String>,
    skip_tagged: bool,
    started: u64,
    progress: impl Fn(&AnalyzeProgress),
) -> AnalyzeReport {
    let cancelled = || CANCELS.load(Ordering::Relaxed) != started;
    let total = paths.len();
    let mut report = AnalyzeReport::default();
    let mut work = futures_util::stream::iter(paths)
        .take_while(|_| std::future::ready(!cancelled()))
        .map(|path| async move {
            if skip_tagged {
                let file = PathBuf::from(&path);
                let tagged = tokio::task::spawn_blocking(move || {
                    let track = read_existing_tags(&file).track;
                    track.bpm.is_some() && track.initial_key.is_some()
                });
                if tagged.await.unwrap_or(false) {
                    return (path, Ok(None));
                }
            }
            let result = tokio::select! {
                res = analyze_and_tag(ffmpeg, Path::new(&path)) => res.map(Some),
                // Dropping the analysis also stops its FFmpeg
                _ = async { while !cancelled() { tokio::time::sleep(std::time::Duration::from_millis(200)).await } } => {
                    Err(String::new())
                }
            };
            (path, result)
        })
        .buffer_unordered(2);
    let mut done = 0;
    while let Some((path, result)) = work.next().await {
        if cancelled() && result.is_err() {
            continue;
        }
        done += 1;
        let mut event = AnalyzeProgress { done, total, path, ..Default::default() };
        match result {
            Ok(Some(found)) => {
                report.analyzed += 1;
                event.bpm = Some(found.bpm).filter(|b| *b > 0.0);
                (event.key, event.camelot) = (Some(found.key), Some(found.camelot));
            }
            Ok(None) => report.skipped += 1,
            Err(e) => {
                report.failed += 1;
                report.first_error.get_or_insert_with(|| e.clone());
                event.error = Some(e);
            }
        }
        event.failed = report.failed;
        progress(&event);
    }
    report.cancelled = cancelled() && done < total;
    report
}

/// Measure a list of files, two at a time and with low priority. Sends `analyze-progress` after
/// every file. Files that already have BPM and key are skipped unless `force` is set.
#[tauri::command]
pub async fn analyze_files(
    app: AppHandle,
    state: State<'_, AppState>,
    paths: Vec<String>,
    force: Option<bool>,
) -> Result<AnalyzeReport, String> {
    let started = CANCELS.load(Ordering::Relaxed);
    let _turn = RUNNING.lock().await;
    let ffmpeg = detect_ffmpeg().await.path.ok_or("FFmpeg not installed.")?;
    let report = analyze_list(&ffmpeg, paths.clone(), !force.unwrap_or(false), started, |event| {
        let _ = app.emit("analyze-progress", event);
    })
    .await;
    state.forget_library_entries(&paths).await;
    Ok(report)
}

#[tauri::command]
pub fn cancel_analyze_files() {
    CANCELS.fetch_add(1, Ordering::Relaxed);
}

/// Write BPM and/or key and leave all other tags alone. `None` keeps a value, 0 or an empty text
/// removes it. The key may be written in any notation.
#[tauri::command]
pub async fn set_bpm_key(
    state: State<'_, AppState>,
    path: String,
    bpm: Option<f64>,
    key: Option<String>,
) -> Result<LibraryTrack, String> {
    write(Path::new(&path), manual_edit(bpm, key.as_deref())?).await?;
    state.forget_library_entries(std::slice::from_ref(&path)).await;
    crate::get_library_track(path).await
}

fn manual_edit(bpm: Option<f64>, key: Option<&str>) -> Result<TagEdit, String> {
    if bpm.is_some_and(|b| b != 0.0 && !BPM_LIMITS.contains(&b)) {
        return Err("BPM has to be between 20 and 400.".into());
    }
    let initial_key = match key.map(str::trim) {
        None => None,
        Some("") => Some(String::new()),
        Some(text) => {
            let key = MusicalKey::parse(text).ok_or_else(|| format!("Unknown key: {text}. Write it like Am, F#m or 8A."))?;
            Some(key.tag_text())
        }
    };
    Ok(TagEdit { bpm, initial_key, ..Default::default() })
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScaledBpm {
    #[serde(flatten)]
    pub result: FileResult,
    pub bpm: Option<f64>,
}

/// Multiply the BPM of each file, for example by 2 or 0.5. Files without BPM are skipped.
#[tauri::command]
pub async fn scale_bpm(state: State<'_, AppState>, paths: Vec<String>, factor: f64) -> Result<Vec<ScaledBpm>, String> {
    if !(0.25..=4.0).contains(&factor) {
        return Err("Wrong BPM factor.".into());
    }
    let list = paths.clone();
    let results = tokio::task::spawn_blocking(move || list.iter().map(|p| scale_file(p, factor)).collect())
        .await
        .map_err(|e| e.to_string())?;
    state.forget_library_entries(&paths).await;
    Ok(results)
}

fn scale_file(path: &str, factor: f64) -> ScaledBpm {
    let tags = lock_tags(Path::new(path));
    let now = read_existing_tags(Path::new(path)).track.bpm;
    let skipped = |reason: &str| ScaledBpm { result: FileResult::new(path, "skipped", Some(reason.into())), bpm: now };
    let Some(bpm) = now.map(|b| b * factor) else { return skipped("The file has no BPM.") };
    if !BPM_LIMITS.contains(&bpm) {
        return skipped("BPM has to be between 20 and 400.");
    }
    let result = tags.edit(&TagEdit { bpm: Some(bpm), ..Default::default() });
    ScaledBpm { bpm: if result.is_ok() { Some(bpm) } else { now }, result: FileResult::from_result(path, result.map_err(|e| e.to_string())) }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::downloader::metadata::tests::make_sine;

    #[test]
    fn manual_values_are_checked() {
        let edit = manual_edit(Some(127.5), Some("8a")).unwrap();
        assert_eq!((edit.bpm, edit.initial_key.as_deref()), (Some(127.5), Some("Am")));
        assert_eq!(manual_edit(None, Some(" ")).unwrap(), TagEdit { initial_key: Some(String::new()), ..Default::default() });
        assert!(manual_edit(Some(5.0), None).is_err());
        assert!(manual_edit(Some(f64::NAN), None).is_err());
        assert!(manual_edit(None, Some("H9")).is_err());
    }

    #[tokio::test]
    async fn a_list_is_analyzed_and_reported() {
        let dir = tempfile::tempdir().unwrap();
        let files: Vec<PathBuf> = (0..3).map(|i| dir.path().join(format!("{i}.mp3"))).collect();
        // Clicks at 120 BPM with an A minor chord
        let source = "aevalsrc='(sin(2*PI*220*t)+sin(2*PI*261.63*t)+sin(2*PI*329.63*t))*0.25*exp(-14*mod(t,0.5))':d=20:s=44100";
        let ff = crate::downloader::ffmpeg::local_ffmpeg_path();
        let ff = if ff.exists() { ff.to_string_lossy().into_owned() } else { "ffmpeg".to_string() };
        let made = std::process::Command::new(&ff).args(["-v", "error", "-f", "lavfi", "-i", source]).arg(&files[0]).status();
        if !made.is_ok_and(|s| s.success()) {
            return;
        }
        std::fs::copy(&files[0], &files[1]).unwrap();
        edit_tags(&files[1], &TagEdit { bpm: Some(99.0), initial_key: Some("Cm".into()), ..Default::default() }).unwrap();
        assert!(make_sine(&files[2], &["-t", "0.5"]));

        let paths: Vec<String> = files.iter().map(|p| p.to_string_lossy().into_owned()).collect();
        let events = std::sync::Mutex::new(Vec::new());
        let started = CANCELS.load(Ordering::Relaxed);
        let report = analyze_list(&ff, paths.clone(), true, started, |e| events.lock().unwrap().push(e.clone())).await;
        assert_eq!((report.analyzed, report.skipped, report.failed, report.cancelled), (1, 1, 1, false), "{report:?}");
        assert!(report.first_error.unwrap().contains("too short"));
        assert_eq!(events.lock().unwrap().iter().map(|e| e.done).collect::<Vec<_>>(), [1, 2, 3]);
        let first = read_existing_tags(&files[0]).track;
        assert!((first.bpm.unwrap() - 120.0).abs() < 0.1, "{:?}", first.bpm);
        assert_eq!(first.initial_key.as_deref(), Some("Am"));
        assert_eq!(read_existing_tags(&files[1]).track.bpm, Some(99.0));

        assert_eq!(scale_file(&paths[1], 0.5).bpm, Some(49.5));
        assert_eq!(read_existing_tags(&files[1]).track.bpm, Some(49.5));
        assert_eq!(scale_file(&paths[2], 2.0).result.status, "skipped");

        let report = analyze_list(&ff, paths, false, started.wrapping_sub(1), |_| {}).await;
        assert!(report.cancelled && report.analyzed == 0);
    }
}
