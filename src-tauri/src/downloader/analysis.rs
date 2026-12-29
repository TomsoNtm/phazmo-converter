use crate::downloader::ffmpeg::{decode_mono, detect_ffmpeg};
use crate::downloader::waveform::stream_mono;
use serde::{Deserialize, Serialize};
use std::f32::consts::PI;
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrackMusicalAnalysis {
    /// Not rounded; 0 when the audio has no beat to measure.
    pub bpm: f64,
    pub key: String,        // e.g. "Am"
    pub camelot: String,    // e.g. "8A"
    pub beat_times_sec: Vec<f32>,
}

/// Krumhansl-Schmuckler major & minor pitch-class profiles (C..B).
const MAJOR_PROFILE: [f32; 12] = [
    6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88,
];
const MINOR_PROFILE: [f32; 12] = [
    6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17,
];
const KEY_NAMES: [&str; 12] = [
    "C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B",
];
const CAMELOT_MAJOR: [&str; 12] = [
    "8B", "3B", "10B", "5B", "12B", "7B", "2B", "9B", "4B", "11B", "6B", "1B",
];
const CAMELOT_MINOR: [&str; 12] = [
    "5A", "12A", "7A", "2A", "9A", "4A", "11A", "6A", "1A", "8A", "3A", "10A",
];

fn goertzel_energy(samples: &[f32], sr: f32, freq: f32) -> f32 {
    let n = samples.len();
    if n < 32 || freq >= sr * 0.49 {
        return 0.0;
    }
    let k = (0.5 + (n as f32 * freq) / sr).floor();
    let omega = (2.0 * PI * k) / n as f32;
    let coeff = 2.0 * omega.cos();
    let mut q1 = 0.0f32;
    let mut q2 = 0.0f32;
    for &s in samples {
        let q0 = coeff * q1 - q2 + s;
        q2 = q1;
        q1 = q0;
    }
    (q1 * q1 + q2 * q2 - q1 * q2 * coeff).max(0.0) / (n as f32 * n as f32)
}

/// Tempo range from the settings, as `min << 32 | max`.
static BPM_RANGE: AtomicU64 = AtomicU64::new(DEFAULT_RANGE.0 << 32 | DEFAULT_RANGE.1);
const DEFAULT_RANGE: (u64, u64) = (88, 176);

/// Use a `min-max` setting. A range has to span an octave, or some tempos would fit nowhere in it.
pub fn set_bpm_range(setting: &str) {
    let (min, max) = parse_bpm_range(setting).unwrap_or(DEFAULT_RANGE);
    BPM_RANGE.store(min << 32 | max, Ordering::Relaxed);
}

fn parse_bpm_range(setting: &str) -> Option<(u64, u64)> {
    let (min, max) = setting.split_once('-')?;
    let (min, max) = (min.trim().parse().ok()?, max.trim().parse().ok()?);
    (min >= 40 && max <= 300 && max >= min * 2).then_some((min, max))
}

pub fn bpm_range() -> (f64, f64) {
    let both = BPM_RANGE.load(Ordering::Relaxed);
    ((both >> 32) as f64, (both & 0xFFFF_FFFF) as f64)
}

/// Samples per onset frame: about 86 frames a second at 11025 Hz.
const HOP: usize = 128;

struct Beats {
    /// Frames between two beats
    period: f64,
    /// Frame of the first beat
    first: f64,
}

/// Loudness steps in the low, middle and high band, one value per frame.
/// Returned twice: on a logarithmic scale (finds quiet hits too) and on a linear one.
fn onset_bands(pcm: &[f32], sr: f32) -> [(Vec<f32>, Vec<f32>); 3] {
    let coef = |cutoff: f32| 1.0 - (-2.0 * PI * cutoff / sr).exp();
    let (low_k, mid_k) = (coef(150.0), coef(1500.0));
    let (mut l1, mut l2, mut m1, mut m2) = (0.0f32, 0.0f32, 0.0f32, 0.0f32);
    let mut levels: [Vec<f32>; 3] = Default::default();
    for frame in pcm.as_chunks::<HOP>().0 {
        let mut sums = [0.0f32; 3];
        for &s in frame {
            l1 += low_k * (s - l1);
            l2 += low_k * (l1 - l2);
            m1 += mid_k * (s - m1);
            m2 += mid_k * (m1 - m2);
            for (sum, band) in sums.iter_mut().zip([l2, m2 - l2, s - m2]) {
                *sum += band * band;
            }
        }
        for (level, sum) in levels.iter_mut().zip(sums) {
            level.push((sum / HOP as f32).sqrt());
        }
    }
    levels.map(|level| {
        let mean = level.iter().sum::<f32>() / level.len().max(1) as f32 + 1e-9;
        let log: Vec<f32> = level.iter().map(|v| (1.0 + 4.0 * v / mean).ln()).collect();
        (smooth(&rises(&log)), smooth(&rises(&level)))
    })
}

fn rises(v: &[f32]) -> Vec<f32> {
    std::iter::once(0.0).chain(v.windows(2).map(|w| (w[1] - w[0]).max(0.0))).collect()
}

fn smooth(v: &[f32]) -> Vec<f32> {
    let at = |i: usize| v.get(i).copied().unwrap_or(0.0);
    (0..v.len()).map(|i| 0.25 * at(i.wrapping_sub(1)) + 0.5 * at(i) + 0.25 * at(i + 1)).collect()
}

