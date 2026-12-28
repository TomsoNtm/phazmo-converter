//! Predicts how much disk space downloads will take. WAV and constant-bitrate files are simple math;
//! FLAC, lossless copies and covers are not, so the model learns from every file Phazmo saves.

use crate::models::{AudioFormat, AudioQuality};
use crate::storage::{config::app_config_dir, json_file};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::Path;

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize)]
struct Seen {
    seconds: f64,
    bytes: f64,
}

/// Bytes per second of audio, per kind of output file.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct SizeModel {
    seen: HashMap<String, Seen>,
}

/// About 300 songs: older files slowly lose weight, so the model follows the music being downloaded.
const MEMORY_SEC: f64 = 60_000.0;
/// The starting guess counts as much as three minutes of real music.
const GUESS_SEC: f64 = 180.0;

fn file_path() -> std::path::PathBuf {
    app_config_dir().join("size_model.json")
}

fn key(format: &AudioFormat, quality: &AudioQuality, normalize: bool, flac_level: u8) -> String {
    match format {
        AudioFormat::Flac => format!("flac-{}-{}", flac_level, normalize),
        AudioFormat::Wav => "wav".into(),
        _ => format!("{}-{}-{}", format.extension(), quality.bitrate_kbps().unwrap_or(0), normalize),
    }
}

/// First guess in kbit/s, before any file of this kind was saved. Rather too high than too low.
fn guess_kbps(format: &AudioFormat, quality: &AudioQuality) -> f64 {
    let kbps = match format {
        AudioFormat::Wav => 2304, // 24-bit 48 kHz stereo, always
        AudioFormat::Flac => 2250, // decoded YouTube audio is stored as 24-bit and hardly compresses
        AudioFormat::Mp3 => quality.bitrate_kbps().unwrap_or(320),
        AudioFormat::M4a => quality.bitrate_kbps().unwrap_or(256),
        AudioFormat::Opus => quality.bitrate_kbps().unwrap_or(192),
    };
    kbps as f64
}

impl SizeModel {
    pub fn load() -> Self {
        let path = file_path();
        json_file::load(&path)
            .and_then(|content| json_file::parse_or_back_up(&path, &content))
            .unwrap_or_default()
    }

    pub fn save(&self) {
        let _ = json_file::save_atomic(&file_path(), self, false);
    }

    pub fn learn(&mut self, format: &AudioFormat, quality: &AudioQuality, normalize: bool, flac_level: u8, seconds: f64, bytes: u64) {
        if seconds < 5.0 || bytes == 0 {
            return;
        }
        let seen = self.seen.entry(key(format, quality, normalize, flac_level)).or_default();
        let keep = (MEMORY_SEC / (MEMORY_SEC + seconds)).min(1.0);
        seen.seconds = seen.seconds * keep + seconds;
        seen.bytes = seen.bytes * keep + bytes as f64;
    }

    pub fn bytes_per_sec(&self, format: &AudioFormat, quality: &AudioQuality, normalize: bool, flac_level: u8) -> f64 {
        let guess = guess_kbps(format, quality) * 125.0;
        let seen = self.seen.get(&key(format, quality, normalize, flac_level)).copied().unwrap_or_default();
        (seen.bytes + guess * GUESS_SEC) / (seen.seconds + GUESS_SEC)
    }
}

/// Free bytes for the current user on the drive of `path`. `None` when the drive does not say.
#[cfg(target_os = "windows")]
pub fn free_space(path: &Path) -> Option<u64> {
    use windows::core::HSTRING;
    use windows::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;
    // A playlist folder may not exist yet; any existing parent is on the same drive
    let existing = path.ancestors().find(|p| p.is_dir())?;
    let mut free = 0u64;
    unsafe { GetDiskFreeSpaceExW(&HSTRING::from(existing.as_os_str()), Some(&mut free), None, None) }.ok()?;
    Some(free)
}

#[cfg(not(target_os = "windows"))]
pub fn free_space(_: &Path) -> Option<u64> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn model_moves_from_the_guess_to_real_files() {
        let mut m = SizeModel::default();
        let (f, q) = (AudioFormat::Flac, AudioQuality::Best);
        let guess = m.bytes_per_sec(&f, &q, false, 5);
        assert_eq!(guess, 2250.0 * 125.0);
        for _ in 0..40 {
            m.learn(&f, &q, false, 5, 200.0, 200 * 150_000);
        }
        let learned = m.bytes_per_sec(&f, &q, false, 5);
        assert!((learned - 150_000.0).abs() < 4_000.0, "{learned}");
        // Other kinds of files are not affected
        assert_eq!(m.bytes_per_sec(&f, &q, false, 8), guess);
    }

    #[test]
    fn free_space_works_for_a_folder_that_does_not_exist_yet() {
        assert!(free_space(&std::env::temp_dir().join("phazmo-none").join("deeper")).is_some_and(|b| b > 0));
    }
}
