use crate::child_job;
use crate::models::{AudioFormat, AudioQuality, FfmpegDownloadEvent, FfmpegStatus, StreamCodec};
use crate::temp_files::TempFile;
use crate::universal::checksum;
use futures_util::StreamExt;
use reqwest::Client;
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::time::Instant;
use thiserror::Error;
use tokio::io::{AsyncWriteExt, BufWriter};
use tokio::process::Command;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x08000000;
#[cfg(target_os = "windows")]
const BELOW_NORMAL_PRIORITY_CLASS: u32 = 0x00004000;

/// FFmpeg without a window, behind the programs the user works with, stopped when it is dropped.
pub fn background_ffmpeg(ffmpeg_path: &str) -> Command {
    let mut cmd = Command::new(ffmpeg_path);
    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW | BELOW_NORMAL_PRIORITY_CLASS);
    cmd.kill_on_drop(true);
    cmd.args(["-nostdin", "-hide_banner"]);
    cmd
}

/// Up to `seconds` of a file as mono samples. Empty when FFmpeg cannot read the file.
pub async fn decode_mono(ffmpeg_path: &str, path: &Path, start: Option<f64>, seconds: f64, rate: u32) -> std::io::Result<Vec<f32>> {
    let mut cmd = background_ffmpeg(ffmpeg_path);
    cmd.args(["-loglevel", "error", "-threads", "2"]);
    if let Some(start) = start {
        cmd.args(["-ss", &format!("{:.3}", start)]);
    }
    cmd.args(["-t", &format!("{seconds:.3}"), "-i"]).arg(path);
    cmd.args(["-vn", "-ac", "1", "-ar", &rate.to_string(), "-f", "f32le", "pipe:1"]);
    let out = child_job::output(&mut cmd).await?;
    if !out.status.success() {
        return Ok(Vec::new());
    }
    Ok(out.stdout.as_chunks().0.iter().map(|b| f32::from_le_bytes(*b)).collect())
}

/// Seconds from what FFmpeg prints after "Duration:": `00:02:00.11, start: ...`. None for `N/A`.
pub fn clock_seconds(text: &str) -> Option<f64> {
    let clock = text.split(',').next()?.trim();
    clock.split(':').try_fold(0.0, |sum, part| part.parse::<f64>().ok().map(|v| sum * 60.0 + v))
}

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

    let out = child_job::output(&mut cmd).await.ok()?;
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

