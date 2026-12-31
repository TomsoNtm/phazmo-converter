use crate::downloader::ffmpeg::{background_ffmpeg, clock_seconds, decode_mono, detect_ffmpeg};
use crate::local_media::modified_ms;
use serde::{Deserialize, Serialize};
use std::f32::consts::PI;
use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};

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
    cmd.args(["-threads", "2", "-i"]).arg(path).args(["-vn", "-af", "ebur128=peak=true:framelog=quiet", "-f", "null", "-"]);
    match crate::child_job::output(&mut cmd).await {
        Ok(out) => {
            let stderr = String::from_utf8_lossy(&out.stderr);
            parse_ebur128_summary(&stderr)
        }
        Err(_) => (None, None),
    }
}

const FRAME_LEN: usize = 2048;

static HANN_2048: LazyLock<[f32; FRAME_LEN]> =
    LazyLock::new(|| std::array::from_fn(|i| 0.5 * (1.0 - (2.0 * PI * i as f32 / (FRAME_LEN - 1) as f32).cos())));

/// Goertzel single-frequency power detector on a Hann-windowed PCM frame.
fn goertzel_power(samples: &[f32; FRAME_LEN], sample_rate: f32, target_hz: f32) -> f64 {
    let n = FRAME_LEN;
    if target_hz >= sample_rate * 0.499 {
        return 0.0;
    }
    let k = (0.5 + (n as f32 * target_hz) / sample_rate).floor();
    let omega = (2.0 * PI * k) / n as f32;
    let coeff = 2.0 * (omega as f64).cos();
    let mut q0: f64;
    let mut q1: f64 = 0.0;
    let mut q2: f64 = 0.0;
    for (&s, &w) in samples.iter().zip(HANN_2048.iter()) {
        q0 = coeff * q1 - q2 + (s * w) as f64;
        q2 = q1;
        q1 = q0;
    }
    let power = q1 * q1 + q2 * q2 - q1 * q2 * coeff;
    (power.max(0.0)) / (n as f64 * n as f64)
}

