use crate::downloader::ffmpeg::{background_ffmpeg, decode_mono, detect_ffmpeg};
use serde::{Deserialize, Serialize};
use std::f32::consts::PI;
use std::path::Path;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioQualityReport {
    pub cutoff_khz: f32,
    pub tier: String,  // "lossless" | "hq" | "good" | "lossy"
    pub badge: String, // e.g. "TRUE HQ (~20 kHz)"
    pub bitrate_kbps: u32,
    pub sample_rate_hz: u32,
    pub duration_sec: f64,
    pub integrated_lufs: Option<f32>,
    pub true_peak_db: Option<f32>,
    pub spectrogram_data_url: Option<String>,
}

/// Parse integrated loudness (`I: -10.4 LUFS`) and true peak (`Peak: -0.2 dBFS`) from FFmpeg's
/// `ebur128=peak=true` Summary block (~10x faster than `loudnorm`, which upsamples to 192 kHz).
pub fn parse_ebur128_summary(stderr: &str) -> (Option<f32>, Option<f32>) {
    let summary = match stderr.rfind("Summary:") {
        Some(idx) => &stderr[idx..],
        None => stderr,
    };
    let mut integrated: Option<f32> = None;
    let mut true_peak: Option<f32> = None;
    let mut in_true_peak = false;
    for line in summary.lines() {
        let t = line.trim();
        if t.starts_with("Integrated loudness:") {
            in_true_peak = false;
        } else if t.starts_with("True peak:") {
            in_true_peak = true;
        } else if let Some(rest) = t.strip_prefix("I:") {
            if let Some(tok) = rest.split_whitespace().next() {
                if let Ok(v) = tok.parse::<f32>() {
                    if v.is_finite() && v > -90.0 && v < 20.0 {
                        integrated = Some(v);
                    }
                }
            }
        } else if in_true_peak {
            if let Some(rest) = t.strip_prefix("Peak:") {
                if let Some(tok) = rest.split_whitespace().next() {
                    if let Ok(v) = tok.parse::<f32>() {
                        if v.is_finite() && v > -90.0 && v < 20.0 {
                            true_peak = Some(v);
                        }
                    }
                }
            }
        }
    }
    (integrated, true_peak)
}

/// Measure EBU R128 integrated loudness (LUFS) & true peak (dBTP) via fast FFmpeg `ebur128=peak=true`.
async fn measure_loudness_lufs(ffmpeg_path: &str, path: &Path) -> (Option<f32>, Option<f32>) {
    let mut cmd = background_ffmpeg(ffmpeg_path);
    cmd.args(["-threads", "2", "-i"]).arg(path).args(["-vn", "-af", "ebur128=peak=true", "-f", "null", "-"]);
    match cmd.output().await {
        Ok(out) => {
            let stderr = String::from_utf8_lossy(&out.stderr);
            parse_ebur128_summary(&stderr)
        }
        Err(_) => (None, None),
    }
}

/// Goertzel single-frequency power detector on a Hann-windowed PCM slice.
fn goertzel_power(samples: &[f32], sample_rate: f32, target_hz: f32) -> f64 {
    let n = samples.len();
    if n < 64 || target_hz >= sample_rate * 0.499 {
        return 0.0;
    }
    let k = (0.5 + (n as f32 * target_hz) / sample_rate).floor();
    let omega = (2.0 * PI * k) / n as f32;
    let coeff = 2.0 * (omega as f64).cos();
    let mut q0: f64;
    let mut q1: f64 = 0.0;
    let mut q2: f64 = 0.0;
    let inv_n_minus_1 = 1.0 / (n - 1) as f32;
    for (i, &s) in samples.iter().enumerate() {
        let w = 0.5 * (1.0 - (2.0 * PI * i as f32 * inv_n_minus_1).cos());
        q0 = coeff * q1 - q2 + (s * w) as f64;
        q2 = q1;
        q1 = q0;
    }
    let power = q1 * q1 + q2 * q2 - q1 * q2 * coeff;
    (power.max(0.0)) / (n as f64 * n as f64)
}

/// Average spectral energy (dB) around a center frequency across multiple frames.
fn band_db(pcm: &[f32], sample_rate: f32, center_hz: f32) -> f32 {
    let frame_len = 2048usize;
    if pcm.len() < frame_len {
        return -120.0;
    }
    let offsets = [-250.0_f32, 0.0, 250.0];
    let step = (pcm.len() / 24).max(frame_len);
    let mut total_power = 0.0_f64;
    let mut count = 0usize;
    let mut pos = 0usize;
    while pos + frame_len <= pcm.len() && count < 72 {
        let frame = &pcm[pos..pos + frame_len];
        for &df in &offsets {
            total_power += goertzel_power(frame, sample_rate, center_hz + df);
            count += 1;
        }
        pos += step;
    }
    if count == 0 || total_power <= 1e-18 {
        return -120.0;
    }
    let avg = total_power / count as f64;
    (10.0 * avg.log10()) as f32
}