/// Zero mean and unit spread. False for a flat signal.
fn normalize(v: &mut [f32]) -> bool {
    let n = v.len().max(1) as f32;
    let mean = v.iter().sum::<f32>() / n;
    let spread = (v.iter().map(|x| (x - mean).powi(2)).sum::<f32>() / n).sqrt();
    if spread < 1e-7 {
        return false;
    }
    v.iter_mut().for_each(|x| *x = (*x - mean) / spread);
    true
}

fn at_fraction(v: &[f32], pos: f64) -> f32 {
    let i = pos as usize;
    let t = (pos - i as f64) as f32;
    match (v.get(i), v.get(i + 1)) {
        (Some(a), Some(b)) => a + (b - a) * t,
        (Some(a), None) => *a,
        _ => 0.0,
    }
}

/// Try tempos up to `spread` around `period` and every start point; the best grid is the one whose
/// beats fall on the strongest onsets. Returns (mean onset on the beat, grid).
fn fit_grid(onset: &[f32], period: f64, spread: f64, steps: i32, phase_step: f64) -> (f32, Beats) {
    let mut best = (f32::MIN, Beats { period, first: 0.0 });
    for step in -steps..=steps {
        let period = period * (1.0 + spread * step as f64 / steps as f64);
        let beats = ((onset.len() as f64 / period) as usize).saturating_sub(1).max(1);
        for start in 0..(period / phase_step) as usize {
            let first = start as f64 * phase_step;
            let sum: f32 = (0..beats).map(|n| at_fraction(onset, first + n as f64 * period)).sum();
            let mean = sum / beats as f32;
            if mean > best.0 {
                best = (mean, Beats { period, first });
            }
        }
    }
    best
}

fn find_beats(pcm: &[f32], sr: f32, (min_bpm, max_bpm): (f64, f64)) -> Option<Beats> {
    let frames_per_min = sr as f64 / HOP as f64 * 60.0;
    let bands = onset_bands(pcm, sr);
    let frames = bands[0].0.len();

    // How well the rhythm repeats after half a beat, 1, 2, 4, 8, 16 and 32 beats. A wrong tempo may
    // fit one of these distances, but rarely all of them, and the long ones make the result exact.
    let longest_beat = frames_per_min / min_bpm;
    let spans: Vec<f64> =
        [0.5, 1.0, 2.0, 4.0, 8.0, 16.0, 32.0].into_iter().filter(|k| k * longest_beat < frames as f64 * 0.6).collect();
    let last_lag = (spans.last()? * longest_beat) as usize + 2;
    let mut repeats = vec![0.0f32; last_lag + 1];
    let mut heard = false;
    for (log, _) in &bands {
        let mut onset = log.clone();
        if !normalize(&mut onset) {
            continue;
        }
        heard = true;
        for (lag, total) in repeats.iter_mut().enumerate().take(frames) {
            let sum: f32 = onset.iter().zip(&onset[lag..]).map(|(a, b)| a * b).sum();
            *total += sum / (frames - lag) as f32;
        }
    }
    if !heard {
        return None;
    }

    const BPM_STEP: f64 = 0.04;
    let bpm_at = |i: usize| min_bpm + i as f64 * BPM_STEP;
    let scores: Vec<f32> = (0..=((max_bpm - min_bpm) / BPM_STEP).round() as usize)
        .map(|i| spans.iter().map(|k| at_fraction(&repeats, k * frames_per_min / bpm_at(i))).sum())
        .collect();
    let mut peaks: Vec<usize> = (0..scores.len())
        .filter(|&i| {
            let near = &scores[i.saturating_sub(20)..(i + 21).min(scores.len())];
            near.iter().all(|s| *s <= scores[i])
        })
        .collect();
    peaks.sort_by(|a, b| scores[*b].total_cmp(&scores[*a]));
    peaks.truncate(6);

    // Kick and snare decide where the beat is
    let mut onset: Vec<f32> =
        (0..frames).map(|i| 2.0 * bands[0].1[i] + 3.0 * bands[1].1[i] + bands[2].1[i]).collect();
    if !normalize(&mut onset) {
        return None;
    }
    // The rhythm of 2/3 or 3/4 of the tempo repeats almost as well, but its beats miss the hits
    let fits: Vec<(f32, f32, Beats)> = peaks
        .iter()
        .map(|&i| {
            let (hits, beats) = fit_grid(&onset, frames_per_min / bpm_at(i), 0.001, 10, 1.0);
            (scores[i], hits, beats)
        })
        .collect();
    let best_score = fits.iter().map(|f| f.0).fold(1e-6, f32::max);
    let best_hits = fits.iter().map(|f| f.1).fold(1e-6, f32::max);
    let rank = |f: &(f32, f32, Beats)| f.0 / best_score + f.1 / best_hits;
    let (_, _, rough) = fits.into_iter().max_by(|a, b| rank(a).total_cmp(&rank(b)))?;

    // Both ends of a one-octave range describe the same rhythm; the faster one is meant
    let mut period = rough.period;
    if frames_per_min / period < min_bpm * 1.004 && frames_per_min / period * 2.0 <= max_bpm * 1.004 {
        period /= 2.0;
    }
    Some(fit_grid(&onset, period, 0.0012, 60, 0.5).1)
}

