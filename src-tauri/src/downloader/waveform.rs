use crate::downloader::ffmpeg::{background_ffmpeg, detect_ffmpeg};
use serde::Serialize;
use std::path::{Path, PathBuf};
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

/// Mono samples of the whole file at `rate`, handed over piece by piece so a long set never sits in memory.
/// `on_samples` collects its result in `state`. It runs on a thread for blocking work, because a long set keeps it busy.
pub(crate) async fn stream_mono<S: Send + 'static>(
    ffmpeg_path: &str,
    input_path: &Path,
    rate: u32,
    mut state: S,
    mut on_samples: impl FnMut(&mut S, &[f32]) + Send + 'static,
) -> Result<S, String> {
    let mut cmd = background_ffmpeg(ffmpeg_path);
    cmd.args(["-loglevel", "error", "-threads", "2", "-i"])
        .arg(input_path)
        .args(["-vn", "-ac", "1", "-ar", &rate.to_string(), "-f", "f32le", "pipe:1"])
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    let mut child = cmd.spawn().map_err(|e| format!("Could not start FFmpeg: {e}"))?;
    let mut stdout = child.stdout.take().ok_or("FFmpeg output unavailable")?;

    let read_all = async move {
        let mut buf = vec![0u8; 64 * 1024];
        let mut samples: Vec<f32> = Vec::with_capacity(buf.len() / 4);
        let mut filled = 0; // a read may end in the middle of a sample
        loop {
            let n = stdout.read(&mut buf[filled..]).await.map_err(|e| format!("Could not read the audio: {e}"))?;
            if n == 0 {
                return Ok::<S, String>(state);
            }
            filled += n;
            let (whole, rest) = buf[..filled].as_chunks::<4>();
            samples.clear();
            // A damaged float file can decode to NaN, which would stay in the filters forever
            samples.extend(whole.iter().map(|b| f32::from_le_bytes(*b)).map(|s| if s.is_finite() { s } else { 0.0 }));
            let (done, left) = (filled - rest.len(), rest.len());
            on_samples(&mut state, &samples);
            buf.copy_within(done..filled, 0);
            filled = left;
        }
    };
    // `child` stays here: when nobody waits any more, FFmpeg stops and with it the reading
    let runtime = tokio::runtime::Handle::current();
    let state = tokio::task::spawn_blocking(move || runtime.block_on(read_all)).await.map_err(|e| e.to_string())??;
    let status = child.wait().await.map_err(|e| format!("FFmpeg failed: {e}"))?;
    if status.success() { Ok(state) } else { Err("Could not decode the audio.".into()) }
}

const SPECTRAL_RATE: u32 = 22_050;

/// One value per bar in every list, 0..=1.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpectralWaveform {
    /// Below 150 Hz, 150-1500 Hz and above 1500 Hz. The three share one scale, so they can be
    /// compared with each other: the loudest band of the loudest bar is 1.
    pub low: Vec<f32>,
    pub mid: Vec<f32>,
    pub high: Vec<f32>,
    pub rms: Vec<f32>,
    pub peak: Vec<f32>,
    pub duration_sec: f64,
}

/// Sums of squares over a stretch of audio.
#[derive(Debug, Clone, Copy, Default)]
struct Block {
    /// Low, middle, high and the whole signal
    energy: [f32; 4],
    peak: f32,
    samples: u32,
}

impl Block {
    fn add(&mut self, other: &Block) {
        self.energy.iter_mut().zip(other.energy).for_each(|(a, b)| *a += b);
        self.peak = self.peak.max(other.peak);
        self.samples += other.samples;
    }
}

/// Splits samples into three bands and sums them in blocks. The length is not known up front, so
/// the blocks double in size whenever there are too many: memory stays the same for any file.
struct SpectralBuilder {
    low_k: f32,
    mid_k: f32,
    /// Filter memory: two low-passes at 150 Hz, two high-passes at 150 Hz, two low-passes and two high-passes at 1500 Hz
    state: [f32; 8],
    blocks: Vec<Block>,
    open: Block,
    block_len: u32,
    total: u64,
}