/// Classify true acoustic frequency ceiling from mono 44.1 kHz PCM samples.
pub fn classify_pcm_cutoff(pcm: &[f32], sample_rate: f32) -> (f32, &'static str, &'static str) {
    let ref_db = band_db(pcm, sample_rate, 6000.0).max(band_db(pcm, sample_rate, 9000.0));
    if ref_db < -95.0 {
        return (16.0, "lossy", "LOSSY / LOW (~16 kHz)");
    }

    let db_215 = band_db(pcm, sample_rate, 21300.0) - ref_db;
    let db_200 = band_db(pcm, sample_rate, 19600.0) - ref_db;
    let db_180 = band_db(pcm, sample_rate, 18000.0) - ref_db;
    let db_160 = band_db(pcm, sample_rate, 16200.0) - ref_db;

    // Brickwall drop-off thresholds relative to 6-9 kHz musical energy
    if db_215 > -48.0 && db_200 > -44.0 {
        (22.0, "lossless", "LOSSLESS (~22 kHz)")
    } else if db_200 > -50.0 && db_180 > -45.0 {
        (20.0, "hq", "TRUE HQ (~20 kHz)")
    } else if db_180 > -50.0 && db_160 > -45.0 {
        (18.0, "good", "GOOD (~18 kHz)")
    } else {
        (16.0, "lossy", "LOSSY / LOW (~16 kHz)")
    }
}

fn encode_base64_png(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((n >> 18) & 63) as usize] as char);
        out.push(TABLE[((n >> 12) & 63) as usize] as char);
        out.push(if chunk.len() > 1 { TABLE[((n >> 6) & 63) as usize] as char } else { '=' });
        out.push(if chunk.len() > 2 { TABLE[(n & 63) as usize] as char } else { '=' });
    }
    out
}

/// Parse duration, audio bitrate (kbps), and sample rate (Hz) from `ffmpeg -hide_banner -i` stderr
/// as a rock-solid fallback when Lofty fails to parse a file or reports 0 kbps.
fn parse_ffmpeg_probe_stderr(stderr: &str) -> (Option<f64>, Option<u32>, Option<u32>) {
    let mut dur_sec = None;
    let mut stream_br = None;
    let mut overall_br = None;
    let mut sample_rate = None;

    for line in stderr.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with("Duration:") {
            // Duration: 00:02:00.11, start: 0.023021, bitrate: 323 kb/s
            if let Some(rest) = trimmed.strip_prefix("Duration:") {
                if let Some(time_part) = rest.split(',').next() {
                    let parts: Vec<&str> = time_part.trim().split(':').collect();
                    if parts.len() == 3 {
                        if let (Ok(h), Ok(m), Ok(s)) = (
                            parts[0].parse::<f64>(),
                            parts[1].parse::<f64>(),
                            parts[2].parse::<f64>(),
                        ) {
                            dur_sec = Some(h * 3600.0 + m * 60.0 + s);
                        }
                    }
                }
            }
            if let Some(idx) = trimmed.find("bitrate:") {
                let tail = trimmed[idx + 8..].trim();
                if let Some(num) = tail.split_whitespace().next() {
                    if let Ok(v) = num.parse::<u32>() {
                        if v > 0 {
                            overall_br = Some(v);
                        }
                    }
                }
            }
        } else if trimmed.contains("Audio:") {
            // Stream #0:0: Audio: mp3 (mp3float), 48000 Hz, stereo, fltp, 320 kb/s
            for seg in trimmed.split(',') {
                let s = seg.trim();
                if let Some(hz) = s.strip_suffix(" Hz") {
                    if let Ok(v) = hz.trim().parse::<u32>() {
                        if v >= 8000 {
                            sample_rate = Some(v);
                        }
                    }
                } else if let Some(kbps) = s.strip_suffix(" kb/s") {
                    if let Ok(v) = kbps.trim().parse::<u32>() {
                        if v > 0 {
                            stream_br = Some(v);
                        }
                    }
                }
            }
        }
    }

    (dur_sec, stream_br.or(overall_br), sample_rate)
}

#[derive(Default)]
struct AudioProperties {
    duration_sec: f64,
    bitrate_kbps: u32,
    sample_rate_hz: u32,
}