/// Analyze BPM, musical key (Camelot), and beat timestamps directly from mono 11025 Hz PCM.
pub fn analyze_pcm_musical(pcm: &[f32], sr: f32) -> TrackMusicalAnalysis {
    analyze_pcm_in_range(pcm, sr, bpm_range())
}

fn analyze_pcm_in_range(pcm: &[f32], sr: f32, range: (f64, f64)) -> TrackMusicalAnalysis {
    // 1. Tempo and beat grid
    let frame_sec = HOP as f64 / sr as f64;
    let mut bpm = 0.0;
    let mut beat_times_sec = Vec::new();
    if let Some(beats) = find_beats(pcm, sr, range) {
        let interval = beats.period * frame_sec;
        bpm = 60.0 / interval;
        let first = beats.first * frame_sec;
        let total_sec = pcm.len() as f64 / sr as f64;
        beat_times_sec = (0..1024)
            .map(|n| first + n as f64 * interval)
            .take_while(|t| *t < total_sec)
            .map(|t| ((t * 1000.0).round() / 1000.0) as f32)
            .collect();
    }

    // 2. 12-bin chromagram across 3 octaves (C3..B5, 130.8 Hz..987.8 Hz) on up to 32 slices
    let mut chroma = [0.0f32; 12];
    let slice_len = 2048usize;
    if pcm.len() >= slice_len {
        let step = (pcm.len() / 28).max(slice_len);
        let mut p = 0usize;
        let mut slices = 0usize;
        while p + slice_len <= pcm.len() && slices < 28 {
            let sl = &pcm[p..p + slice_len];
            for (pc, total) in chroma.iter_mut().enumerate() {
                let mut e = 0.0f32;
                for oct in [0, 1, 2] {
                    // MIDI 48 = C3 (130.81 Hz)
                    let midi = 48 + oct * 12 + pc as i32;
                    let freq = 440.0 * 2.0f32.powf((midi as f32 - 69.0) / 12.0);
                    e += goertzel_energy(sl, sr, freq);
                }
                *total += e.sqrt();
            }
            p += step;
            slices += 1;
        }
    }

    let corr_profile = |prof: &[f32; 12], shift: usize| -> f32 {
        let mean_c = chroma.iter().sum::<f32>() / 12.0;
        let mean_p = prof.iter().sum::<f32>() / 12.0;
        let mut num = 0.0f32;
        let mut dc = 0.0f32;
        let mut dp = 0.0f32;
        for i in 0..12 {
            let a = chroma[(i + shift) % 12] - mean_c;
            let b = prof[i] - mean_p;
            num += a * b;
            dc += a * a;
            dp += b * b;
        }
        let denom = (dc * dp).sqrt();
        if denom > 1e-9 { num / denom } else { -1.0 }
    };

    let mut best_key_corr = -2.0f32;
    let mut best_key = "C".to_string();
    let mut best_camelot = "8B".to_string();
    for shift in 0..12 {
        let maj = corr_profile(&MAJOR_PROFILE, shift);
        if maj > best_key_corr {
            best_key_corr = maj;
            best_key = KEY_NAMES[shift].to_string();
            best_camelot = CAMELOT_MAJOR[shift].to_string();
        }
        let min = corr_profile(&MINOR_PROFILE, shift);
        if min > best_key_corr {
            best_key_corr = min;
            best_key = format!("{}m", KEY_NAMES[shift]);
            best_camelot = CAMELOT_MINOR[shift].to_string();
        }
    }

    TrackMusicalAnalysis {
        bpm,
        key: best_key,
        camelot: best_camelot,
        beat_times_sec,
    }
}

/// Fast (~120ms) FFmpeg 11025 Hz mono PCM decode + Pure-Rust BPM / Camelot Key / Beat extraction.
pub async fn analyze_track_musical(
    ffmpeg_path: &str,
    path: &Path,
) -> Result<TrackMusicalAnalysis, String> {
    if !path.exists() {
        return Err("Audio file not found.".into());
    }
    // Up to the first 90 s: plenty for BPM and key, and quick even for a set of an hour
    let samples = decode_mono(ffmpeg_path, path, None, 90, 11025)
        .await
        .map_err(|e| format!("Musical analysis FFmpeg failed: {}", e))?;
    if samples.is_empty() {
        return Err("Could not decode audio for BPM/Key analysis.".into());
    }
    if samples.len() < 3 * 11025 {
        return Err("The file is too short to measure BPM and key.".into());
    }
    tokio::task::spawn_blocking(move || analyze_pcm_musical(&samples, 11025.0)).await.map_err(|e| e.to_string())
}

/// A place worth a cue point.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AutoCue {
    pub name: String,
    pub start_sec: f64,
    pub num: i32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrackStructure {
    pub bpm: Option<f64>,
    pub initial_key: Option<String>,
    pub first_beat_sec: Option<f64>,
    /// Up to the end of the track
    pub beat_times_sec: Vec<f32>,
    /// Intro, Drop and Outro; one that the track does not have is left out.
    pub auto_cues: Vec<AutoCue>,
}

const STRUCTURE_RATE: u32 = 11025;

/// Loudness of the bass (below 150 Hz) and of everything, ten times a second.
#[derive(Default)]
struct BassCurve {
    bass: Vec<f32>,
    full: Vec<f32>,
    filter: (f32, f32),
    sums: (f32, f32),
    count: usize,
}

impl BassCurve {
    const FRAME: usize = 1102;
    const FRAME_SEC: f64 = Self::FRAME as f64 / STRUCTURE_RATE as f64;

