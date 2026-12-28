//! Short parts cut out of the track on the deck.

use crate::downloader::analysis::{analyze_track_musical, TrackMusicalAnalysis};
use crate::downloader::ffmpeg::{detect_ffmpeg, process_audio};
use crate::downloader::workfiles::{publish, work_path};
use crate::file_edit::{free_path, Cut};
use crate::models::{AudioFormat, AudioQuality, StreamCodec};
use crate::soundcloud::api::sanitize_filename;
use crate::temp_files::TempFile;
use std::path::{Path, PathBuf};

const SLICES_DIR: &str = "Slices";

/// Audio of the deck track: its own file, or what the preview downloaded.
fn deck_audio(track_id: u64, local_source_path: Option<String>) -> Result<PathBuf, String> {
    crate::preview::audio_path(local_source_path, Some(track_id))
        .filter(|src| src.is_file())
        .ok_or_else(|| "Play the preview first, so the audio is on this PC.".into())
}

/// Write a part of `src` to `out` as WAV.
async fn cut_wav(src: &Path, out: &Path, cut: Cut) -> Result<(), String> {
    let ff = detect_ffmpeg().await.path.ok_or("FFmpeg not installed.")?;
    process_audio(
        &ff, src, out, &StreamCodec::Original, &AudioFormat::Wav, &AudioQuality::Best,
        cut.start, cut.end, cut.total, cut.fade_in, cut.fade_out, false, 5, 2,
    )
    .await
    .map_err(|e| e.to_string())
}

/// DAW projects keep pointing at a slice, so an existing file is never replaced.
fn free_slice_path(dir: &Path, title: &str) -> PathBuf {
    let stem: String = sanitize_filename(title).chars().take(80).collect();
    let stem = stem.trim();
    let stem = if stem.is_empty() { "slice" } else { stem };
    free_path(dir, |n| if n == 1 { format!("{stem}.wav") } else { format!("{stem} ({n}).wav") })
}

/// Save the selection as a WAV in the `Slices` folder; returns its path.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn export_drag_slice(
    track_id: u64,
    title: String,
    output_dir: String,
    local_source_path: Option<String>,
    trim_start_sec: Option<f64>,
    trim_end_sec: Option<f64>,
    total_duration_sec: f64,
    fade_in_sec: Option<f64>,
    fade_out_sec: Option<f64>,
) -> Result<String, String> {
    let src = deck_audio(track_id, local_source_path)?;
    let dir = PathBuf::from(output_dir).join(SLICES_DIR);
    tokio::fs::create_dir_all(&dir).await.map_err(|e| format!("Could not create the Slices folder: {}", e))?;
    let work = TempFile::new(work_path(&dir, "wav"));
    let cut = Cut {
        start: trim_start_sec, end: trim_end_sec, total: total_duration_sec, fade_in: fade_in_sec, fade_out: fade_out_sec,
    };
    cut_wav(&src, work.path(), cut).await?;
    let target = free_slice_path(&dir, &title);
    publish(work.path(), &target).await.map_err(|e| format!("Could not save the slice: {}", e))?;
    Ok(target.to_string_lossy().to_string())
}

/// BPM and key of one part, for example a chapter of a long set.
#[tauri::command]
pub async fn analyze_clip_musical(
    track_id: u64,
    local_source_path: Option<String>,
    start_sec: f64,
    end_sec: f64,
) -> Result<TrackMusicalAnalysis, String> {
    let src = deck_audio(track_id, local_source_path)?;
    let ff = detect_ffmpeg().await.path.ok_or_else(|| "FFmpeg not installed.".to_string())?;
    let part = TempFile::in_temp_dir("clip", "wav").map_err(|e| e.to_string())?;
    // The analysis itself looks at 90 seconds at most
    let end = end_sec.min(start_sec + 90.0);
    cut_wav(&src, part.path(), Cut { start: Some(start_sec), end: Some(end), total: end, ..Default::default() }).await?;
    analyze_track_musical(&ff, part.path()).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_new_slice_never_replaces_an_old_one() {
        let dir = tempfile::tempdir().unwrap();
        let first = free_slice_path(dir.path(), "Kick: 01");
        std::fs::write(&first, b"x").unwrap();
        let second = free_slice_path(dir.path(), "Kick: 01");
        assert_ne!(first, second);
        assert!(second.to_string_lossy().ends_with("(2).wav"));
    }
}