/// Builds of FFmpeg and the SHA-256 lists their authors publish. GitHub goes first: its archive is larger, but
/// the other server sent 0.14 MB/s where GitHub sent 100 (2026-12-28).
const FFMPEG_SOURCES: [(&str, &str); 2] = [
    (
        "https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl.zip",
        "https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/checksums.sha256",
    ),
    (
        "https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip",
        "https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip.sha256",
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

    let mut last_err = FfmpegError::NotFound;
    for &(url, sums_url) in sources {
        match install_from_archive(http, url, sums_url, &target_exe, &mut on_progress).await {
            Ok(()) => return Ok(target_exe),
            Err(e) => last_err = e,
        }
    }
    Err(last_err)
}

async fn install_from_archive(
    http: &Client,
    url: &str,
    sums_url: &str,
    target_exe: &Path,
    on_progress: &mut impl FnMut(FfmpegDownloadEvent),
) -> Result<(), FfmpegError> {
    let mut report = |stage: &str, progress: f32, message: String| {
        on_progress(FfmpegDownloadEvent { stage: stage.into(), progress, message });
    };
    report("downloading", 0.0, "Downloading FFmpeg...".into());
    let file_name = url.rsplit('/').next().unwrap_or_default();
    let wanted_sum = checksum::published_sum(http, sums_url, file_name).await.map_err(FfmpegError::Checksum)?;
    let resp = http.get(url).send().await?;
    if !resp.status().is_success() {
        return Err(FfmpegError::ProcessFailed(format!("HTTP {}", resp.status())));
    }

    let zip = TempFile::new(target_exe.with_file_name(format!("ffmpeg_download_{}.zip", uuid::Uuid::new_v4())));
    let total = resp.content_length().unwrap_or(0);
    let mut file = BufWriter::with_capacity(256 * 1024, tokio::fs::File::create(zip.path()).await?);
    let mut stream = resp.bytes_stream();
    let mut hasher = Sha256::new();
    let mut downloaded: u64 = 0;
    let mut last_report = Instant::now();
    while let Some(bytes) = stream.next().await {
        let bytes = bytes?;
        file.write_all(&bytes).await?;
        hasher.update(&bytes);
        downloaded += bytes.len() as u64;
        // The archive comes in thousands of small parts
        if total > 0 && (last_report.elapsed().as_millis() >= 100 || downloaded == total) {
            last_report = Instant::now();
            let mb = |bytes: u64| bytes as f64 / 1_048_576.0;
            let message = format!("Downloading FFmpeg... {:.1} / {:.1} MB", mb(downloaded), mb(total));
            report("downloading", downloaded as f32 / total as f32 * 90.0, message);
        }
    }
    file.flush().await?;
    drop(file);
    if checksum::hex(&hasher.finalize()) != wanted_sum {
        return Err(FfmpegError::Checksum("the file does not match its published checksum".into()));
    }

    report("extracting", 92.0, "Unpacking ffmpeg.exe...".into());
    let target = target_exe.to_path_buf();
    tokio::task::spawn_blocking(move || unpack_ffmpeg(zip.path(), &target))
        .await
        .map_err(|e| FfmpegError::ProcessFailed(e.to_string()))??;
    invalidate_ffmpeg_cache().await;
    report("ready", 100.0, "FFmpeg is ready!".into());
    Ok(())
}

/// The old ffmpeg.exe stays until the new one is completely on the disk.
fn unpack_ffmpeg(zip: &Path, target_exe: &Path) -> Result<(), FfmpegError> {
    let mut archive = zip::ZipArchive::new(std::fs::File::open(zip)?)?;
    for i in 0..archive.len() {
        let mut entry = archive.by_index(i)?;
        let name = entry.name().replace('\\', "/");
        if name.ends_with("/bin/ffmpeg.exe") || name == "ffmpeg.exe" {
            let unpacked = TempFile::new(target_exe.with_file_name(format!("ffmpeg.{}.tmp", uuid::Uuid::new_v4())));
            let mut out = std::fs::File::create(unpacked.path())?;
            std::io::copy(&mut entry, &mut out)?;
            out.sync_all()?;
            drop(out);
            std::fs::rename(unpacked.path(), target_exe)?;
            return Ok(());
        }
    }
    Err(FfmpegError::ProcessFailed("ffmpeg.exe was not found in the archive".into()))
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

    // Before the fades: after them it would turn the quiet ends up again. `dual_mono` keeps mono files from
    // coming out 3 LU quieter than stereo ones on two speakers.
    if normalize_audio {
        filters.push("loudnorm=I=-14:TP=-1.5:LRA=11:dual_mono=true".to_string());
    }
    // Together they fit in the clip, and the fade in comes first (`fadeLengths` in trim.ts)
    let fade = |sec: Option<f64>, longest: f64| sec.filter(|s| !s.is_nan()).map(|s| s.min(longest)).filter(|d| *d > 0.05);
    let fade_in = fade(fade_in_sec, if has_known_end { clip_len } else { f64::MAX });
    if let Some(d) = fade_in {
        filters.push(format!("afade=t=in:st=0:d={d:.3}"));
    }
    if has_known_end {
        if let Some(d) = fade(fade_out_sec, clip_len - fade_in.unwrap_or(0.0)) {
            filters.push(format!("afade=t=out:st={:.3}:d={d:.3}", clip_len - d));
        }
    }

    if filters.is_empty() {
        None
    } else {
        Some(filters.join(","))
    }
}

/// A cut-off download converts without an error, only shorter. Missing more than this is a failure.
fn allowed_gap_sec(expected: f64) -> f64 {
    (expected * 0.02).max(3.0)
}

/// What FFmpeg says about the file it reads (`-loglevel level+info`).
#[derive(Debug, Default, PartialEq)]
struct InputReport {
    duration_sec: Option<f64>,
    /// Guessed from the bitrate: the file itself says nothing.
    is_guess: bool,
    has_video: bool,
}

fn read_input_report(log: &str) -> InputReport {
    let mut report = InputReport::default();
    for line in log.lines() {
        report.is_guess |= line.contains("[warning] Estimating duration from bitrate");
        let Some((_, text)) = line.split_once("[info] ") else { continue };
        let text = text.trim_start();
        if text.starts_with("Stream mapping:") || text.starts_with("Output #0") {
            break;
        }
        if let Some(clock) = text.strip_prefix("Duration: ") {
            report.duration_sec = clock_seconds(clock);
        } else if text.starts_with("Stream #0:") && text.contains(": Video:") && !text.contains("(attached pic)") {
            report.has_video = true;
        }
    }
    report
}

/// Length of the written audio, from the last `-progress` report.
fn output_seconds(progress: &str) -> Option<f64> {
    let value = progress.lines().rev().find_map(|line| line.strip_prefix("out_time_us="))?;
    value.trim().parse::<i64>().ok().map(|us| us.max(0) as f64 / 1_000_000.0)
}

/// How much audio should come out, when that can be known.
fn expected_seconds(input: &InputReport, source_sec: f64, start: Option<f64>, end: Option<f64>) -> Option<f64> {
    // The sound of a video may end before its picture
    if source_sec <= 0.0 || input.has_video {
        return None;
    }
    // The length in the file's header counts, not `source_sec`: the upload matched to a song of a catalog is
    // often shorter than the song
    let length = match input.duration_sec? {
        guess if input.is_guess => {
            // Without a header only `source_sec` can tell. A guess that agrees with it is left alone: then the
            // guess is what may be wrong (VBR)
            if (guess - source_sec).abs() <= allowed_gap_sec(source_sec) {
                return None;
            }
            source_sec
        }
        declared => declared,
    };
    let to = end.map_or(length, |end| end.min(length));
    Some(to - start.unwrap_or(0.0)).filter(|sec| *sec > 0.0)
}

/// The error messages of a `level+info` log, without the level mark.
fn error_text(log: &str) -> String {
    let lines: Vec<String> = log
        .lines()
        .filter_map(|line| {
            let mark = ["[error] ", "[fatal] ", "[panic] "].into_iter().find(|mark| line.contains(mark))?;
            Some(line.replacen(mark, "", 1))
        })
        .collect();
    lines.join("\n").trim().to_string()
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
    let mut cmd = background_ffmpeg(ffmpeg_path);
    // The log tells how long the source says it is, the progress how much came out
    cmd.args(["-y", "-loglevel", "level+info", "-nostats", "-progress", "pipe:1"]);
    cmd.args(["-threads", &ff_threads.clamp(1, 4).to_string()]);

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

    let out = child_job::output(&mut cmd).await?;
    let log = String::from_utf8_lossy(&out.stderr);
    if !out.status.success() {
        let errors = error_text(&log);
        return Err(FfmpegError::ProcessFailed(if errors.is_empty() {
            format!("Exit code: {:?}", out.status.code())
        } else {
            errors
        }));
    }
    let expected = expected_seconds(&read_input_report(&log), total_duration_sec, start_val, end_val);
    if let Some((got, expected)) = output_seconds(&String::from_utf8_lossy(&out.stdout)).zip(expected) {
        if expected - got > allowed_gap_sec(expected) {
            // "incomplete" is what makes the queue try the download again
            return Err(FfmpegError::ProcessFailed(format!(
                "The audio is incomplete: only {got:.0} of {expected:.0} seconds could be read."
            )));
        }
    }
    if *target_format == AudioFormat::Wav {
        mark_as_plain_wav(output_path).await?;
    }
    Ok(())
}

/// `plain_wav_header` away from the async threads.
pub async fn mark_as_plain_wav(path: &Path) -> std::io::Result<bool> {
    let path = path.to_path_buf();
    tokio::task::spawn_blocking(move || plain_wav_header(&path)).await?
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

    async fn check_live_source(source: (&str, &str)) {
        let dir = tempfile::tempdir().unwrap();
        let exe = install_ffmpeg_from(&Client::new(), &[source], dir.path().join("ffmpeg.exe"), |_| {}).await.unwrap();
        assert!(probe_version(&exe).await.is_some());
    }

    /// Downloads the real build (208 MB) into a temp folder and runs it.
    #[tokio::test]
    #[ignore]
    async fn test_live_first_ffmpeg_source() {
        check_live_source(FFMPEG_SOURCES[0]).await;
    }

    /// 119 MB, but the server can need a quarter of an hour.
    #[tokio::test]
    #[ignore]
    async fn test_live_second_ffmpeg_source() {
        check_live_source(FFMPEG_SOURCES[1]).await;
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
    fn test_loudness_is_set_before_the_fades() {
        let f = build_audio_filters(None, None, 60.0, Some(2.0), Some(3.0), true).unwrap();
        assert_eq!(
            f,
            "loudnorm=I=-14:TP=-1.5:LRA=11:dual_mono=true,afade=t=in:st=0:d=2.000,afade=t=out:st=57.000:d=3.000"
        );
    }

    #[test]
    fn test_what_ffmpeg_says_about_a_file() {
        let log = "[in#0 @ 01] [warning] Estimating duration from bitrate, this may be inaccurate\n\
                   [info] Input #0, mp3, from 'a.mp3':\n\
                   [info]     comment         : Duration: 09:00:00.00\n\
                   [info]   Duration: 01:02:03.50, start: 0.000000, bitrate: 64 kb/s\n\
                   [info]   Stream #0:1: Video: png, rgb24, 64x64 (attached pic)\n\
                   [info] Stream mapping:\n";
        assert_eq!(read_input_report(log), InputReport { duration_sec: Some(3723.5), is_guess: true, has_video: false });
        let log = "[info]   Duration: N/A, bitrate: N/A\n[info]   Stream #0:0[0x1](und): Video: mpeg4, yuv420p\n";
        assert_eq!(read_input_report(log), InputReport { duration_sec: None, is_guess: false, has_video: true });
        assert_eq!(output_seconds("out_time_us=1\nprogress=continue\nout_time_us=2500000\n"), Some(2.5));
        assert_eq!(output_seconds("out_time_us=N/A\n"), None);
        assert_eq!(
            error_text("[info] Input #0\n[in#0 @ 01] [error] moov atom not found\n[fatal] Stop\n"),
            "[in#0 @ 01] moov atom not found\nStop"
        );
    }

    #[test]
    fn test_expected_length() {
        let file = |duration_sec, is_guess, has_video| InputReport { duration_sec, is_guess, has_video };
        let header = file(Some(200.0), false, false);
        assert_eq!(expected_seconds(&header, 230.0, None, None), Some(200.0), "the file counts, not the catalog");
        assert_eq!(expected_seconds(&header, 200.0, Some(50.0), Some(500.0)), Some(150.0));
        assert_eq!(expected_seconds(&header, 200.0, Some(300.0), None), None);
        assert_eq!(expected_seconds(&header, 0.0, None, None), None, "unknown length");
        assert_eq!(expected_seconds(&file(None, false, false), 200.0, None, None), None);
        assert_eq!(expected_seconds(&file(Some(200.0), false, true), 200.0, None, None), None);
        assert_eq!(expected_seconds(&file(Some(100.0), true, false), 200.0, None, None), Some(200.0));
        assert_eq!(expected_seconds(&file(Some(199.0), true, false), 200.0, None, None), None);
        assert_eq!((allowed_gap_sec(60.0), allowed_gap_sec(600.0)), (3.0, 12.0));
    }

    #[tokio::test]
    async fn test_a_cut_off_download_is_an_error() {
        let ff = local_ffmpeg_path();
        let ff = if ff.exists() { ff.to_string_lossy().into_owned() } else { "ffmpeg".into() };
        let dir = tempfile::tempdir().unwrap();
        let path = |name: &str| dir.path().join(name);
        // Header at the front, as in downloads; without one (`c.mp3`) only the wanted length can tell
        for (name, args) in [
            ("a.m4a", &["-c:a", "aac", "-movflags", "+faststart"][..]),
            ("b.webm", &["-c:a", "libopus"]),
            ("c.mp3", &["-c:a", "libmp3lame", "-write_xing", "0"]),
        ] {
            let made = std::process::Command::new(&ff)
                .args(["-y", "-v", "error", "-f", "lavfi", "-i", "sine=duration=20"])
                .args(args)
                .arg(path(name))
                .status();
            if !made.is_ok_and(|s| s.success()) {
                return;
            }
            let whole = std::fs::read(path(name)).unwrap();
            std::fs::write(path(&format!("cut_{name}")), &whole[..whole.len() / 2]).unwrap();
        }
        let convert = |name: String, total: f64, trim: (Option<f64>, Option<f64>), normalize: bool| {
            let (ff, input, output) = (ff.clone(), path(&name), path("out.flac"));
            async move {
                process_audio(
                    &ff, &input, &output, &StreamCodec::Original, &AudioFormat::Flac, &AudioQuality::Best,
                    trim.0, trim.1, total, None, None, normalize, 5, 1,
                )
                .await
                .map_err(|e| e.to_string())
            }
        };
        for name in ["a.m4a", "b.webm", "c.mp3"] {
            convert(name.into(), 20.0, (None, None), true).await.unwrap();
            let error = convert(format!("cut_{name}"), 20.0, (None, None), false).await.unwrap_err();
            assert!(error.contains("incomplete"), "{name}: {error}");
            convert(format!("cut_{name}"), 0.0, (None, None), false).await.unwrap();
        }
        // The catalog song is longer than the upload: nothing is missing
        convert("a.m4a".into(), 40.0, (None, None), false).await.unwrap();
        convert("a.m4a".into(), 20.0, (Some(5.0), Some(15.0)), false).await.unwrap();
        // A part before the damage is fine, one behind it is not
        convert("cut_a.m4a".into(), 20.0, (None, Some(5.0)), false).await.unwrap();
        assert!(convert("cut_a.m4a".into(), 20.0, (Some(15.0), None), false).await.is_err());
    }

    #[test]
    fn test_short_and_exact_cuts_are_kept() {
        // A tenth of a second, as floating point numbers really arrive
        assert_eq!(effective_trim(Some(1.1), Some(1.2)), (Some(1.1), Some(1.2)));
        assert_eq!(effective_trim(Some(0.01), None), (Some(0.01), None), "one 10 ms nudge counts");
        assert_eq!(effective_trim(Some(0.0), Some(0.0)), (None, None));
        let f = build_audio_filters(Some(1.0), Some(1.2), 60.0, None, Some(1.0), false).unwrap();
        assert_eq!(f, "afade=t=out:st=0.000:d=0.200", "the fade stays inside a short clip");
    }

    #[test]
    fn test_fades_share_the_whole_clip() {
        let fades = |fade_in, fade_out| build_audio_filters(Some(10.0), Some(20.0), 60.0, fade_in, fade_out, false);
        assert_eq!(fades(None, Some(9.0)).unwrap(), "afade=t=out:st=1.000:d=9.000", "longer than half of the clip");
        assert_eq!(fades(Some(99.0), None).unwrap(), "afade=t=in:st=0:d=10.000");
        assert_eq!(fades(Some(7.0), Some(8.0)).unwrap(), "afade=t=in:st=0:d=7.000,afade=t=out:st=7.000:d=3.000");
        assert_eq!(fades(Some(10.0), Some(5.0)).unwrap(), "afade=t=in:st=0:d=10.000", "no room is left for the fade out");
        assert_eq!(fades(Some(f64::NAN), Some(-1.0)), None);
        assert_eq!(fades(Some(-3.0), Some(4.0)).unwrap(), "afade=t=out:st=6.000:d=4.000");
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
