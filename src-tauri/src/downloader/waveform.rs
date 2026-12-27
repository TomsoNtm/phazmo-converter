use std::path::Path;
use std::process::Stdio;
use tokio::io::AsyncReadExt;
use tokio::process::Command;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW_LOW_PRIO: u32 = 0x08000000 | 0x00004000;

/// Compute `target_bars` normalized peak bars (0..=100) from any audio/video file
/// in ~60–140 ms by streaming 8 kHz mono 16-bit PCM from FFmpeg (`-threads 1 -ac 1 -ar 8000 -f s16le pipe:1`)
/// directly in Rust — avoiding WebView2's ~800 ms `AudioContext.decodeAudioData` overhead!
pub async fn compute_waveform_peaks_ffmpeg(
    ffmpeg_path: &str,
    input_path: &Path,
    target_bars: usize,
) -> Result<Vec<u8>, String> {
    let bars = target_bars.clamp(32, 400);
    let mut cmd = Command::new(ffmpeg_path);
    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW_LOW_PRIO);
    cmd.kill_on_drop(true);

    cmd.args([
        "-nostdin",
        "-hide_banner",
        "-loglevel",
        "error",
        "-threads",
        "1",
        "-i",
    ])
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
    let mut chunk_buf = [0u8; 32 * 1024];
    let mut block_peaks: Vec<u16> = Vec::with_capacity(16_384);
    let mut cur_block_peak: u16 = 0;
    let mut cur_block_count: usize = 0;
    let mut leftover_byte: Option<u8> = None;
    let mut total_samples: usize = 0;

    loop {
        let n = stdout
            .read(&mut chunk_buf)
            .await
            .map_err(|e| format!("Waveform PCM read failed: {}", e))?;
        if n == 0 {
            break;
        }
        let mut i = 0usize;
        if let Some(lo) = leftover_byte.take() {
            let val = i16::from_le_bytes([lo, chunk_buf[0]]).unsigned_abs();
            if val > cur_block_peak {
                cur_block_peak = val;
            }
            cur_block_count += 1;
            total_samples += 1;
            if cur_block_count == BLOCK_SAMPLES {
                block_peaks.push(cur_block_peak);
                cur_block_peak = 0;
                cur_block_count = 0;
            }
            i = 1;
        }
        while i + 1 < n {
            let val = i16::from_le_bytes([chunk_buf[i], chunk_buf[i + 1]]).unsigned_abs();
            if val > cur_block_peak {
                cur_block_peak = val;
            }
            cur_block_count += 1;
            total_samples += 1;
            if cur_block_count == BLOCK_SAMPLES {
                block_peaks.push(cur_block_peak);
                cur_block_peak = 0;
                cur_block_count = 0;
            }
            i += 2;
        }
        if i < n {
            leftover_byte = Some(chunk_buf[i]);
        }
    }
    if cur_block_count > 0 {
        block_peaks.push(cur_block_peak);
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

/// Pure-Rust single-pass peak downsampler for 16-bit little-endian signed PCM bytes.
pub fn downsample_s16le_peaks(pcm_bytes: &[u8], target_bars: usize) -> Vec<u8> {
    let sample_count = pcm_bytes.len() / 2;
    if sample_count == 0 || target_bars == 0 {
        return vec![];
    }
    let bars = target_bars.min(sample_count);
    let step = (sample_count / bars).max(1);
    let stride = (step / 48).max(1);

    let mut raw_peaks = Vec::with_capacity(bars);
    let mut max_peak: u16 = 1;

    for i in 0..bars {
        let start = i * step;
        let end = if i + 1 == bars {
            sample_count
        } else {
            (start + step).min(sample_count)
        };
        let mut peak: u16 = 0;
        let mut s = start;
        while s < end {
            let idx = s * 2;
            let val = i16::from_le_bytes([pcm_bytes[idx], pcm_bytes[idx + 1]]);
            let abs_v = val.unsigned_abs();
            if abs_v > peak {
                peak = abs_v;
            }
            s += stride;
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
    fn test_downsample_s16le_peaks_normalizes_cleanly() {
        // Build 400 samples: first half quiet (1000), second half loud (20000)
        let mut pcm = Vec::with_capacity(800);
        for i in 0..400 {
            let v: i16 = if i < 200 { 1000 } else { -20000 };
            pcm.extend_from_slice(&v.to_le_bytes());
        }
        let bars = downsample_s16le_peaks(&pcm, 20);
        assert_eq!(bars.len(), 20);
        assert!(bars[0] <= 10);
        assert_eq!(bars[19], 100);
    }
}