/// Quick look at the file header; FFmpeg is asked only for what lofty cannot tell.
async fn read_properties(ffmpeg_path: &str, path: &Path) -> AudioProperties {
    let file = path.to_path_buf();
    let read = tokio::task::spawn_blocking(move || {
        use lofty::prelude::*;
        let tagged = lofty::probe::Probe::open(&file).ok()?.read().ok()?;
        let props = tagged.properties();
        let bitrate = props.audio_bitrate().filter(|b| *b > 0).or_else(|| props.overall_bitrate());
        Some(AudioProperties {
            duration_sec: props.duration().as_secs_f64(),
            bitrate_kbps: bitrate.unwrap_or(0),
            sample_rate_hz: props.sample_rate().unwrap_or(0),
        })
    });
    let mut props = read.await.ok().flatten().unwrap_or_default();

    if props.bitrate_kbps == 0 || props.sample_rate_hz == 0 || props.duration_sec <= 0.0 {
        if let Ok(out) = background_ffmpeg(ffmpeg_path).arg("-i").arg(path).output().await {
            let (duration, bitrate, rate) = parse_ffmpeg_probe_stderr(&String::from_utf8_lossy(&out.stderr));
            if props.duration_sec <= 0.0 {
                props.duration_sec = duration.unwrap_or(0.0);
            }
            if props.bitrate_kbps == 0 {
                props.bitrate_kbps = bitrate.unwrap_or(0);
            }
            if props.sample_rate_hz == 0 {
                props.sample_rate_hz = rate.unwrap_or(0);
            }
        }
    }
    if props.duration_sec <= 0.0 {
        props.duration_sec = 60.0;
    }
    if props.sample_rate_hz == 0 {
        props.sample_rate_hz = 44100;
    }
    props
}

/// The frequency limit, measured on six seconds from the first half of the track.
async fn measure_cutoff(ffmpeg_path: &str, path: &Path, duration_sec: f64) -> Result<(f32, &'static str, &'static str), String> {
    let start = if duration_sec > 24.0 { (duration_sec * 0.35).min(45.0) } else { 0.0 };
    let samples = decode_mono(ffmpeg_path, path, Some(start), 6, 44100)
        .await
        .map_err(|e| format!("Failed to run FFmpeg analyzer: {}", e))?;
    if samples.len() < 1024 {
        return Err("Could not decode audio stream for spectrum analysis.".to_string());
    }
    tokio::task::spawn_blocking(move || classify_pcm_cutoff(&samples, 44100.0)).await.map_err(|e| e.to_string())
}

/// Spectrogram of the whole file as a PNG data URL.
async fn draw_spectrogram(ffmpeg_path: &str, path: &Path) -> Option<String> {
    let mut cmd = background_ffmpeg(ffmpeg_path);
    cmd.args(["-loglevel", "error", "-threads", "2", "-i"]).arg(path).args([
        "-vn",
        "-ac",
        "1",
        "-lavfi",
        "showspectrumpic=s=640x240:mode=combined:color=magma:legend=0:scale=log:stop=22000",
        "-f",
        "image2pipe",
        "-vcodec",
        "png",
        "pipe:1",
    ]);
    let out = cmd.output().await.ok()?;
    let is_drawn = out.status.success() && !out.stdout.is_empty();
    is_drawn.then(|| format!("data:image/png;base64,{}", encode_base64_png(&out.stdout)))
}

/// Analyze real acoustic frequency cutoff (and optionally render an in-app Mini-Spek spectrogram PNG).
pub async fn analyze_audio_file(
    ffmpeg_path: &str,
    path: &Path,
    include_spectrogram: bool,
) -> Result<AudioQualityReport, String> {
    if !path.exists() {
        return Err("Audio file not found.".into());
    }
    let props = read_properties(ffmpeg_path, path).await;
    let spectrogram = async { if include_spectrogram { draw_spectrogram(ffmpeg_path, path).await } else { None } };
    // Side by side, so the window waits only for the slowest of the three
    let (cutoff, (integrated_lufs, true_peak_db), spectrogram_data_url) = tokio::join!(
        measure_cutoff(ffmpeg_path, path, props.duration_sec),
        measure_loudness_lufs(ffmpeg_path, path),
        spectrogram
    );
    let (cutoff_khz, tier, badge) = cutoff?;

    Ok(AudioQualityReport {
        cutoff_khz,
        tier: tier.to_string(),
        badge: badge.to_string(),
        bitrate_kbps: props.bitrate_kbps,
        sample_rate_hz: props.sample_rate_hz,
        duration_sec: props.duration_sec,
        integrated_lufs,
        true_peak_db,
        spectrogram_data_url,
    })
}