impl SpectralBuilder {
    const MAX_BLOCKS: usize = 32_768;

    fn new() -> Self {
        let coef = |cutoff: f32| 1.0 - (-2.0 * std::f32::consts::PI * cutoff / SPECTRAL_RATE as f32).exp();
        Self {
            low_k: coef(150.0),
            mid_k: coef(1500.0),
            state: [0.0; 8],
            blocks: Vec::with_capacity(Self::MAX_BLOCKS),
            open: Block::default(),
            block_len: 16,
            total: 0,
        }
    }

    fn push(&mut self, samples: &[f32]) {
        fn follow(memory: &mut f32, k: f32, input: f32) -> f32 {
            *memory += k * (input - *memory);
            *memory
        }
        let (low_k, mid_k) = (self.low_k, self.mid_k);
        for &s in samples {
            let [l1, l2, a1, a2, m1, m2, h1, h2] = &mut self.state;
            let low = follow(l1, low_k, s);
            let low = follow(l2, low_k, low);
            let above = s - follow(a1, low_k, s);
            let above = above - follow(a2, low_k, above);
            let mid = follow(m1, mid_k, above);
            let mid = follow(m2, mid_k, mid);
            let high = s - follow(h1, mid_k, s);
            let high = high - follow(h2, mid_k, high);
            self.open.add(&Block { energy: [low * low, mid * mid, high * high, s * s], peak: s.abs(), samples: 1 });
            if self.open.samples == self.block_len {
                self.close_block();
            }
        }
        self.total += samples.len() as u64;
    }

    fn close_block(&mut self) {
        self.blocks.push(std::mem::take(&mut self.open));
        if self.blocks.len() == Self::MAX_BLOCKS {
            for i in 0..Self::MAX_BLOCKS / 2 {
                let mut both = self.blocks[2 * i];
                both.add(&self.blocks[2 * i + 1]);
                self.blocks[i] = both;
            }
            self.blocks.truncate(Self::MAX_BLOCKS / 2);
            self.block_len *= 2;
        }
    }

    /// A clip too short for `bins` bars gets fewer of them.
    fn finish(mut self, bins: usize) -> SpectralWaveform {
        if self.open.samples > 0 {
            self.blocks.push(self.open);
        }
        let total = self.blocks.len();
        let bins = bins.min(total);
        let bars: Vec<([f32; 4], f32)> = (0..bins)
            .map(|i| {
                let mut bar = Block::default();
                self.blocks[i * total / bins..(i + 1) * total / bins].iter().for_each(|b| bar.add(b));
                (bar.energy.map(|e| (e / bar.samples.max(1) as f32).sqrt()), bar.peak)
            })
            .collect();
        let scaled = |value: &dyn Fn(&([f32; 4], f32)) -> f32, loudest: f32| -> Vec<f32> {
            // Digital silence stays flat instead of being blown up
            let gain = if loudest > 1e-5 { 1.0 / loudest } else { 0.0 };
            bars.iter().map(|b| (value(b) * gain).clamp(0.0, 1.0)).collect()
        };
        let loudest_band = bars.iter().flat_map(|b| &b.0[..3]).copied().fold(0.0, f32::max);
        let loudest_rms = bars.iter().map(|b| b.0[3]).fold(0.0, f32::max);
        let loudest_peak = bars.iter().map(|b| b.1).fold(0.0, f32::max);
        SpectralWaveform {
            low: scaled(&|b| b.0[0], loudest_band),
            mid: scaled(&|b| b.0[1], loudest_band),
            high: scaled(&|b| b.0[2], loudest_band),
            rms: scaled(&|b| b.0[3], loudest_rms),
            peak: scaled(&|b| b.1, loudest_peak),
            duration_sec: self.total as f64 / SPECTRAL_RATE as f64,
        }
    }
}