    fn push(&mut self, samples: &[f32]) {
        let k = 1.0 - (-2.0 * PI * 150.0 / STRUCTURE_RATE as f32).exp();
        for &s in samples {
            self.filter.0 += k * (s - self.filter.0);
            self.filter.1 += k * (self.filter.0 - self.filter.1);
            self.sums.0 += self.filter.1 * self.filter.1;
            self.sums.1 += s * s;
            self.count += 1;
            if self.count == Self::FRAME {
                self.bass.push((self.sums.0 / Self::FRAME as f32).sqrt());
                self.full.push((self.sums.1 / Self::FRAME as f32).sqrt());
                (self.sums, self.count) = ((0.0, 0.0), 0);
            }
        }
    }

    /// Start of the drop and of the outro in seconds, accurate to one frame.
    fn drop_and_outro(&self) -> (Option<f64>, Option<f64>) {
        /// Frames looked at on each side of a change: about four seconds, two bars of most music
        const SPAN: usize = 40;
        let n = self.bass.len();
        let loudest = self.full.iter().copied().fold(0.0, f32::max);
        if n < 4 * SPAN || loudest < 1e-4 {
            return (None, None);
        }
        let mut sums = vec![0.0f64];
        for b in &self.bass {
            sums.push(sums[sums.len() - 1] + *b as f64);
        }
        let mean = |from: usize, to: usize| ((sums[to] - sums[from]) / (to - from) as f64) as f32;

        // Usual level of the loud parts
        let mut levels: Vec<f32> = (0..=n - SPAN).map(|i| mean(i, i + SPAN)).collect();
        levels.sort_by(f32::total_cmp);
        let strong = levels[levels.len() * 9 / 10];
        if strong < loudest * 0.02 {
            return (None, None); // no bass worth the name
        }
        let audible = |v: &f32| *v > loudest * 0.02;
        let opening = self.full.iter().position(audible).unwrap_or(0);
        let ending = self.full.iter().rposition(audible).map_or(n, |i| i + 1);

        // Drop: the bass was away for a while and then stays
        let step = |i: usize| {
            let (before, after) = (mean(i - SPAN, i), mean(i, i + SPAN));
            (before < strong * 0.4 && after > strong * 0.7).then_some(after - before)
        };
        let drop = (opening + SPAN..=n - SPAN).find(|i| step(*i).is_some()).map(|first| {
            let steps = (first..=n - SPAN).map_while(|i| step(i).map(|s| (i, s)));
            let at = steps.max_by(|a, b| a.1.total_cmp(&b.1).then(b.0.cmp(&a.0))).map_or(first, |s| s.0);
            // Between two kicks the change is spread out; the first strong frame near it is the hit
            (at.saturating_sub(10)..at + 10).find(|i| self.bass[*i] > strong * 0.6).unwrap_or(at)
        });

        // Outro: the bass is gone for good, yet the track goes on for at least two seconds
        let outro = self.bass.iter().rposition(|b| *b > strong * 0.5).map(|i| i + 1);
        let outro = outro.filter(|i| *i >= n * 3 / 4 && i + 20 <= ending);

        let seconds = |i: usize| i as f64 * Self::FRAME_SEC;
        (drop.map(seconds), outro.map(seconds))
    }
}

/// The beat within half a beat of `sec`, or `sec` itself where the grid does not reach.
fn nearest_beat(beats: &[f32], bpm: f64, sec: f64) -> f64 {
    // The change is somewhere inside its frame
    let middle = sec + BassCurve::FRAME_SEC / 2.0;
    let nearest = beats.iter().map(|b| *b as f64).min_by(|a, b| (a - middle).abs().total_cmp(&(b - middle).abs()));
    nearest.filter(|b| bpm > 0.0 && (b - middle).abs() <= 30.0 / bpm + 0.001).unwrap_or(sec)
}

fn track_structure(head: &[f32], curve: &BassCurve, total_sec: f64) -> TrackStructure {
    let mut found = analyze_pcm_musical(head, STRUCTURE_RATE as f32);
    extend_beat_grid(&mut found.beat_times_sec, found.bpm, total_sec);
    let beats = found.beat_times_sec;
    // Rounded to milliseconds, so the f32 does not show up as 0.20000000298
    let ms = |sec: f64| (sec * 1000.0).round() / 1000.0;
    let first_beat_sec = beats.first().map(|b| ms(*b as f64));
    let (drop, outro) = curve.drop_and_outro();
    let snap = |sec: Option<f64>| sec.map(|s| ms(nearest_beat(&beats, found.bpm, s)));
    let auto_cues = [("Intro", first_beat_sec), ("Drop", snap(drop)), ("Outro", snap(outro))]
        .into_iter()
        .zip(0..)
        .filter_map(|((name, start), num)| Some(AutoCue { name: name.into(), start_sec: start?, num }))
        .collect();
    let has_sound = head.iter().any(|s| s.abs() > 1e-4);
    TrackStructure {
        bpm: Some(found.bpm).filter(|b| *b > 0.0),
        initial_key: Some(found.key).filter(|_| has_sound),
        first_beat_sec,
        beat_times_sec: beats,
        auto_cues,
    }
}

