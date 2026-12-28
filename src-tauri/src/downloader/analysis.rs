use serde::{Deserialize, Serialize};
use std::f32::consts::PI;
use std::path::Path;
use tokio::process::Command;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW_LOW_PRIO: u32 = 0x08000000 | 0x00004000;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrackMusicalAnalysis {
    pub bpm: f32,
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

/// Analyze BPM, musical key (Camelot), and beat timestamps directly from mono 11025 Hz PCM.
pub fn analyze_pcm_musical(pcm: &[f32], sr: f32) -> TrackMusicalAnalysis {
    if pcm.len() < (sr as usize * 3) {
        return TrackMusicalAnalysis {
            bpm: 120.0,
            key: "C".into(),
            camelot: "8B".into(),
            beat_times_sec: vec![],
        };
    }

    // 1. Onset energy envelope (hop = 128 samples -> ~86.13 Hz frame rate at 11025 Hz for high BPM precision)
    let hop = 128usize;
    let frame_rate = sr / hop as f32;
    let mut energies = Vec::with_capacity(pcm.len() / hop);
    let mut pos = 0usize;
    while pos + hop <= pcm.len() {
        let mut sum = 0.0f32;
        for &s in &pcm[pos..pos + hop] {
            sum += s * s;
        }
        energies.push((sum / hop as f32).sqrt());
        pos += hop;
    }

    // Half-wave rectified first-order difference = onset strength
    let mut onset = vec![0.0f32; energies.len()];
    for i in 1..energies.len() {
        onset[i] = (energies[i] - energies[i - 1]).max(0.0);
    }

    // Autocorrelation over 70..=180 BPM with parabolic peak refinement
    let min_lag = ((frame_rate * 60.0) / 180.0).floor().max(12.0) as usize;
    let max_lag = ((frame_rate * 60.0) / 70.0).ceil().min((onset.len() / 2) as f32) as usize;
    let mut scores = vec![0.0f32; max_lag + 2];
    let mut best_lag = min_lag;
    let mut best_score = -1.0f32;
    for lag in min_lag..=max_lag {
        let mut corr = 0.0f32;
        let lim = onset.len() - lag;
        for i in 0..lim {
            corr += onset[i] * onset[i + lag];
        }
        let bpm_cand = (frame_rate * 60.0) / lag as f32;
        let prior = (-0.5 * ((bpm_cand - 122.0) / 38.0).powi(2)).exp();
        let score = (corr / lim.max(1) as f32) * (0.75 + 0.25 * prior);
        scores[lag] = score;
        if score > best_score {
            best_score = score;
            best_lag = lag;
        }
    }
    let refined_lag = if best_lag > min_lag && best_lag < max_lag {
        let y0 = scores[best_lag - 1];
        let y1 = scores[best_lag];
        let y2 = scores[best_lag + 1];
        let denom = y0 - 2.0 * y1 + y2;
        if denom.abs() > 1e-9 {
            best_lag as f32 + 0.5 * (y0 - y2) / denom
        } else {
            best_lag as f32
        }
    } else {
        best_lag as f32
    };
    let raw_bpm = (frame_rate * 60.0) / refined_lag.max(1.0);
    let bpm = (raw_bpm * 2.0).round() / 2.0; // snap to 0.5 BPM

    // Find strongest phase offset for beat grid
    let period_frames = (frame_rate * 60.0) / bpm.max(60.0);
    let p_int = period_frames.round().max(1.0) as usize;
    let mut best_phase = 0usize;
    let mut best_phase_sum = -1.0f32;
    for ph in 0..p_int.min(onset.len()) {
        let mut s = 0.0f32;
        let mut idx = ph;
        while idx < onset.len() {
            s += onset[idx];
            idx += p_int;
        }
        if s > best_phase_sum {
            best_phase_sum = s;
            best_phase = ph;
        }
    }
    let mut beat_times_sec = Vec::new();
    let total_sec = pcm.len() as f32 / sr;
    let beat_interval = 60.0 / bpm.max(60.0);
    let mut t = best_phase as f32 / frame_rate;
    while t < total_sec && beat_times_sec.len() < 1024 {
        beat_times_sec.push((t * 1000.0).round() / 1000.0);
        t += beat_interval;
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
            for pc in 0..12 {
                let mut e = 0.0f32;
                for oct in [0, 1, 2] {
                    // MIDI 48 = C3 (130.81 Hz)
                    let midi = 48 + oct * 12 + pc as i32;
                    let freq = 440.0 * 2.0f32.powf((midi as f32 - 69.0) / 12.0);
                    e += goertzel_energy(sl, sr, freq);
                }
                chroma[pc] += e.sqrt();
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
    let mut cmd = Command::new(ffmpeg_path);
    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW_LOW_PRIO);
    cmd.kill_on_drop(true);
    // Analyze up to first 90s (plenty for rock-solid BPM + Key, keeps decode <120ms even for 1-hr sets)
    cmd.args([
        "-nostdin",
        "-hide_banner",
        "-loglevel",
        "error",
        "-threads",
        "2",
        "-t",
        "90",
        "-i",
    ])
    .arg(path)
    .args(["-vn", "-ac", "1", "-ar", "11025", "-f", "f32le", "pipe:1"]);

    let out = cmd
        .output()
        .await
        .map_err(|e| format!("Musical analysis FFmpeg failed: {}", e))?;
    if !out.status.success() || out.stdout.len() < 4096 {
        return Err("Could not decode audio for BPM/Key analysis.".into());
    }
    let raw = out.stdout;
    tokio::task::spawn_blocking(move || {
        let mut samples = Vec::with_capacity(raw.len() / 4);
        for chunk in raw.chunks_exact(4) {
            samples.push(f32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]));
        }
        analyze_pcm_musical(&samples, 11025.0)
    })
    .await
    .map_err(|e| e.to_string())
}