/// Waveform in three colour bands, for zooming in.
#[tauri::command]
pub async fn compute_spectral_waveform(path: String, bins: Option<usize>) -> Result<SpectralWaveform, String> {
    let target = PathBuf::from(path);
    if !target.is_file() {
        return Err("Audio file not found for waveform".into());
    }
    let ff = detect_ffmpeg().await.path.ok_or("FFmpeg not installed")?;
    let builder = stream_mono(&ff, &target, SPECTRAL_RATE, SpectralBuilder::new(), SpectralBuilder::push).await?;
    if builder.total < 2 {
        return Err("The file has no audio to draw.".into());
    }
    Ok(builder.finish(bins.unwrap_or(2000).clamp(128, 4000)))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn spectral(secs: f32, bins: usize, signal: impl Fn(f32) -> f32) -> SpectralWaveform {
        let pcm: Vec<f32> = (0..(secs * SPECTRAL_RATE as f32) as usize).map(|i| signal(i as f32 / SPECTRAL_RATE as f32)).collect();
        let mut builder = SpectralBuilder::new();
        // Uneven pieces, like reads from a pipe
        pcm.chunks(1777).for_each(|c| builder.push(c));
        builder.finish(bins)
    }

    fn sine(freq: f32, t: f32) -> f32 {
        (2.0 * std::f32::consts::PI * freq * t).sin() * 0.5
    }

    fn mean(v: &[f32]) -> f32 {
        v.iter().sum::<f32>() / v.len() as f32
    }

    #[test]
    fn spectral_bands_follow_the_pitch() {
        for (freq, want) in [(80.0, 0), (500.0, 1), (4000.0, 2)] {
            let w = spectral(4.0, 200, |t| sine(freq, t));
            let bands = [mean(&w.low), mean(&w.mid), mean(&w.high)];
            for (band, level) in bands.iter().enumerate() {
                assert!(if band == want { *level > 0.8 } else { *level < 0.4 }, "{freq} Hz: {bands:?}");
            }
        }
    }

    #[test]
    fn spectral_bars_keep_their_place_after_blocks_were_merged() {
        // 60 s is over 80 000 of the smallest blocks; the sound changes from bass to treble half way
        let w = spectral(60.0, 1000, |t| if t < 30.0 { sine(80.0, t) } else { sine(4000.0, t) * 0.5 });
        for list in [&w.low, &w.mid, &w.high, &w.rms, &w.peak] {
            assert_eq!(list.len(), 1000);
            assert!(list.iter().all(|v| (0.0..=1.0).contains(v)));
        }
        assert!((w.duration_sec - 60.0).abs() < 0.001);
        assert!(w.low[490] > 0.8 && w.high[490] < 0.1);
        assert!(w.low[510] < 0.1 && w.high[510] > 0.3);
        assert!(w.peak[100] > 0.98 && (w.peak[900] - 0.5).abs() < 0.05);
        assert!((w.rms[900] - 0.5).abs() < 0.05);
    }

    #[test]
    fn spectral_waveform_of_silence_and_of_a_tiny_clip() {
        let w = spectral(1.0, 200, |_| 0.0);
        assert!(w.peak.len() == 200 && w.peak.iter().chain(&w.low).chain(&w.rms).all(|v| *v == 0.0));
        let tiny = spectral(0.01, 2000, |t| sine(4000.0, t));
        assert!(!tiny.peak.is_empty() && tiny.peak.len() == tiny.low.len());
    }

    #[test]
    fn spectral_json_uses_the_names_the_window_reads() {
        let json = serde_json::to_value(spectral(1.0, 128, |t| sine(80.0, t))).unwrap();
        assert_eq!(json["durationSec"], 1.0);
        for list in ["low", "mid", "high", "rms", "peak"] {
            assert_eq!(json[list].as_array().map(Vec::len), Some(128), "{list}");
        }
    }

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