/// Tempo, key, beat grid and cue points of a file. Tempo and key are the same as from `analyze_track_musical`.
#[tauri::command]
pub async fn analyze_track_structure(path: String) -> Result<TrackStructure, String> {
    let path = PathBuf::from(path);
    if !path.is_file() {
        return Err("Audio file not found.".into());
    }
    let ff = detect_ffmpeg().await.path.ok_or("FFmpeg not installed.")?;
    let rate = STRUCTURE_RATE as usize;
    let (mut head, mut curve, mut total) = (Vec::new(), BassCurve::default(), 0usize);
    stream_mono(&ff, &path, STRUCTURE_RATE, |samples| {
        let wanted = (90 * rate - head.len()).min(samples.len());
        head.extend_from_slice(&samples[..wanted]);
        curve.push(samples);
        total += samples.len();
    })
    .await?;
    if total < 3 * rate {
        return Err("The file is too short to measure BPM and key.".into());
    }
    tokio::task::spawn_blocking(move || track_structure(&head, &curve, total as f64 / rate as f64))
        .await
        .map_err(|e| e.to_string())
}

/// Continue the constant-tempo beat grid past the analyzed 90 s up to the end of the track.
pub fn extend_beat_grid(beats: &mut Vec<f32>, bpm: f64, total_sec: f64) {
    let Some(&first) = beats.first().filter(|_| bpm > 0.0) else { return };
    let interval = 60.0 / bpm;
    while beats.len() < MAX_WAV_MARKERS {
        // Computed from the first beat so rounding errors never add up
        let t = first as f64 + beats.len() as f64 * interval;
        if t >= total_sec {
            break;
        }
        beats.push(((t * 1000.0).round() / 1000.0) as f32);
    }
}

const MAX_WAV_MARKERS: usize = 4096;

