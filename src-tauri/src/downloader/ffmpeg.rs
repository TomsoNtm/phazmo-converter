use crate::models::{AudioFormat, AudioQuality, FfmpegDownloadEvent, FfmpegStatus, StreamCodec};
use crate::universal::checksum;
use futures::StreamExt;
use reqwest::Client;
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use thiserror::Error;
use tokio::io::AsyncWriteExt;
use tokio::process::Command;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x08000000;

#[derive(Debug, Error)]
pub enum FfmpegError {
    #[error("FFmpeg was not found. Install it from the bar at the top.")]
    NotFound,
    #[error("Network error while downloading FFmpeg: {0}")]
    Http(#[from] reqwest::Error),
    #[error("File error: {0}")]
    Io(#[from] std::io::Error),
    #[error("Could not unpack the FFmpeg archive: {0}")]
    Zip(#[from] zip::result::ZipError),
    #[error("The FFmpeg download could not be verified: {0}")]
    Checksum(String),
    #[error("FFmpeg failed: {0}")]
    ProcessFailed(String),
}

pub fn app_bin_dir() -> PathBuf {
    dirs::config_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join("SoundDrop")
        .join("bin")
}

pub fn local_ffmpeg_path() -> PathBuf {
    #[cfg(target_os = "windows")]
    {
        app_bin_dir().join("ffmpeg.exe")
    }
    #[cfg(not(target_os = "windows"))]
    {
        app_bin_dir().join("ffmpeg")
    }
}

static FFMPEG_CACHE: std::sync::OnceLock<tokio::sync::RwLock<Option<FfmpegStatus>>> =
    std::sync::OnceLock::new();

pub async fn invalidate_ffmpeg_cache() {
    if let Some(lock) = FFMPEG_CACHE.get() {
        *lock.write().await = None;
    }
}

/// Find ffmpeg either in our local app bin dir or in system PATH (cached in RAM after first success).
pub async fn detect_ffmpeg() -> FfmpegStatus {
    let cache = FFMPEG_CACHE.get_or_init(|| tokio::sync::RwLock::new(None));
    if let Some(ref cached) = *cache.read().await {
        if cached.available {
            return cached.clone();
        }
    }

    let local = local_ffmpeg_path();
    if local.exists() {
        if let Some(ver) = probe_version(&local).await {
            let st = FfmpegStatus {
                available: true,
                path: Some(local.to_string_lossy().to_string()),
                version: Some(ver),
            };
            *cache.write().await = Some(st.clone());
            return st;
        }
    }

    let sys = PathBuf::from("ffmpeg");
    if let Some(ver) = probe_version(&sys).await {
        let st = FfmpegStatus {
            available: true,
            path: Some("ffmpeg".into()),
            version: Some(ver),
        };
        *cache.write().await = Some(st.clone());
        return st;
    }

    FfmpegStatus {
        available: false,
        path: None,
        version: None,
    }
}

async fn probe_version(path: &Path) -> Option<String> {
    let mut cmd = Command::new(path);
    cmd.arg("-version");
    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);
    cmd.kill_on_drop(true);

    let out = cmd.output().await.ok()?;
    if !out.status.success() {
        return None;
    }
    let first_line = String::from_utf8_lossy(&out.stdout)
        .lines()
        .next()
        .unwrap_or("")
        .to_string();
    Some(first_line)
}

/// Builds of FFmpeg and the SHA-256 lists their authors publish.
const FFMPEG_SOURCES: [(&str, &str); 2] = [
    (
        "https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip",
        "https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip.sha256",
    ),
    (
        "https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl.zip",
        "https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/checksums.sha256",
    ),
];

/// Download a standalone Windows ffmpeg.exe into %APPDATA%/SoundDrop/bin/ffmpeg.exe
pub async fn download_ffmpeg<F>(http: &Client, on_progress: F) -> Result<PathBuf, FfmpegError>
where
    F: FnMut(FfmpegDownloadEvent),
{
    install_ffmpeg_from(http, &FFMPEG_SOURCES, local_ffmpeg_path(), on_progress).await
}

/// The old ffmpeg.exe is replaced only by a file from an archive that matches its checksum.
async fn install_ffmpeg_from<F>(
    http: &Client,
    sources: &[(&str, &str)],
    target_exe: PathBuf,
    mut on_progress: F,
) -> Result<PathBuf, FfmpegError>
where
    F: FnMut(FfmpegDownloadEvent),
{
    let bin_dir = target_exe.parent().map(Path::to_path_buf).unwrap_or_default();
    tokio::fs::create_dir_all(&bin_dir).await?;

    let mut last_err: Option<FfmpegError> = None;
    for &(url, sums_url) in sources {
        on_progress(FfmpegDownloadEvent {
            stage: "downloading".into(),
            progress: 0.0,
            message: "Downloading FFmpeg...".into(),
        });

        let file_name = url.rsplit('/').next().unwrap_or_default();
        let wanted_sum = match checksum::published_sum(http, sums_url, file_name).await {
            Ok(sum) => sum,
            Err(e) => {
                last_err = Some(FfmpegError::Checksum(e));
                continue;
            }
        };

        let resp = match http.get(url).send().await {
            Ok(r) if r.status().is_success() => r,
            Ok(r) => {
                last_err = Some(FfmpegError::ProcessFailed(format!("HTTP {}", r.status())));
                continue;
            }
            Err(e) => {
                last_err = Some(FfmpegError::Http(e));
                continue;
            }
        };

        let total = resp.content_length().unwrap_or(0);
        let zip_path = bin_dir.join(format!("ffmpeg_download_{}.zip", uuid::Uuid::new_v4()));
        let mut file = match tokio::fs::File::create(&zip_path).await {
            Ok(f) => f,
            Err(e) => {
                last_err = Some(FfmpegError::Io(e));
                continue;
            }
        };
        let mut stream = resp.bytes_stream();
        let mut hasher = Sha256::new();
        let mut downloaded: u64 = 0;
        let mut stream_failed = false;

        while let Some(chunk) = stream.next().await {
            let bytes = match chunk {
                Ok(b) => b,
                Err(e) => {
                    last_err = Some(FfmpegError::Http(e));
                    stream_failed = true;
                    break;
                }
            };
            if let Err(e) = file.write_all(&bytes).await {
                last_err = Some(FfmpegError::Io(e));
                stream_failed = true;
                break;
            }
            hasher.update(&bytes);
            downloaded += bytes.len() as u64;
            if total > 0 {
                let pct = (downloaded as f32 / total as f32) * 90.0;
                on_progress(FfmpegDownloadEvent {
                    stage: "downloading".into(),
                    progress: pct,
                    message: format!(
                        "Downloading FFmpeg... {:.1} / {:.1} MB",
                        downloaded as f64 / 1_048_576.0,
                        total as f64 / 1_048_576.0
                    ),
                });
            }
        }
        let flush_res = file.flush().await;
        drop(file);
        if stream_failed {
            let _ = tokio::fs::remove_file(&zip_path).await;
            continue;
        }
        if let Err(e) = flush_res {
            let _ = tokio::fs::remove_file(&zip_path).await;
            last_err = Some(FfmpegError::Io(e));
            continue;
        }
        if checksum::hex(&hasher.finalize()) != wanted_sum {
            let _ = tokio::fs::remove_file(&zip_path).await;
            last_err = Some(FfmpegError::Checksum("the file does not match its published checksum".into()));
            continue;
        }

        on_progress(FfmpegDownloadEvent {
            stage: "extracting".into(),
            progress: 92.0,
            message: "Unpacking ffmpeg.exe...".into(),
        });

        let zip_path_clone = zip_path.clone();
        let target_clone = target_exe.clone();
        let extract_res = tokio::task::spawn_blocking(move || -> Result<(), FfmpegError> {
            let f = std::fs::File::open(&zip_path_clone)?;
            let mut archive = zip::ZipArchive::new(f)?;
            for i in 0..archive.len() {
                let mut entry = archive.by_index(i)?;
                let name = entry.name().replace('\\', "/");
                if name.ends_with("/bin/ffmpeg.exe") || name == "ffmpeg.exe" {
                    let tmp_exe = target_clone.with_file_name(format!(
                        "ffmpeg.{}.tmp",
                        uuid::Uuid::new_v4()
                    ));
                    let copy_res = (|| -> Result<(), std::io::Error> {
                        let mut out = std::fs::File::create(&tmp_exe)?;
                        std::io::copy(&mut entry, &mut out)?;
                        out.sync_all()?;
                        Ok(())
                    })();
                    if let Err(e) = copy_res {
                        let _ = std::fs::remove_file(&tmp_exe);
                        return Err(FfmpegError::Io(e));
                    }
                    if let Err(e) = std::fs::rename(&tmp_exe, &target_clone) {
                        let _ = std::fs::remove_file(&tmp_exe);
                        return Err(FfmpegError::Io(e));
                    }
                    return Ok(());
                }
            }
            Err(FfmpegError::ProcessFailed(
                "ffmpeg.exe was not found in the archive".into(),
            ))
        })
        .await
        .map_err(|e| FfmpegError::ProcessFailed(e.to_string()));

        let _ = tokio::fs::remove_file(&zip_path).await;

        match extract_res {
            Ok(Ok(())) => {
                invalidate_ffmpeg_cache().await;
                on_progress(FfmpegDownloadEvent {
                    stage: "ready".into(),
                    progress: 100.0,
                    message: "FFmpeg is ready!".into(),
                });
                return Ok(target_exe);
            }
            Ok(Err(e)) => {
                last_err = Some(e);
            }
            Err(e) => {
                last_err = Some(e);
            }
        }
    }

    Err(last_err.unwrap_or(FfmpegError::NotFound))
}

/// Decide whether we can losslessly remux (-c:a copy) or need to transcode.
pub fn can_lossless_remux(
    source_codec: &StreamCodec,
    target_format: &AudioFormat,
    target_quality: &AudioQuality,
) -> bool {
    if *target_quality != AudioQuality::Best {
        return false;
    }
    matches!(
        (source_codec, target_format),
        (StreamCodec::Aac, AudioFormat::M4a)
            | (StreamCodec::Mp3, AudioFormat::Mp3)
            | (StreamCodec::Opus, AudioFormat::Opus)
    )
}

/// Shorter cuts are not made; the editor stops at the same length.
pub const MIN_CLIP_SEC: f64 = 0.1;
/// Times are passed to FFmpeg in milliseconds, so anything below one is no change at all.
const TRIM_EPS_SEC: f64 = 0.0005;

/// The start and end that really cut something off.
pub fn effective_trim(start: Option<f64>, end: Option<f64>) -> (Option<f64>, Option<f64>) {
    let start = start.filter(|s| *s > TRIM_EPS_SEC);
    let end = end.filter(|e| *e - start.unwrap_or(0.0) > MIN_CLIP_SEC - TRIM_EPS_SEC);
    (start, end)
}

/// Build the FFmpeg `-af` filter string for optional Fade In, Fade Out, and -14 LUFS Loudnorm.
pub fn build_audio_filters(
    trim_start_sec: Option<f64>,
    trim_end_sec: Option<f64>,
    total_duration_sec: f64,
    fade_in_sec: Option<f64>,
    fade_out_sec: Option<f64>,
    normalize_audio: bool,
) -> Option<String> {
    let mut filters: Vec<String> = Vec::new();
    let (start, explicit_end) = effective_trim(trim_start_sec, trim_end_sec);
    let start = start.unwrap_or(0.0);
    let has_known_end = explicit_end.is_some() || total_duration_sec > 0.1;
    let end = explicit_end.unwrap_or_else(|| total_duration_sec.max(start + 1.0));
    let clip_len = (end - start).max(MIN_CLIP_SEC);

    if let Some(fi) = fade_in_sec {
        if fi > 0.05 {
            let d = if has_known_end {
                fi.min(clip_len * 0.5)
            } else {
                fi
            };
            filters.push(format!("afade=t=in:st=0:d={:.3}", d));
        }
    }
    if let Some(fo) = fade_out_sec {
        if fo > 0.05 && has_known_end {
            let d = fo.min(clip_len * 0.5);
            let st = (clip_len - d).max(0.0);
            filters.push(format!("afade=t=out:st={:.3}:d={:.3}", st, d));
        }
    }
    if normalize_audio {
        filters.push("loudnorm=I=-14:TP=-1.5:LRA=11".to_string());
    }

    if filters.is_empty() {
        None
    } else {
        Some(filters.join(","))
    }
}

/// Remux or transcode audio file into the requested Spotify-ready output format,
/// with optional sample-accurate start/end trimming, Fade In/Out, and -14 LUFS normalization.
#[allow(clippy::too_many_arguments)]
pub async fn process_audio(
    ffmpeg_path: &str,
    input_path: &Path,
    output_path: &Path,
    source_codec: &StreamCodec,
    target_format: &AudioFormat,
    target_quality: &AudioQuality,
    trim_start_sec: Option<f64>,
    trim_end_sec: Option<f64>,
    total_duration_sec: f64,
    fade_in_sec: Option<f64>,
    fade_out_sec: Option<f64>,
    normalize_audio: bool,
    flac_compression: u8,
    ff_threads: u8,
) -> Result<(), FfmpegError> {
    let mut cmd = Command::new(ffmpeg_path);
    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW | 0x00004000); // BELOW_NORMAL_PRIORITY_CLASS
    cmd.kill_on_drop(true);

    cmd.arg("-y")
        .arg("-nostdin")
        .arg("-hide_banner")
        .arg("-loglevel")
        .arg("error")
        .arg("-threads")
        .arg(ff_threads.clamp(1, 4).to_string());

    let (start_val, end_val) = effective_trim(trim_start_sec, trim_end_sec);
    let is_trimmed = start_val.is_some() || end_val.is_some();

    // Input-side seek before -i ensures timestamps start at 0 for accurate afade=t=in/out
    if let Some(start) = start_val {
        cmd.arg("-ss").arg(format!("{:.3}", start));
    }
    if let Some(end) = end_val {
        cmd.arg("-to").arg(format!("{:.3}", end));
    }

    cmd.arg("-i")
        .arg(input_path)
        .args(["-vn", "-sn", "-dn", "-map", "0:a:0"]); // Strip video/subs/data for clean muxing

    let af = build_audio_filters(
        start_val,
        end_val,
        total_duration_sec,
        fade_in_sec,
        fade_out_sec,
        normalize_audio,
    );
    let has_filters = af.is_some();
    if let Some(ref filter_str) = af {
        cmd.arg("-af").arg(filter_str);
        // Single-pass loudnorm upsamples internally to 192 kHz, bloating FLAC ~4x if -ar isn't capped
        if normalize_audio {
            cmd.arg("-ar").arg("48000");
        }
    }

    if !is_trimmed && !has_filters && can_lossless_remux(source_codec, target_format, target_quality) {
        cmd.arg("-c:a").arg("copy");
        if *target_format == AudioFormat::M4a {
            cmd.arg("-movflags").arg("+faststart");
        }
    } else {
        match target_format {
            AudioFormat::M4a => {
                let br = target_quality.bitrate_kbps().unwrap_or(256);
                cmd.arg("-c:a")
                    .arg("aac")
                    .arg("-b:a")
                    .arg(format!("{}k", br))
                    .arg("-movflags")
                    .arg("+faststart");
            }
            AudioFormat::Mp3 => {
                let br = target_quality.bitrate_kbps().unwrap_or(320);
                cmd.arg("-c:a")
                    .arg("libmp3lame")
                    .arg("-b:a")
                    .arg(format!("{}k", br));
            }
            AudioFormat::Flac => {
                let lvl = flac_compression.min(8).to_string();
                cmd.arg("-c:a").arg("flac").arg("-compression_level").arg(lvl);
            }
            AudioFormat::Opus => {
                let br = target_quality.bitrate_kbps().unwrap_or(192);
                cmd.arg("-c:a")
                    .arg("libopus")
                    .arg("-b:a")
                    .arg(format!("{}k", br));
            }
            AudioFormat::Wav => {
                cmd.arg("-c:a")
                    .arg("pcm_s24le")
                    .arg("-ar")
                    .arg("48000");
            }
        }
    }

    cmd.arg(output_path);

    let out = cmd.output().await?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(FfmpegError::ProcessFailed(if stderr.is_empty() {
            format!("Exit code: {:?}", out.status.code())
        } else {
            stderr
        }));
    }
    if *target_format == AudioFormat::Wav {
        plain_wav_header(output_path)?;
    }
    Ok(())
}