/// Continue the constant-tempo beat grid past the analyzed 90 s up to the end of the track.
pub fn extend_beat_grid(beats: &mut Vec<f32>, bpm: f32, total_sec: f64) {
    let Some(&first) = beats.first() else { return };
    let interval = 60.0 / bpm.max(60.0) as f64;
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

/// Append standard RIFF `cue ` + `LIST/adtl/labl` beat/downbeat markers to an exported WAV file.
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
    let mut data = std::fs::read(wav_path).map_err(|e| e.to_string())?;
    if data.len() < 44 || &data[0..4] != b"RIFF" || &data[8..12] != b"WAVE" {
        return Err("Not a valid RIFF WAVE file".into());
    }
    // Ensure even byte alignment before appending RIFF chunks
    if data.len() % 2 == 1 {
        data.push(0);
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

    // 2. Build `LIST` (`adtl`) chunk containing `labl` subchunks ("Bar 1", "Beat", ...)
    let mut adtl_body = Vec::new();
    adtl_body.extend_from_slice(b"adtl");
    for idx in 0..count {
        let cue_id = idx + 1;
        let label = if idx % 4 == 0 {
            format!("Bar {}\0", (idx / 4) + 1)
        } else {
            format!("Beat {}\0", (idx % 4) + 1)
        };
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

    data.extend_from_slice(&cue_chunk);
    data.extend_from_slice(&list_chunk);

    // Update top-level RIFF size (total_len - 8)
    let riff_size = (data.len() - 8) as u32;
    data[4..8].copy_from_slice(&riff_size.to_le_bytes());
    std::fs::write(wav_path, &data).map_err(|e| e.to_string())?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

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
        assert!((res.bpm - 120.0).abs() <= 2.0, "Expected ~120 BPM, got {}", res.bpm);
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
        let riff_len = u32::from_le_bytes([out[4], out[5], out[6], out[7]]) as usize;
        assert_eq!(riff_len, out.len() - 8);
    }
}