/// Append standard RIFF `cue ` + `LIST/adtl/labl` beat markers to an exported WAV file.
/// Adobe Premiere Pro, Audition, Reaper, and DaVinci Resolve natively read these chunks and render
/// beat markers directly on the audio clip with zero plugins!
pub fn append_wav_beat_markers(
    wav_path: &Path,
    beat_times_sec: &[f32],
    sample_rate: u32,
) -> Result<(), String> {
    if beat_times_sec.is_empty() {
        return Ok(());
    }
    let mut file = std::fs::OpenOptions::new().read(true).write(true).open(wav_path).map_err(|e| e.to_string())?;
    let len = file.metadata().map_err(|e| e.to_string())?.len();
    let mut head = [0u8; 12];
    if len < 44 || file.read_exact(&mut head).is_err() || &head[..4] != b"RIFF" || &head[8..] != b"WAVE" {
        return Err("Not a valid RIFF WAVE file".into());
    }

    let count = beat_times_sec.len().min(MAX_WAV_MARKERS) as u32;
    // 1. Build `cue ` chunk: 4 bytes count + 24 bytes per CuePoint
    let cue_payload_len = 4 + count * 24;
    let mut cue_chunk = Vec::with_capacity(8 + cue_payload_len as usize);
    cue_chunk.extend_from_slice(b"cue ");
    cue_chunk.extend_from_slice(&cue_payload_len.to_le_bytes());
    cue_chunk.extend_from_slice(&count.to_le_bytes());
    for (idx, &t_sec) in beat_times_sec.iter().take(count as usize).enumerate() {
        let cue_id = (idx as u32) + 1;
        let sample_pos = ((t_sec.max(0.0) as f64) * sample_rate as f64).round() as u32;
        cue_chunk.extend_from_slice(&cue_id.to_le_bytes());     // dwName (ID)
        cue_chunk.extend_from_slice(&sample_pos.to_le_bytes()); // dwPosition
        cue_chunk.extend_from_slice(b"data");                   // fccChunk
        cue_chunk.extend_from_slice(&0u32.to_le_bytes());       // dwChunkStart
        cue_chunk.extend_from_slice(&0u32.to_le_bytes());       // dwBlockStart
        cue_chunk.extend_from_slice(&sample_pos.to_le_bytes()); // dwSampleOffset
    }

    // 2. Build `LIST` (`adtl`) chunk containing `labl` subchunks ("Beat 1", "Beat 2", ...).
    //    Bars are not detected, so no label claims to know where one starts.
    let mut adtl_body = Vec::new();
    adtl_body.extend_from_slice(b"adtl");
    for idx in 0..count {
        let cue_id = idx + 1;
        let label = format!("Beat {}\0", cue_id);
        let label_bytes = label.as_bytes();
        let sub_len = 4 + label_bytes.len() as u32;
        adtl_body.extend_from_slice(b"labl");
        adtl_body.extend_from_slice(&sub_len.to_le_bytes());
        adtl_body.extend_from_slice(&cue_id.to_le_bytes());
        adtl_body.extend_from_slice(label_bytes);
        if sub_len % 2 == 1 {
            adtl_body.push(0);
        }
    }
    let mut list_chunk = Vec::with_capacity(8 + adtl_body.len());
    list_chunk.extend_from_slice(b"LIST");
    list_chunk.extend_from_slice(&(adtl_body.len() as u32).to_le_bytes());
    list_chunk.extend_from_slice(&adtl_body);

    // Only the end and the size field are written: a long WAV may be larger than the memory
    let padding = (len % 2) as usize; // chunks start at even positions
    let added = [&[0u8][..padding], &cue_chunk, &list_chunk].concat();
    let riff_size = u32::try_from(len + added.len() as u64 - 8).map_err(|_| "The WAV file is too long for markers.")?;
    file.seek(SeekFrom::End(0))
        .and_then(|_| file.write_all(&added))
        .and_then(|_| file.seek(SeekFrom::Start(4)))
        .and_then(|_| file.write_all(&riff_size.to_le_bytes()))
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 120 BPM with the first beat at 0.2 s: hi-hats all the time, kick and bass only within `bass`.
    fn arranged(secs: f64, bass: &[(f64, f64)]) -> TrackStructure {
        let mut noise = Noise(7);
        let pcm: Vec<f32> = (0..(secs * SR as f64) as usize)
            .map(|i| {
                let t = i as f64 / SR as f64;
                let since = (t - 0.2).rem_euclid(0.5) as f32;
                let hat = noise.next() * 0.15 * (-since * 60.0).exp();
                let on = bass.iter().any(|(from, to)| (*from..*to).contains(&t));
                let kick = if on { (2.0 * PI * 55.0 * since).sin() * 0.8 * (-since * 9.0).exp() } else { 0.0 };
                hat + kick
            })
            .collect();
        let mut curve = BassCurve::default();
        pcm.chunks(1777).for_each(|c| curve.push(c));
        track_structure(&pcm[..pcm.len().min(90 * SR as usize)], &curve, secs)
    }

    fn cue(found: &TrackStructure, name: &str) -> Option<(f64, i32)> {
        found.auto_cues.iter().find(|c| c.name == name).map(|c| (c.start_sec, c.num))
    }

    #[test]
    fn structure_finds_intro_drop_and_outro() {
        let found = arranged(120.0, &[(16.2, 60.2), (70.2, 104.2)]);
        assert!((found.bpm.unwrap() - 120.0).abs() < 0.1, "{:?}", found.bpm);
        let near = |name: &str, sec: f64, num: i32| {
            let (at, n) = cue(&found, name).unwrap_or_else(|| panic!("no {name}: {:?}", found.auto_cues));
            assert!((at - sec).abs() < 0.06 && n == num, "{name} at {at}, not {sec}");
        };
        near("Intro", 0.2, 0);
        near("Drop", 16.2, 1);
        near("Outro", 104.2, 2);
        assert_eq!(found.first_beat_sec, cue(&found, "Intro").map(|c| c.0));
        assert!(*found.beat_times_sec.last().unwrap() > 119.0);
    }

    #[test]
    fn structure_leaves_out_what_is_not_there() {
        // Bass from the first to the last second: the drop is the return after the break
        let found = arranged(100.0, &[(0.0, 40.2), (56.2, 100.0)]);
        assert!((cue(&found, "Drop").unwrap().0 - 56.2).abs() < 0.06, "{:?}", found.auto_cues);
        assert_eq!(cue(&found, "Outro"), None);
        let steady = arranged(60.0, &[(0.0, 60.0)]);
        assert_eq!(steady.auto_cues.iter().map(|c| c.name.as_str()).collect::<Vec<_>>(), ["Intro"]);
        let hats = arranged(60.0, &[]);
        assert_eq!(cue(&hats, "Drop").or(cue(&hats, "Outro")), None);

        let mut curve = BassCurve::default();
        let silence = vec![0.0; 40 * SR as usize];
        curve.push(&silence);
        let json = serde_json::to_value(track_structure(&silence, &curve, 40.0)).unwrap();
        let nothing = serde_json::json!({"bpm": null, "initialKey": null, "firstBeatSec": null, "beatTimesSec": [], "autoCues": []});
        assert_eq!(json, nothing);
    }

    #[test]
    fn test_bpm_and_key_detection_on_synth_120bpm_a_minor() {
        let sr = 11025.0f32;
        let secs = 10.0f32;
        let n = (sr * secs) as usize;
        let mut pcm = vec![0.0f32; n];
        // A minor triad (A3=220, C4=261.63, E4=329.63) pulsed at 120 BPM (every 0.5s)
        for i in 0..n {
            let t = i as f32 / sr;
            let beat_phase = t % 0.5;
            let env = (-beat_phase * 14.0).exp();
            let chord = (2.0 * PI * 220.0 * t).sin()
                + (2.0 * PI * 261.63 * t).sin()
                + (2.0 * PI * 329.63 * t).sin();
            pcm[i] = chord * 0.25 * env;
        }
        let res = analyze_pcm_musical(&pcm, sr);
        assert!((res.bpm - 120.0).abs() <= 0.1, "Expected ~120 BPM, got {}", res.bpm);
        assert_eq!(res.key, "Am");
        assert_eq!(res.camelot, "8A");
        assert!(res.beat_times_sec.len() >= 15);
    }

    #[test]
    fn test_beat_grid_extends_to_track_end() {
        let mut beats = vec![0.25, 0.75, 1.25];
        extend_beat_grid(&mut beats, 120.0, 240.0);
        assert_eq!(beats.len(), 480);
        assert_eq!(*beats.last().unwrap(), 239.75);
    }

    #[test]
    fn test_append_wav_beat_markers_updates_riff_header() {
        let dir = tempfile::tempdir().unwrap();
        let wav = dir.path().join("test.wav");
        // Minimal valid 44-byte RIFF WAVE header + 16 bytes data
        let mut raw = Vec::new();
        raw.extend_from_slice(b"RIFF");
        raw.extend_from_slice(&52u32.to_le_bytes());
        raw.extend_from_slice(b"WAVEfmt ");
        raw.extend_from_slice(&16u32.to_le_bytes());
        raw.extend_from_slice(&[1, 0, 1, 0, 0x80, 0xBB, 0, 0, 0, 0x77, 1, 0, 2, 0, 16, 0]);
        raw.extend_from_slice(b"data");
        raw.extend_from_slice(&16u32.to_le_bytes());
        raw.extend_from_slice(&[0u8; 16]);
        std::fs::write(&wav, &raw).unwrap();

        append_wav_beat_markers(&wav, &[0.5, 1.0, 1.5, 2.0], 48000).unwrap();
        let out = std::fs::read(&wav).unwrap();
        assert!(out.windows(4).any(|w| w == b"cue "));
        assert!(out.windows(4).any(|w| w == b"adtl"));
        assert!(out.windows(4).any(|w| w == b"labl"));
        assert!(out.windows(7).any(|w| w == b"Beat 4\0") && !out.windows(4).any(|w| w == b"Bar "));
        let riff_len = u32::from_le_bytes([out[4], out[5], out[6], out[7]]) as usize;
        assert_eq!(riff_len, out.len() - 8);
    }

    /// The method used before, kept to compare results on the same signals.
    fn old_bpm(pcm: &[f32], sr: f32) -> f64 {
        let frame_rate = sr / 128.0;
        let level: Vec<f32> =
            pcm.chunks_exact(128).map(|c| (c.iter().map(|s| s * s).sum::<f32>() / 128.0).sqrt()).collect();
        let onset = rises(&level);
        let min_lag = ((frame_rate * 60.0) / 180.0).floor().max(12.0) as usize;
        let max_lag = ((frame_rate * 60.0) / 70.0).ceil() as usize;
        let score = |lag: usize| {
            let corr: f32 = onset.iter().zip(&onset[lag..]).map(|(a, b)| a * b).sum();
            let bpm = (frame_rate * 60.0) / lag as f32;
            corr / (onset.len() - lag) as f32 * (0.75 + 0.25 * (-0.5 * ((bpm - 122.0) / 38.0).powi(2)).exp())
        };
        let best = (min_lag..=max_lag).max_by(|a, b| score(*a).total_cmp(&score(*b))).unwrap();
        let (y0, y1, y2) = (score(best - 1), score(best), score(best + 1));
        let lag = best as f32 + 0.5 * (y0 - y2) / (y0 - 2.0 * y1 + y2);
        ((frame_rate * 60.0 / lag * 2.0).round() / 2.0) as f64
    }

    const SR: f32 = 11025.0;
    /// Beat of the first hit in every test signal, in seconds.
    const START: f64 = 0.2;

    struct Noise(u32);
    impl Noise {
        fn next(&mut self) -> f32 {
            self.0 ^= self.0 << 13;
            self.0 ^= self.0 >> 17;
            self.0 ^= self.0 << 5;
            self.0 as f32 / u32::MAX as f32 * 2.0 - 1.0
        }
    }

    /// One bar per style: kick, snare, hi-hat and bass positions in beats.
    fn pattern(style: &str) -> Vec<(f64, char)> {
        let hats = |step: f64| (0..(4.0 / step) as usize).map(move |i| (i as f64 * step, 'h'));
        let on = |kind: char, at: &[f64]| at.iter().map(|b| (*b, kind)).collect::<Vec<_>>();
        let mut bar = match style {
            "house" => [on('k', &[0., 1., 2., 3.]), on('s', &[1., 3.]), on('h', &[0.5, 1.5, 2.5, 3.5])].concat(),
            "techno" => [on('k', &[0., 1., 2., 3.]), on('b', &[0.5, 0.75, 1.5, 1.75, 2.5, 2.75, 3.5, 3.75])].concat(),
            "swing" => {
                [on('k', &[0., 1., 2., 3.]), on('s', &[1., 3.]), on('h', &[0., 0.66, 1., 1.66, 2., 2.66, 3., 3.66])].concat()
            }
            "dnb" => [on('k', &[0., 2.5]), on('s', &[1., 3.])].concat(),
            "trap" => [on('k', &[0., 1.5, 3.25]), on('s', &[2.])].concat(),
            "broken" => [on('k', &[0., 0.75, 2.25, 3.5]), on('s', &[1., 3.]), on('h', &[1.75, 2.75])].concat(),
            "garage" => [on('k', &[0., 2.66]), on('s', &[1., 3.]), on('h', &[0.5, 0.83, 1.5, 1.83, 2.5, 2.83, 3.5, 3.83])].concat(),
            "hiphop" => [on('k', &[0., 1.66, 2.]), on('s', &[1., 3.]), on('h', &[0., 0.6, 1., 1.6, 2., 2.6, 3., 3.6])].concat(),
            _ => unreachable!(),
        };
        match style {
            "techno" => bar.extend(hats(0.25)),
            "dnb" | "trap" | "broken" => bar.extend(hats(0.5)),
            _ => {}
        }
        bar
    }

    fn drums(style: &str, bpm: f64, secs: f64, noise: f32, jitter: f64) -> Vec<f32> {
        let mut rnd = Noise(0x9E37_79B9 ^ (bpm * 100.0) as u32 ^ (style.len() as u32) << 20);
        let mut pcm: Vec<f32> = (0..(SR as f64 * secs) as usize).map(|_| rnd.next() * noise).collect();
        let (beat, bar) = (60.0 / bpm, pattern(style));
        let mut start = START;
        while start < secs {
            for (at, kind) in &bar {
                let first = ((start + at * beat + rnd.next() as f64 * jitter) * SR as f64) as usize;
                for i in 0..(SR * 0.12) as usize {
                    let Some(out) = pcm.get_mut(first + i) else { break };
                    let t = i as f32 / SR;
                    *out += match kind {
                        'k' => (2.0 * PI * (50.0 * t + 1.5 * (1.0 - (-t * 40.0).exp()))).sin() * (-t * 22.0).exp(),
                        's' => (rnd.next() + 0.5 * (2.0 * PI * 190.0 * t).sin()) * (-t * 28.0).exp() * 0.8,
                        'b' => (2.0 * PI * 70.0 * t).sin() * (-t * 8.0).exp() * 0.5,
                        _ => rnd.next() * (-t * 90.0).exp() * 0.4,
                    };
                }
            }
            start += 4.0 * beat;
        }
        pcm
    }

    #[test]
    fn test_bpm_on_signals_with_known_tempo() {
        let set: &[(&str, &[f64])] = &[
            ("house", &[100.0, 120.0, 124.0, 125.0, 127.5, 128.0, 133.0]),
            ("techno", &[128.0, 132.3, 140.0, 150.0]),
            ("swing", &[118.0, 126.5, 128.0]),
            ("dnb", &[87.0, 170.0, 172.0, 174.0]),
            ("trap", &[70.0, 140.0, 145.0, 160.0]),
            ("broken", &[118.0, 128.0, 140.0]),
            ("garage", &[130.0, 134.7]),
            ("hiphop", &[90.0, 93.4, 104.0]),
        ];
        let mut cases = Vec::new();
        for (style, tempos) in set {
            for bpm in *tempos {
                for (noise, jitter) in [(0.005, 0.0), (0.25, 0.005)] {
                    cases.push((*style, *bpm, noise, jitter));
                }
            }
        }
        let workers = std::thread::available_parallelism().map_or(4, |n| n.get()).min(6);
        let chunk = cases.len().div_ceil(workers);
        // (tempo in range, old result, new result, distance of the grid from the real beats)
        let results: Vec<_> = std::thread::scope(|scope| {
            let running: Vec<_> = cases
                .chunks(chunk)
                .map(|part| {
                    scope.spawn(move || {
                        part.iter()
                            .map(|&(style, bpm, noise, jitter)| {
                                let pcm = drums(style, bpm, 90.0, noise, jitter);
                                let new = analyze_pcm_in_range(&pcm, SR, (88.0, 176.0));
                                let expected = if bpm < 88.0 { bpm * 2.0 } else { bpm };
                                let beat = 60.0 / expected;
                                let last = *new.beat_times_sec.last().unwrap() as f64;
                                let off = ((last - START + beat / 2.0).rem_euclid(beat) - beat / 2.0).abs();
                                (style, noise, bpm, expected, old_bpm(&pcm, SR), new.bpm, off)
                            })
                            .collect::<Vec<_>>()
                    })
                })
                .collect();
            running.into_iter().flat_map(|t| t.join().unwrap()).collect()
        });

        let count = |limit: f64, pick: &dyn Fn(f64, f64) -> f64| {
            results.iter().filter(|r| (pick(r.4, r.5) - r.3).abs().min((pick(r.4, r.5) - r.2).abs()) <= limit).count()
        };
        println!(
            "{} signals | within 0.1 BPM: old {}, new {} | within 1 BPM: old {}, new {}",
            results.len(), count(0.1, &|o, _| o), count(0.1, &|_, n| n), count(1.0, &|o, _| o), count(1.0, &|_, n| n),
        );
        let wrong: Vec<_> = results.iter().filter(|r| (r.5 - r.3).abs() > 0.05).collect();
        println!("wrong: {wrong:?}");
        println!("largest grid error: {:.0} ms", results.iter().map(|r| r.6).fold(0.0, f64::max) * 1000.0);
        assert!(wrong.is_empty(), "{wrong:?}");
        assert!(results.iter().all(|r| r.6 < 0.035), "beats drift: {results:?}");
    }

    #[test]
    fn test_bpm_range_moves_the_result_by_an_octave() {
        let pcm = drums("trap", 140.0, 40.0, 0.005, 0.0);
        for (range, want) in [((88.0, 176.0), 140.0), ((70.0, 140.0), 140.0), ((60.0, 120.0), 70.0)] {
            let bpm = analyze_pcm_in_range(&pcm, SR, range).bpm;
            assert!((bpm - want).abs() < 0.1, "{range:?}: {bpm}");
        }
        assert_eq!(parse_bpm_range("70-140"), Some((70, 140)));
        assert_eq!(parse_bpm_range(" 88 - 176 "), Some((88, 176)));
        for bad in ["", "100", "100-150", "140-70", "a-b", "0-9999"] {
            assert_eq!(parse_bpm_range(bad), None, "{bad}");
        }
    }

    #[test]
    fn test_silence_and_very_short_audio_have_no_tempo() {
        for len in [0, 100, 40_000] {
            let res = analyze_pcm_in_range(&vec![0.0; len], SR, (88.0, 176.0));
            assert!(res.bpm == 0.0 && res.beat_times_sec.is_empty());
        }
    }
}