/// The measured numbers without the picture, for the small label next to a track.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuickAudioMetrics {
    pub cutoff_khz: f64,
    pub integrated_lufs: Option<f64>,
    pub true_peak_db: Option<f64>,
    pub tier: String,
    pub badge: String,
}

impl From<AudioQualityReport> for QuickAudioMetrics {
    fn from(report: AudioQualityReport) -> Self {
        // FFmpeg gives one decimal; a plain cast would turn -9.4 into -9.399999618530273
        let tenths = |v: f32| (v as f64 * 10.0).round() / 10.0;
        Self {
            cutoff_khz: tenths(report.cutoff_khz),
            integrated_lufs: report.integrated_lufs.map(tenths),
            true_peak_db: report.true_peak_db.map(tenths),
            tier: report.tier,
            badge: report.badge,
        }
    }
}

#[tauri::command]
pub async fn quick_audio_metrics(path: String) -> Result<QuickAudioMetrics, String> {
    let ff = detect_ffmpeg().await.path.ok_or("FFmpeg is required for spectrum analysis.")?;
    analyze_audio_file(&ff, Path::new(&path), false).await.map(Into::into)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quick_metrics_have_clean_numbers() {
        let report = AudioQualityReport {
            cutoff_khz: 20.0,
            tier: "hq".into(),
            badge: "TRUE HQ (~20 kHz)".into(),
            bitrate_kbps: 320,
            sample_rate_hz: 44100,
            duration_sec: 60.0,
            integrated_lufs: Some(-9.4),
            true_peak_db: None,
            spectrogram_data_url: None,
        };
        assert_eq!(
            serde_json::to_value(QuickAudioMetrics::from(report)).unwrap(),
            serde_json::json!({
                "cutoffKhz": 20.0, "integratedLufs": -9.4, "truePeakDb": null, "tier": "hq", "badge": "TRUE HQ (~20 kHz)"
            })
        );
    }

    fn synth_signal(freqs: &[f32], sr: f32, secs: f32) -> Vec<f32> {
        let n = (sr * secs) as usize;
        let mut out = vec![0.0_f32; n];
        for i in 0..n {
            let t = i as f32 / sr;
            let mut v = 0.0;
            for &f in freqs {
                v += (2.0 * PI * f * t).sin() * 0.2;
            }
            out[i] = v;
        }
        out
    }

    #[test]
    fn test_spectrum_cutoff_classifier() {
        let low_16k = synth_signal(&[6000.0, 9000.0, 14000.0], 44100.0, 1.0);
        let (_, tier_low, _) = classify_pcm_cutoff(&low_16k, 44100.0);
        assert_eq!(tier_low, "lossy");

        let hq_20k = synth_signal(&[6000.0, 9000.0, 18000.0, 19600.0], 44100.0, 1.0);
        let (_, tier_hq, _) = classify_pcm_cutoff(&hq_20k, 44100.0);
        assert_eq!(tier_hq, "hq");

        let lossless_22k = synth_signal(&[6000.0, 9000.0, 18000.0, 19600.0, 21300.0], 44100.0, 1.0);
        let (_, tier_ll, _) = classify_pcm_cutoff(&lossless_22k, 44100.0);
        assert_eq!(tier_ll, "lossless");
    }

    #[test]
    fn test_ffmpeg_probe_stderr_fallback_parses_mp3_320k() {
        let sample = r#"
Input #0, mp3, from 'C:\Users\tom\Music\CO! CO! CO!.mp3':
  Duration: 00:02:00.11, start: 0.023021, bitrate: 323 kb/s
  Stream #0:0: Audio: mp3 (mp3float), 48000 Hz, stereo, fltp, 320 kb/s, start 0.023021
"#;
        let (dur, br, sr) = parse_ffmpeg_probe_stderr(sample);
        assert!((dur.unwrap() - 120.11).abs() < 0.05);
        assert_eq!(br, Some(320));
        assert_eq!(sr, Some(48000));
    }

    #[test]
    fn test_ebur128_summary_parser() {
        let sample = r#"
[Parsed_ebur128_0 @ 000001] Summary:

  Integrated loudness:
    I:         -9.4 LUFS
    Threshold: -19.5 LUFS

  Loudness range:
    LRA:         4.2 LU

  True peak:
    Peak:       -0.2 dBFS
"#;
        let (lufs, tp) = parse_ebur128_summary(sample);
        assert!((lufs.unwrap() - (-9.4)).abs() < 0.01);
        assert!((tp.unwrap() - (-0.2)).abs() < 0.01);
    }
}
