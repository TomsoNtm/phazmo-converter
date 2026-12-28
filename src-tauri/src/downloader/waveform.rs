use crate::downloader::ffmpeg::background_ffmpeg;
use std::path::Path;
use std::process::Stdio;
use tokio::io::AsyncReadExt;

/// Compute `target_bars` normalized peak bars (0..=100) from any audio/video file
/// in ~60–140 ms by streaming 8 kHz mono 16-bit PCM from FFmpeg (`-threads 1 -ac 1 -ar 8000 -f s16le pipe:1`)
/// directly in Rust — avoiding WebView2's ~800 ms `AudioContext.decodeAudioData` overhead!
pub async fn compute_waveform_peaks_ffmpeg(
    ffmpeg_path: &str,
    input_path: &Path,
    target_bars: usize,
) -> Result<Vec<u8>, String> {
    let bars = target_bars.clamp(32, 400);
    let mut cmd = background_ffmpeg(ffmpeg_path);
    cmd.args(["-loglevel", "error", "-threads", "1", "-i"])
    .arg(input_path)
    .args(["-vn", "-ac", "1", "-ar", "8000", "-f", "s16le", "pipe:1"])
    .stdout(Stdio::piped())
    .stderr(Stdio::null());

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Waveform FFmpeg spawn failed: {}", e))?;
    let mut stdout = child
        .stdout
        .take()
        .ok_or_else(|| "Waveform stdout unavailable".to_string())?;

    // Stream raw s16le mono PCM in a fixed 32 KB buffer and aggregate peaks into 32-sample (~4 ms)
    // micro-blocks so even a 2-hour set uses ~3.6 MB instead of ~115 MB of RAM.
    const BLOCK_SAMPLES: usize = 32;
    let mut buf = [0u8; 32 * 1024];
    let mut filled = 0; // a read may end in the middle of a sample
    let mut block_peaks: Vec<u16> = Vec::with_capacity(16_384);
    let mut total_samples: usize = 0;

    loop {
        let n = stdout.read(&mut buf[filled..]).await.map_err(|e| format!("Waveform PCM read failed: {}", e))?;
        if n == 0 {
            break;
        }
        filled += n;
        for sample in buf[..filled].as_chunks().0 {
            let level = i16::from_le_bytes(*sample).unsigned_abs();
            if total_samples.is_multiple_of(BLOCK_SAMPLES) {
                block_peaks.push(level);
            } else if let Some(peak) = block_peaks.last_mut() {
                *peak = level.max(*peak);
            }
            total_samples += 1;
        }
        buf[0] = buf[filled - 1];
        filled %= 2;
    }

    let status = child
        .wait()
        .await
        .map_err(|e| format!("Waveform FFmpeg wait failed: {}", e))?;
    if !status.success() || total_samples < 2 || block_peaks.is_empty() {
        return Err("Waveform FFmpeg decode failed".into());
    }

    Ok(downsample_peak_blocks(&block_peaks, bars))
}

fn downsample_peak_blocks(blocks: &[u16], target_bars: usize) -> Vec<u8> {
    if blocks.is_empty() || target_bars == 0 {
        return vec![];
    }
    let bars = target_bars.min(blocks.len());
    let mut raw_peaks = Vec::with_capacity(bars);
    let mut max_peak: u16 = 1;
    let total = blocks.len();

    for i in 0..bars {
        let start = (i * total) / bars;
        let end = (((i + 1) * total) / bars).max(start + 1).min(total);
        let mut peak: u16 = 0;
        for &p in &blocks[start..end] {
            if p > peak {
                peak = p;
            }
        }
        if peak > max_peak {
            max_peak = peak;
        }
        raw_peaks.push(peak);
    }

    raw_peaks
        .into_iter()
        .map(|p| (((p as f32 / max_peak as f32) * 100.0).round() as u8).clamp(2, 100))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_downsample_peak_blocks_normalizes_cleanly() {
        // First half quiet, second half loud
        let blocks: Vec<u16> = (0..400).map(|i| if i < 200 { 1000 } else { 20000 }).collect();
        let bars = downsample_peak_blocks(&blocks, 20);
        assert_eq!(bars.len(), 20);
        assert!(bars[0] <= 10);
        assert_eq!(bars[19], 100);
    }
}