/// Average spectral energy (dB) around a center frequency across multiple frames.
fn band_db(pcm: &[f32], sample_rate: f32, center_hz: f32) -> f32 {
    if pcm.len() < FRAME_LEN {
        return -120.0;
    }
    let offsets = [-250.0_f32, 0.0, 250.0];
    let step = (pcm.len() / 24).max(FRAME_LEN);
    let mut total_power = 0.0_f64;
    let mut count = 0usize;
    let mut pos = 0usize;
    while count < 72 {
        let Some(frame) = pcm.get(pos..).and_then(|rest| rest.first_chunk()) else { break };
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

/// Parse duration, audio bitrate (kbps), and sample rate (Hz) from `ffmpeg -hide_banner -i` stderr
/// as a rock-solid fallback when Lofty fails to parse a file or reports 0 kbps.
fn parse_ffmpeg_probe_stderr(stderr: &str) -> (Option<f64>, Option<u32>, Option<u32>) {
    let mut dur_sec = None;
    let mut stream_br = None;
    let mut overall_br = None;
    let mut sample_rate = None;

    for line in stderr.lines() {
        let trimmed = line.trim();
        if let Some(clock) = trimmed.strip_prefix("Duration:") {
            // Duration: 00:02:00.11, start: 0.023021, bitrate: 323 kb/s
            dur_sec = clock_seconds(clock);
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
        if let Ok(out) = crate::child_job::output(background_ffmpeg(ffmpeg_path).arg("-i").arg(path)).await {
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
    let samples = decode_mono(ffmpeg_path, path, Some(start), 6.0, 44100)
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
    let out = crate::child_job::output(&mut cmd).await.ok()?;
    let is_drawn = out.status.success() && !out.stdout.is_empty();
    is_drawn.then(|| format!("data:image/png;base64,{}", crate::encode_base64(&out.stdout)))
}

/// One version of a file: path, time of the last change in ms, size.
type FileVersion = (PathBuf, u64, u64);

fn file_version(path: &Path) -> Option<FileVersion> {
    let meta = std::fs::metadata(path).ok()?;
    Some((path.to_path_buf(), modified_ms(&meta), meta.len()))
}

/// The reports used last, newest at the end. A picture makes one about 200 KB.
struct ReportCache(VecDeque<(FileVersion, AudioQualityReport)>);

static REPORTS: Mutex<ReportCache> = Mutex::new(ReportCache(VecDeque::new()));

impl ReportCache {
    const MAX: usize = 16;

    fn get(&mut self, version: &FileVersion, with_picture: bool) -> Option<AudioQualityReport> {
        let at = self.0.iter().position(|(known, _)| known == version)?;
        if with_picture && self.0[at].1.spectrogram_data_url.is_none() {
            return None;
        }
        let entry = self.0.remove(at)?;
        let mut report = entry.1.clone();
        self.0.push_back(entry);
        if !with_picture {
            report.spectrogram_data_url = None;
        }
        Some(report)
    }

    /// The numbers of a report that has no picture yet.
    fn numbers(&self, version: &FileVersion) -> Option<AudioQualityReport> {
        self.0.iter().find(|(known, _)| known == version).map(|(_, report)| report.clone())
    }

    fn put(&mut self, version: FileVersion, report: AudioQualityReport) {
        // The small label may be measured while the window with the picture is open
        if report.spectrogram_data_url.is_none() && self.get(&version, true).is_some() {
            return;
        }
        // An older version of the same file is of no use either
        self.0.retain(|(known, _)| known.0 != version.0);
        if self.0.len() >= Self::MAX {
            self.0.pop_front();
        }
        self.0.push_back((version, report));
    }
}

/// `measure_audio_file`, but only once for each version of a file.
pub async fn analyze_audio_file(ffmpeg_path: &str, path: &Path, include_spectrogram: bool) -> Result<AudioQualityReport, String> {
    let reports = || REPORTS.lock().unwrap_or_else(|e| e.into_inner());
    let version = file_version(path);
    if let Some(known) = version.as_ref().and_then(|v| reports().get(v, include_spectrogram)) {
        return Ok(known);
    }
    let numbers = version.as_ref().filter(|_| include_spectrogram).and_then(|v| reports().numbers(v));
    let report = match numbers {
        // The small label has measured them already
        Some(numbers) => AudioQualityReport { spectrogram_data_url: draw_spectrogram(ffmpeg_path, path).await, ..numbers },
        None => measure_audio_file(ffmpeg_path, path, include_spectrogram).await?,
    };
    // Not when a part failed, and not when the file changed in the meantime
    let is_whole = report.integrated_lufs.is_some() && report.spectrogram_data_url.is_some() == include_spectrogram;
    if let Some(version) = version.filter(|v| is_whole && file_version(path).as_ref() == Some(v)) {
        reports().put(version, report.clone());
    }
    Ok(report)
}

/// Analyze real acoustic frequency cutoff (and optionally render an in-app Mini-Spek spectrogram PNG).
async fn measure_audio_file(
    ffmpeg_path: &str,
    path: &Path,
    include_spectrogram: bool,
) -> Result<AudioQualityReport, String> {
    if !path.exists() {
        return Err("Audio file not found.".into());
    }
    let props = read_properties(ffmpeg_path, path).await;
    let spectrogram = async { if include_spectrogram { draw_spectrogram(ffmpeg_path, path).await } else { None } };
    // Side by side, so the window waits only for the slowest of the three. One FFmpeg with `asplit` gives the same
    // numbers and picture, but runs both filters one after the other: 1.7 s instead of 1.2 s for a 4-minute song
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

    #[test]
    fn a_report_is_kept_for_one_version_of_a_file() {
        let version = |name: &str, ms: u64| (PathBuf::from(name), ms, 10);
        let report = |picture: Option<&str>| AudioQualityReport {
            cutoff_khz: 20.0,
            tier: "hq".into(),
            badge: String::new(),
            bitrate_kbps: 320,
            sample_rate_hz: 44100,
            duration_sec: 60.0,
            integrated_lufs: Some(-9.4),
            true_peak_db: None,
            spectrogram_data_url: picture.map(Into::into),
        };
        let mut cache = ReportCache(VecDeque::new());
        cache.put(version("a", 1), report(None));
        assert!(cache.get(&version("a", 1), false).is_some());
        assert!(cache.get(&version("a", 1), true).is_none(), "the picture is still missing");
        assert_eq!(cache.numbers(&version("a", 1)).unwrap().integrated_lufs, Some(-9.4), "but not the numbers");
        cache.put(version("a", 1), report(Some("png")));
        cache.put(version("a", 1), report(None));
        assert_eq!(cache.get(&version("a", 1), true).unwrap().spectrogram_data_url.as_deref(), Some("png"));
        assert_eq!(cache.get(&version("a", 1), false).unwrap().spectrogram_data_url, None);
        assert!(cache.get(&version("a", 2), false).is_none(), "the file has changed");

        for n in 0..ReportCache::MAX as u64 - 1 {
            cache.put(version(&n.to_string(), 1), report(None));
        }
        assert!(cache.get(&version("a", 1), false).is_some(), "used last");
        cache.put(version("new", 1), report(None));
        assert_eq!(cache.0.len(), ReportCache::MAX);
        assert!(cache.get(&version("0", 1), false).is_none(), "the oldest one goes first");
        assert!(cache.get(&version("a", 1), false).is_some());
    }

    #[tokio::test]
    async fn the_second_look_at_a_file_starts_no_ffmpeg() {
        let dir = tempfile::tempdir().unwrap();
        let song = dir.path().join("a.flac");
        if !crate::downloader::metadata::tests::make_sine(&song, &["-c:a", "flac"]) {
            return; // no FFmpeg here
        }
        let ffmpeg = detect_ffmpeg().await.path.unwrap();
        let first = analyze_audio_file(&ffmpeg, &song, true).await.unwrap();
        assert!(first.spectrogram_data_url.is_some());
        let second = analyze_audio_file("no such program", &song, true).await.unwrap();
        assert_eq!(serde_json::to_value(&first).unwrap(), serde_json::to_value(&second).unwrap());

        std::fs::write(&song, b"changed").unwrap();
        assert!(analyze_audio_file("no such program", &song, true).await.is_err());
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