/// FFmpeg marks 24-bit WAV as WAVE_FORMAT_EXTENSIBLE, which some DJ players refuse. For mono and
/// stereo the plain PCM mark means the same, so only those two header bytes change.
pub fn plain_wav_header(path: &Path) -> std::io::Result<bool> {
    use std::io::{Read, Seek, SeekFrom, Write};
    let mut file = std::fs::OpenOptions::new().read(true).write(true).open(path)?;
    let len = file.metadata()?.len();
    let mut head = [0u8; 12];
    file.read_exact(&mut head)?;
    if &head[..4] != b"RIFF" || &head[8..] != b"WAVE" {
        return Ok(false);
    }
    let mut pos = 12;
    while pos + 8 <= len {
        let mut chunk = [0u8; 8];
        file.seek(SeekFrom::Start(pos))?;
        file.read_exact(&mut chunk)?;
        let size = u32::from_le_bytes([chunk[4], chunk[5], chunk[6], chunk[7]]) as u64;
        if &chunk[..4] == b"fmt " {
            const PCM: [u8; 16] = [1, 0, 0, 0, 0, 0, 0x10, 0, 0x80, 0, 0, 0xAA, 0, 0x38, 0x9B, 0x71];
            let mut fmt = [0u8; 40];
            if size < 40 || pos + 48 > len {
                return Ok(false);
            }
            file.read_exact(&mut fmt)?;
            let channels = u16::from_le_bytes([fmt[2], fmt[3]]);
            let same_depth = fmt[14..16] == fmt[18..20]; // container bits and used bits
            if fmt[..2] != [0xFE, 0xFF] || !(1..=2).contains(&channels) || !same_depth || fmt[24..] != PCM {
                return Ok(false);
            }
            file.seek(SeekFrom::Start(pos + 8))?;
            file.write_all(&[1, 0])?;
            return Ok(true);
        }
        pos += 8 + size + size % 2;
    }
    Ok(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn zip_with(exe: &[u8]) -> Vec<u8> {
        use std::io::Write;
        let mut zip = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
        zip.start_file("ffmpeg-1/bin/ffmpeg.exe", zip::write::SimpleFileOptions::default()).unwrap();
        zip.write_all(exe).unwrap();
        zip.finish().unwrap().into_inner()
    }

    #[tokio::test]
    async fn test_ffmpeg_with_wrong_checksum_keeps_the_old_version() {
        let dir = tempfile::tempdir().unwrap();
        let exe = dir.path().join("ffmpeg.exe");
        std::fs::write(&exe, b"old").unwrap();
        let (good, bad) = (zip_with(b"new"), zip_with(b"tampered"));
        let sum = checksum::sha256_hex(&good);
        let base = checksum::serve_for_test(vec![
            ("bad.zip", bad),
            ("bad.sha256", sum.clone().into()),
            ("good.zip", good),
            ("list", format!("{sum}  good.zip\n").into()),
        ])
        .await;
        let url = |name: &str| format!("{base}/{name}");
        let (bad, bad_sum, good, list) = (url("bad.zip"), url("bad.sha256"), url("good.zip"), url("list"));
        let http = Client::new();

        for sources in [[(bad.as_str(), bad_sum.as_str())], [(good.as_str(), "http://127.0.0.1:1/none")]] {
            let res = install_ffmpeg_from(&http, &sources, exe.clone(), |_| {}).await;
            assert!(matches!(res, Err(FfmpegError::Checksum(_))));
            assert_eq!(std::fs::read(&exe).unwrap(), b"old");
            assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1, "the archive is removed");
        }
        // The second source is used when the first one is damaged
        let sources = [(bad.as_str(), bad_sum.as_str()), (good.as_str(), list.as_str())];
        install_ffmpeg_from(&http, &sources, exe.clone(), |_| {}).await.unwrap();
        assert_eq!(std::fs::read(&exe).unwrap(), b"new");
    }

    /// Downloads both real builds (about 330 MB) into a temp folder and runs them.
    #[tokio::test]
    #[ignore]
    async fn test_live_ffmpeg_sources_match_published_sums() {
        for source in FFMPEG_SOURCES {
            let dir = tempfile::tempdir().unwrap();
            let exe = install_ffmpeg_from(&Client::new(), &[source], dir.path().join("ffmpeg.exe"), |_| {}).await.unwrap();
            assert!(probe_version(&exe).await.is_some());
        }
    }

    #[tokio::test]
    async fn test_conversion_that_cannot_start_is_an_error() {
        let dir = tempfile::tempdir().unwrap();
        let (input, output) = (dir.path().join("in.raw"), dir.path().join("out.mp3"));
        std::fs::write(&input, b"not audio").unwrap();
        let ffmpeg = dir.path().join("missing.exe");
        let res = process_audio(
            &ffmpeg.to_string_lossy(), &input, &output, &StreamCodec::Aac, &AudioFormat::Mp3, &AudioQuality::Best,
            None, None, 10.0, None, None, false, 5, 1,
        )
        .await;
        assert!(res.is_err() && !output.exists());
    }

    #[test]
    fn test_remux_decision() {
        assert!(can_lossless_remux(
            &StreamCodec::Aac,
            &AudioFormat::M4a,
            &AudioQuality::Best
        ));
        assert!(can_lossless_remux(
            &StreamCodec::Mp3,
            &AudioFormat::Mp3,
            &AudioQuality::Best
        ));
        assert!(!can_lossless_remux(
            &StreamCodec::Opus,
            &AudioFormat::M4a,
            &AudioQuality::Best
        ));
        assert!(!can_lossless_remux(
            &StreamCodec::Mp3,
            &AudioFormat::Mp3,
            &AudioQuality::Kbps320
        ));
    }

    #[test]
    fn test_audio_filter_chain_builder() {
        assert_eq!(build_audio_filters(None, None, 120.0, None, None, false), None);
        let f = build_audio_filters(Some(10.0), Some(70.0), 120.0, Some(2.0), Some(3.0), true)
            .expect("Expected filter chain");
        assert!(f.contains("afade=t=in:st=0:d=2.000"));
        assert!(f.contains("afade=t=out:st=57.000:d=3.000"));
        assert!(f.contains("loudnorm=I=-14:TP=-1.5:LRA=11"));
    }

    #[test]
    fn test_short_and_exact_cuts_are_kept() {
        // A tenth of a second, as floating point numbers really arrive
        assert_eq!(effective_trim(Some(1.1), Some(1.2)), (Some(1.1), Some(1.2)));
        assert_eq!(effective_trim(Some(0.01), None), (Some(0.01), None), "one 10 ms nudge counts");
        assert_eq!(effective_trim(Some(0.0), Some(0.0)), (None, None));
        let f = build_audio_filters(Some(1.0), Some(1.2), 60.0, None, Some(1.0), false).unwrap();
        assert_eq!(f, "afade=t=out:st=0.100:d=0.100", "the fade stays inside a short clip");
    }

    #[test]
    fn test_audio_filter_skips_fade_out_when_duration_unknown() {
        // duration=0 and no trim_end_sec must NOT emit afade=t=out (prevents muting after 1s)
        assert_eq!(build_audio_filters(None, None, 0.0, None, Some(3.0), false), None);
        let f = build_audio_filters(None, None, 0.0, Some(2.0), Some(3.0), true)
            .expect("Expected fade-in + loudnorm");
        assert!(f.contains("afade=t=in:st=0:d=2.000"));
        assert!(!f.contains("afade=t=out"));
        assert!(f.contains("loudnorm=I=-14:TP=-1.5:LRA=11"));
        // With explicit trim_end_sec, fade-out IS emitted even if total_duration_sec == 0
        let f_trim = build_audio_filters(Some(5.0), Some(35.0), 0.0, None, Some(2.0), false)
            .expect("Expected fade-out when trim_end_sec is known");
        assert!(f_trim.contains("afade=t=out:st=28.000:d=2.000"));
    }

    #[test]
    fn test_24_bit_wav_gets_a_plain_header_and_keeps_its_audio() {
        let ff = local_ffmpeg_path();
        let ff = if ff.exists() { ff.into_os_string() } else { "ffmpeg".into() };
        let dir = tempfile::tempdir().unwrap();
        for (channels, patched) in [("1", true), ("2", true), ("6", false)] {
            let wav = dir.path().join(format!("{channels}.wav"));
            let made = std::process::Command::new(&ff)
                .args(["-y", "-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=1", "-ac", channels])
                .args(["-c:a", "pcm_s24le"])
                .arg(&wav)
                .status();
            if !made.is_ok_and(|s| s.success()) {
                return;
            }
            let before = std::fs::read(&wav).unwrap();
            assert_eq!(before[20..22], [0xFE, 0xFF]);
            assert_eq!(plain_wav_header(&wav).unwrap(), patched);
            let after = std::fs::read(&wav).unwrap();
            assert_eq!(after[20..22], if patched { [1, 0] } else { [0xFE, 0xFF] });
            assert_eq!((&before[..20], &before[22..]), (&after[..20], &after[22..]));
            assert!(!plain_wav_header(&wav).unwrap(), "a second run changes nothing");
            let out = std::process::Command::new(&ff).args(["-v", "error", "-i"]).arg(&wav).args(["-f", "null", "-"]).output();
            let out = out.unwrap();
            assert!(out.status.success() && out.stderr.is_empty(), "{}", String::from_utf8_lossy(&out.stderr));
        }
    }
}
