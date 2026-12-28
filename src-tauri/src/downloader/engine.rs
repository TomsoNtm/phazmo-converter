use crate::downloader::ffmpeg::{detect_ffmpeg, process_audio};
use crate::downloader::hls::{download_hls, download_progressive};
use crate::downloader::metadata::{fetch_artwork_bytes, write_metadata};
use crate::models::{
    AudioFormat, DownloadBatchRequest, DownloadProgressEvent, DownloadTrackRequest, EncodingSpeed,
    StreamCodec, StreamProtocol,
};
use crate::soundcloud::api::{sanitize_filename, SoundCloudClient};
use crate::storage::dedup::DuplicateArchive;
use crate::trace;
use crate::universal::daemon::WarmYtDlpDaemon;
use crate::universal::arch6::AGE_RESTRICTED;
use crate::universal::ytdlp::{download_with_ytdlp, resolve_ytmatch_url};
use serde_json::json;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Instant;
use tokio::sync::{RwLock, Semaphore};

pub async fn run_download_batch<F>(
    sc: Arc<SoundCloudClient>,
    daemon: Arc<WarmYtDlpDaemon>,
    archive: Arc<RwLock<DuplicateArchive>>,
    cancel_flags: Vec<Arc<AtomicBool>>, // one per track, in request order
    req: DownloadBatchRequest,
    emit: F,
) -> Result<(), String>
where
    F: Fn(DownloadProgressEvent) + Send + Sync + 'static,
{
    let ffmpeg_status = detect_ffmpeg().await;
    let ffmpeg_path = ffmpeg_status
        .path
        .ok_or_else(|| "FFmpeg is not installed. Install it from the bar at the top.".to_string())?;

    let mut target_dir = PathBuf::from(&req.output_dir);
    if req.create_playlist_subfolder {
        if let Some(ref pl_title) = req.playlist_title {
            let trimmed = pl_title.trim();
            if !trimmed.is_empty() {
                target_dir = target_dir.join(sanitize_filename(trimmed));
            }
        }
    }
    tokio::fs::create_dir_all(&target_dir)
        .await
        .map_err(|e| format!("Could not create the output folder: {}", e))?;

    let concurrency = req.concurrency.clamp(1, 6);
    // Decoupled Producer-Consumer pools:
    // - dl_sem controls concurrent network I/O (releases immediately after download so network never waits for FFmpeg!)
    // - cpu_sem scales dynamically with the user's EncodingSpeed profile and physical core count
    let dl_sem = Arc::new(Semaphore::new(concurrency));
    let logical_cpus = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(4);
    let encoding_speed = req.encoding_speed;
    let cpu_permits = compute_cpu_permits(encoding_speed, logical_cpus);
    let cpu_sem = Arc::new(Semaphore::new(cpu_permits));
    let reserved_paths = Arc::new(std::sync::Mutex::new(std::collections::HashSet::<String>::new()));
    let archive_dirty = Arc::new(AtomicBool::new(false));
    let completed_count = Arc::new(AtomicUsize::new(0));
    let emit_arc = Arc::new(emit);
    let mut handles = Vec::new();

    for (idx, item) in req.tracks.into_iter().enumerate() {
        let job_id = item
            .job_id
            .clone()
            .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());

        // Emit queued state immediately
        emit_arc(DownloadProgressEvent {
            job_id: job_id.clone(),
            track_id: item.track.id,
            title: item.track.title.clone(),
            artist: item.track.artist.clone(),
            stage: "queued".into(),
            progress: 0.0,
            speed_mbps: 0.0,
            output_path: None,
            error: None,
        });

        let dl_permit = dl_sem.clone().acquire_owned().await.unwrap();
        let cpu_sem_c = cpu_sem.clone();
        let cpu_max = cpu_permits;
        let sc_c = sc.clone();
        let daemon_c = daemon.clone();
        let archive_c = archive.clone();
        let cancel_c = cancel_flags.get(idx).cloned().unwrap_or_default();
        let emit_c = emit_arc.clone();
        let ffmpeg_c = ffmpeg_path.clone();
        let dir_c = target_dir.clone();
        let format_c = req.format.clone();
        let quality_c = req.quality.clone();
        let embed_art = req.embed_artwork;
        let embed_meta = req.embed_metadata;
        let norm_audio = req.normalize_audio;
        let flac_comp = req.flac_compression.unwrap_or(5);
        let dl_lyrics = req.download_lyrics;
        let enc_speed = encoding_speed;
        let yt_cookies = req.yt_cookies_browser.clone();
        let sponsorblock = req.sponsorblock_enabled;
        let embed_wav_markers = req.embed_wav_markers;
        let reserved_c = reserved_paths.clone();
        let archive_dirty_c = archive_dirty.clone();
        let completed_count_c = completed_count.clone();

        let handle = tokio::spawn(async move {
            if cancel_c.load(Ordering::Relaxed) {
                drop(dl_permit);
                emit_c(DownloadProgressEvent {
                    job_id,
                    track_id: item.track.id,
                    title: item.track.title,
                    artist: item.track.artist,
                    stage: "cancelled".into(),
                    progress: 0.0,
                    speed_mbps: 0.0,
                    output_path: None,
                    error: None,
                });
                return;
            }

            let started = Instant::now();
            let res = trace::JOB.scope(job_id.clone(), process_single_track(
                &job_id,
                &sc_c,
                &daemon_c,
                &ffmpeg_c,
                &dir_c,
                &item,
                &format_c,
                &quality_c,
                embed_meta,
                embed_art,
                norm_audio,
                flac_comp,
                dl_lyrics,
                enc_speed,
                &yt_cookies,
                sponsorblock,
                embed_wav_markers,
                reserved_c,
                dl_permit,
                cpu_sem_c,
                cpu_max,
                cancel_c.clone(),
                emit_c.clone(),
            ))
            .await;
            trace::event("track", json!({
                "job": job_id, "n": idx, "artist": item.track.artist, "title": item.track.title,
                "total_ms": trace::ms(started), "error": res.as_ref().err(),
            }));

            match res {
                Ok(out_path) => {
                    let snapshot_to_flush = {
                        let mut guard = archive_c.write().await;
                        guard.record_download(item.track.id, &item.track.artist, &item.track.title);
                        archive_dirty_c.store(true, Ordering::Relaxed);
                        let done_n = completed_count_c.fetch_add(1, Ordering::Relaxed) + 1;
                        if done_n % 25 == 0 {
                            Some(guard.clone())
                        } else {
                            None
                        }
                    };
                    if let Some(snap) = snapshot_to_flush {
                        let _ = tokio::task::spawn_blocking(move || {
                            let _ = snap.save();
                        })
                        .await;
                    }
                    emit_c(DownloadProgressEvent {
                        job_id,
                        track_id: item.track.id,
                        title: item.track.title,
                        artist: item.track.artist,
                        stage: "done".into(),
                        progress: 100.0,
                        speed_mbps: 0.0,
                        output_path: Some(out_path.to_string_lossy().to_string()),
                        error: None,
                    });
                }
                Err(err_msg) => {
                    let is_cancelled = cancel_c.load(Ordering::Relaxed);
                    emit_c(DownloadProgressEvent {
                        job_id,
                        track_id: item.track.id,
                        title: item.track.title,
                        artist: item.track.artist,
                        stage: if is_cancelled { "cancelled" } else { "error" }.into(),
                        progress: 0.0,
                        speed_mbps: 0.0,
                        output_path: None,
                        error: if is_cancelled { None } else { Some(err_msg) },
                    });
                }
            }
        });
        handles.push(handle);
    }

    for h in handles {
        let _ = h.await;
    }

    if archive_dirty.load(Ordering::Relaxed) {
        let snap = archive.read().await.clone();
        let _ = tokio::task::spawn_blocking(move || {
            let _ = snap.save();
        })
        .await;
    }

    Ok(())
}

/// Sniff the real container/codec from the first 12 bytes of a downloaded temp file so
/// YouTube WebM/Opus (itag 251) -> OPUS and M4A/AAC (itag 140) -> M4A hit true 0.08s
/// lossless `-c:a copy` Smart Remux instead of unnecessarily re-encoding with libopus/aac!
fn detect_downloaded_codec(path: &Path, fallback: StreamCodec) -> StreamCodec {
    use std::io::Read;
    let mut head = [0u8; 12];
    if let Ok(mut f) = std::fs::File::open(path) {
        if let Ok(n) = f.read(&mut head) {
            if n >= 4 {
                // WebM / Matroska (EBML header: 1A 45 DF A3) or Ogg (OggS) -> YouTube itag 251 Opus
                if head[0..4] == [0x1A, 0x45, 0xDF, 0xA3] || &head[0..4] == b"OggS" {
                    return StreamCodec::Opus;
                }
                // MP4 / M4A (ftyp box at bytes 4..8) -> YouTube itag 140 AAC
                if n >= 8 && &head[4..8] == b"ftyp" {
                    return StreamCodec::Aac;
                }
                // MP3 (ID3 tag or valid MPEG Layer III sync word — excludes ADTS AAC where layer bits == 00)
                if &head[0..3] == b"ID3"
                    || (head[0] == 0xFF
                        && (head[1] & 0xE0) == 0xE0
                        && (head[1] & 0x18) != 0x08
                        && (head[1] & 0x06) == 0x02)
                {
                    return StreamCodec::Mp3;
                }
            }
        }
    }
    fallback
}

/// Fetch synced `.lrc` lyrics (falling back to plain lyrics) from the free public LRCLIB API.
/// Runs concurrently with audio download/conversion so it adds ~0 ms latency and fails silently.
async fn fetch_lrclib_lyrics(
    http: &reqwest::Client,
    artist: &str,
    title: &str,
    duration_sec: u64,
) -> Option<String> {
    let a = artist.trim();
    let t = title.trim();
    if a.is_empty() || t.is_empty() || a.eq_ignore_ascii_case("unknown artist") || a.eq_ignore_ascii_case("local file") {
        return None;
    }
    let mut query: Vec<(&str, String)> = vec![
        ("artist_name", a.to_string()),
        ("track_name", t.to_string()),
    ];
    if duration_sec > 5 {
        query.push(("duration", duration_sec.to_string()));
    }
    let resp = http
        .get("https://lrclib.net/api/get")
        .query(&query)
        .header("User-Agent", concat!("Phazmo/", env!("CARGO_PKG_VERSION"), " (https://github.com/TomsoNtm/phazmo-converter)"))
        .timeout(std::time::Duration::from_secs(5))
        .send()
        .await
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let json: serde_json::Value = resp.json().await.ok()?;
    json["syncedLyrics"]
        .as_str()
        .or_else(|| json["plainLyrics"].as_str())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

/// Query SponsorBlock public API for `music_offtopic` segments (YouTube talking intros/outros).
/// Runs concurrently with audio download (~0 ms extra latency) and fails silently on 404/network errors.
async fn fetch_sponsorblock_trim(
    http: &reqwest::Client,
    video_id: &str,
    duration_sec: f64,
) -> (Option<f64>, Option<f64>) {
    let url = format!(
        "https://sponsor.ajay.app/api/skipSegments?videoID={}&category=music_offtopic",
        video_id
    );
    let resp = match http
        .get(&url)
        .header("User-Agent", concat!("Phazmo/", env!("CARGO_PKG_VERSION"), " (https://github.com/TomsoNtm/phazmo-converter)"))
        .timeout(std::time::Duration::from_millis(2500))
        .send()
        .await
    {
        Ok(r) if r.status().is_success() => r,
        _ => return (None, None),
    };
    let Ok(arr) = resp.json::<Vec<serde_json::Value>>().await else {
        return (None, None);
    };
    let mut trim_start: Option<f64> = None;
    let mut trim_end: Option<f64> = None;
    for item in arr {
        let Some(seg) = item["segment"].as_array() else { continue };
        let (Some(s), Some(e)) = (seg.first().and_then(|v| v.as_f64()), seg.get(1).and_then(|v| v.as_f64())) else {
            continue;
        };
        if e <= s + 1.0 {
            continue;
        }
        // Intro segment starting near 0s
        if s <= 2.5 && (duration_sec <= 0.0 || e < duration_sec * 0.45) {
            trim_start = Some(trim_start.map_or(e, |cur| cur.max(e)));
        }
        // Outro segment ending near track end
        if duration_sec > 20.0 && e >= duration_sec - 3.5 && s > duration_sec * 0.55 {
            trim_end = Some(trim_end.map_or(s, |cur| cur.min(s)));
        }
    }
    (trim_start, trim_end)
}

#[allow(clippy::too_many_arguments)]
async fn process_single_track<F>(
    job_id: &str,
    sc: &SoundCloudClient,
    daemon: &WarmYtDlpDaemon,
    ffmpeg_path: &str,
    target_dir: &Path,
    item: &DownloadTrackRequest,
    format: &crate::models::AudioFormat,
    quality: &crate::models::AudioQuality,
    embed_metadata: bool,
    embed_artwork: bool,
    normalize_audio: bool,
    flac_compression: u8,
    download_lyrics: bool,
    encoding_speed: EncodingSpeed,
    yt_cookies_browser: &str,
    sponsorblock_enabled: bool,
    embed_wav_markers: bool,
    reserved_paths: Arc<std::sync::Mutex<std::collections::HashSet<String>>>,
    dl_permit: tokio::sync::OwnedSemaphorePermit,
    cpu_sem: Arc<Semaphore>,
    cpu_max_permits: usize,
    cancel: Arc<AtomicBool>,
    emit: Arc<F>,
) -> Result<PathBuf, String>
where
    F: Fn(DownloadProgressEvent) + Send + Sync + 'static,
{
    let track = &item.track;
    let mut candidates = Vec::new();
    if let Some(ref best) = track.best_stream {
        candidates.push(best);
    }
    for s in &track.streams {
        if !candidates.iter().any(|c| c.url == s.url) {
            candidates.push(s);
        }
    }
    if candidates.is_empty() {
        return Err("No audio stream available for this track".to_string());
    }

    // Start fetching cover artwork in parallel with audio download!
    let art_future = async {
        if embed_artwork {
            fetch_artwork_bytes(&sc.http, track).await
        } else {
            None
        }
    };

    let local_source_path = candidates
        .first()
        .and_then(|c| c.url.strip_prefix("local::"))
        .map(PathBuf::from);
    let is_local = local_source_path.is_some();

    let temp_dir = std::env::temp_dir().join("sounddrop_tmp");
    tokio::fs::create_dir_all(&temp_dir)
        .await
        .map_err(|e| e.to_string())?;
    let cached_raw = temp_dir.join(format!("cache_v2_{}.raw", track.id));
    let cache_fresh = cached_raw.exists()
        && std::fs::metadata(&cached_raw)
            .and_then(|m| m.modified())
            .ok()
            .and_then(|t| t.elapsed().ok())
            .map(|age| age.as_secs() < 7200)
            .unwrap_or(false);
    let using_cache = !is_local && cache_fresh;
    let temp_input = if let Some(ref lp) = local_source_path {
        lp.clone()
    } else if using_cache {
        cached_raw.clone()
    } else {
        temp_dir.join(format!("{}.raw", uuid::Uuid::new_v4()))
    };

    let job_id_owned = job_id.to_string();
    let track_id = track.id;
    let title = track.title.clone();
    let artist = track.artist.clone();
    let emit_dl = emit.clone();

    let is_ytdlp = !is_local
        && candidates
            .first()
            .map(|c| c.url.starts_with("ytdlp::") || c.url.starts_with("ytmatch::"))
            .unwrap_or(false);

    // Optional synced lyrics (.lrc via LRCLIB) fetched concurrently so it adds ~0 ms latency
    let lyrics_handle = if download_lyrics && !is_local {
        let http_lrc = sc.http.clone();
        let lrc_artist = track.artist.clone();
        let lrc_title = track.title.clone();
        let lrc_dur = (track.duration_ms as f64 / 1000.0).round() as u64;
        Some(tokio::spawn(async move {
            fetch_lrclib_lyrics(&http_lrc, &lrc_artist, &lrc_title, lrc_dur).await
        }))
    } else {
        None
    };

    let mut sb_trim: (Option<f64>, Option<f64>) = (None, None);
    let user_has_manual_trim = item.trim_start_sec.map(|s| s > 0.05).unwrap_or(false)
        || item.trim_end_sec.map(|e| e > 0.05).unwrap_or(false);

    let (dl_res, artwork_bytes, source_codec): (Result<(), String>, Option<Vec<u8>>, StreamCodec) =
        if let Some(ref lp) = local_source_path {
            let lp_clone = lp.clone();
            let local_art = if embed_artwork {
                tokio::task::spawn_blocking(move || {
                    use lofty::prelude::*;
                    use lofty::probe::Probe;
                    Probe::open(&lp_clone)
                        .ok()
                        .and_then(|p| p.read().ok())
                        .and_then(|t| {
                            t.primary_tag()
                                .or_else(|| t.first_tag())
                                .and_then(|tag| tag.pictures().first())
                                .map(|pic| pic.data().to_vec())
                        })
                })
                .await
                .ok()
                .flatten()
            } else {
                None
            };
            let codec = candidates
                .first()
                .map(|c| c.codec.clone())
                .unwrap_or(StreamCodec::Original);
            (Ok(()), local_art, codec)
        } else if using_cache {
            let art = art_future.await;
            let fallback_codec = candidates
                .first()
                .map(|c| c.codec.clone())
                .unwrap_or(StreamCodec::Original);
            let detected = detect_downloaded_codec(&temp_input, fallback_codec);
            (Ok(()), art, detected)
        } else if is_ytdlp {
            let page_url = if let Some(spec) = candidates[0].url.strip_prefix("ytmatch::") {
                let t = Instant::now();
                let found = resolve_ytmatch_url(&sc.http, spec, &[]).await;
                trace::event("match", json!({ "ms": trace::ms(t), "url": found.as_ref().ok(), "error": found.as_ref().err() }));
                found?
            } else {
                candidates[0]
                    .url
                    .strip_prefix("ytdlp::")
                    .unwrap_or(&track.permalink_url)
                    .to_string()
            };
            let dl_start = Instant::now();
            let switched_source = AtomicBool::new(false);
            let progress = || {
                let (emit, job_id) = (emit_dl.clone(), job_id_owned.clone());
                let (title, artist) = (title.clone(), artist.clone());
                move |pct: f32, mbps: f32| {
                    emit(DownloadProgressEvent {
                        job_id: job_id.clone(),
                        track_id,
                        title: title.clone(),
                        artist: artist.clone(),
                        stage: "downloading".into(),
                        progress: pct * 0.8,
                        speed_mbps: mbps,
                        output_path: None,
                        error: None,
                    });
                }
            };
            let dl_fut = async {
                let mut url = page_url.clone();
                let mut refused: Vec<String> = Vec::new();
                loop {
                    // Arch 6 / 5 / 4 Hyper-Engine (pure Rust, then the warm in-RAM daemon)
                    let fast = daemon.fast_download_audio(&sc.http, &url, &temp_input, cancel.clone(), progress()).await;
                    let Err(fast_err) = fast else { return Ok(()) };
                    if cancel.load(Ordering::Relaxed) {
                        return Err("Cancelled".into());
                    }
                    // Final safety-net fallback to yt-dlp.exe CLI
                    let cookies_opt = Some(yt_cookies_browser).filter(|c| !c.trim().is_empty());
                    let res = if cookies_opt.is_none() && fast_err.contains(AGE_RESTRICTED) {
                        Err("This video is age-restricted (Sign in to confirm your age).".to_string())
                    } else {
                        download_with_ytdlp(&sc.http, &url, &temp_input, true, cookies_opt, cancel.clone(), progress())
                            .await
                    };
                    let Err(err) = res else { return Ok(()) };

                    // An age-restricted or removed video: the same song usually has another upload
                    let Some(spec) = candidates[0].url.strip_prefix("ytmatch::") else { return Err(err) };
                    if refused.len() >= 5 || !is_video_unavailable(&err) || cancel.load(Ordering::Relaxed) {
                        return Err(err);
                    }
                    refused.push(crate::universal::arch6::extract_youtube_video_id(&url).unwrap_or_else(|| url.clone()));
                    let other = resolve_ytmatch_url(&sc.http, spec, &refused).await;
                    trace::event("other_source", json!({ "url": other.as_ref().ok(), "error": other.as_ref().err() }));
                    let Ok(other) = other else { return Err(err) };
                    switched_source.store(true, Ordering::Relaxed);
                    url = other;
                }
            };
            let sb_fut = async {
                if sponsorblock_enabled && !user_has_manual_trim {
                    if let Some(vid) = crate::universal::arch6::extract_youtube_video_id(&page_url) {
                        return fetch_sponsorblock_trim(&sc.http, &vid, track.duration_ms as f64 / 1000.0).await;
                    }
                }
                (None, None)
            };
            let dl_fut = async {
                let res: Result<(), String> = dl_fut.await;
                trace::event("download", json!({ "ms": trace::ms(dl_start), "error": res.as_ref().err() }));
                res
            };
            let (dl, art, sb) = tokio::join!(dl_fut, art_future, sb_fut);
            trace::event("slot", json!({ "ms": trace::ms(dl_start) })); // download + cover + SponsorBlock
            // SponsorBlock times belong to the first video only
            if !switched_source.load(Ordering::Relaxed) {
                sb_trim = sb;
            }
            let detected = if dl.is_ok() {
                detect_downloaded_codec(&temp_input, StreamCodec::Original)
            } else {
                StreamCodec::Original
            };
            (dl, art, detected)
        } else {
            // Resolve signed CDN media URL, falling back through ranked streams if one returns 404/403
            let mut resolved_stream: Option<(&crate::models::StreamCandidate, String)> = None;
            let mut last_resolve_err = String::from("No audio stream available");
            for cand in candidates {
                match sc.resolve_media_url(&cand.url).await {
                    Ok(url) => {
                        resolved_stream = Some((cand, url));
                        break;
                    }
                    Err(e) => {
                        last_resolve_err = e.to_string();
                    }
                }
            }
            let (stream, media_url) = resolved_stream.ok_or(last_resolve_err)?;
            let codec = stream.codec.clone();

            let download_future = async {
                match stream.protocol {
                    StreamProtocol::Progressive => {
                        download_progressive(&sc.http, &media_url, &temp_input, cancel.clone(), |pct, mbps| {
                            emit_dl(DownloadProgressEvent {
                                job_id: job_id_owned.clone(),
                                track_id,
                                title: title.clone(),
                                artist: artist.clone(),
                                stage: "downloading".into(),
                                progress: pct * 0.8,
                                speed_mbps: mbps,
                                output_path: None,
                                error: None,
                            });
                        })
                        .await
                        .map_err(|e| e.to_string())
                    }
                    StreamProtocol::Hls => {
                        download_hls(&sc.http, &media_url, &temp_input, cancel.clone(), move |pct, mbps| {
                            emit_dl(DownloadProgressEvent {
                                job_id: job_id_owned.clone(),
                                track_id,
                                title: title.clone(),
                                artist: artist.clone(),
                                stage: "downloading".into(),
                                progress: pct * 0.8,
                                speed_mbps: mbps,
                                output_path: None,
                                error: None,
                            });
                        })
                        .await
                        .map_err(|e| e.to_string())
                    }
                }
            };
            let (dl, art) = tokio::join!(download_future, art_future);
            (dl, art, codec)
        };
    // Release network download slot IMMEDIATELY so the next playlist track starts downloading
    // while this track enters the weighted FFmpeg / CPU pool!
    drop(dl_permit);

    if let Err(e) = dl_res {
        if !using_cache && !is_local {
            let _ = tokio::fs::remove_file(&temp_input).await;
        }
        return Err(e);
    }

    if cancel.load(Ordering::Relaxed) {
        if !using_cache && !is_local {
            let _ = tokio::fs::remove_file(&temp_input).await;
        }
        return Err("Cancelled".into());
    }

    // Build unique output filename atomically across concurrent tasks in the batch
    let base_name = item
        .custom_filename
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .map(sanitize_filename)
        .unwrap_or_else(|| sanitize_filename(&track.suggested_filename));

    let ext = format.extension();
    let output_path = unique_path(target_dir, &base_name, ext, &reserved_paths);

    // Stage 2: Remux / Convert via FFmpeg (weighted CPU permit: 1 for lossless remux, 2 for transcode)
    let eff_trim_start = item.trim_start_sec.or(sb_trim.0);
    let eff_trim_end = item.trim_end_sec.or(sb_trim.1);
    let is_trimmed = eff_trim_start.map(|s| s > 0.05).unwrap_or(false)
        || eff_trim_end.map(|e| e > 0.05).unwrap_or(false);
    let has_filters = normalize_audio
        || item.fade_in_sec.map(|f| f > 0.05).unwrap_or(false)
        || item.fade_out_sec.map(|f| f > 0.05).unwrap_or(false);
    let is_remux = !is_trimmed
        && !has_filters
        && crate::downloader::ffmpeg::can_lossless_remux(&source_codec, format, quality);
    let (weight, ff_threads) =
        compute_job_cpu_budget(encoding_speed, cpu_max_permits, is_remux, format, normalize_audio);
    let cpu_wait = Instant::now();
    let _cpu_permit = cpu_sem
        .acquire_many(weight)
        .await
        .map_err(|_| "CPU pool closed".to_string())?;

    if cancel.load(Ordering::Relaxed) {
        if !using_cache && !is_local {
            let _ = tokio::fs::remove_file(&temp_input).await;
        }
        return Err("Cancelled".into());
    }

    emit(DownloadProgressEvent {
        job_id: job_id.to_string(),
        track_id: track.id,
        title: track.title.clone(),
        artist: track.artist.clone(),
        stage: "converting".into(),
        progress: 85.0,
        speed_mbps: 0.0,
        output_path: None,
        error: None,
    });

    let cpu_wait_ms = trace::ms(cpu_wait);
    let encode_start = Instant::now();
    let ff_res = process_audio(
        ffmpeg_path,
        &temp_input,
        &output_path,
        &source_codec,
        format,
        quality,
        eff_trim_start,
        eff_trim_end,
        track.duration_ms as f64 / 1000.0,
        item.fade_in_sec,
        item.fade_out_sec,
        normalize_audio,
        flac_compression,
        ff_threads,
    )
    .await;
    if !using_cache && !is_local {
        let _ = tokio::fs::remove_file(&temp_input).await;
    }
    if let Err(e) = ff_res {
        let _ = tokio::fs::remove_file(&output_path).await;
        return Err(e.to_string());
    }

    if cancel.load(Ordering::Relaxed) {
        let _ = tokio::fs::remove_file(&output_path).await;
        return Err("Cancelled".into());
    }

    let encode_ms = trace::ms(encode_start);
    let tag_start = Instant::now();

    // Stage 3: Embed Spotify-compatible metadata + Hi-Res Cover Art
    emit(DownloadProgressEvent {
        job_id: job_id.to_string(),
        track_id: track.id,
        title: track.title.clone(),
        artist: track.artist.clone(),
        stage: "tagging".into(),
        progress: 94.0,
        speed_mbps: 0.0,
        output_path: None,
        error: None,
    });

    let out_clone = output_path.clone();
    let fmt_clone = format.clone();
    let track_clone = track.clone();
    let tag_res = tokio::task::spawn_blocking(move || {
        write_metadata(
            &out_clone,
            &fmt_clone,
            &track_clone,
            embed_metadata,
            embed_artwork,
            artwork_bytes.as_deref(),
        )
    })
    .await
    .map_err(|e| e.to_string())?;
    if let Err(e) = tag_res {
        let _ = tokio::fs::remove_file(&output_path).await;
        return Err(e.to_string());
    }

    trace::event("convert", json!({
        "cpu_wait_ms": cpu_wait_ms, "encode_ms": encode_ms, "tag_ms": trace::ms(tag_start),
        "audio_ms": track.duration_ms, "remux": is_remux,
    }));

    // Optional 3.4: Embed Premiere Pro / Audition RIFF cue beat markers into WAV 24-bit exports
    if *format == AudioFormat::Wav && embed_wav_markers {
        if let Ok(analysis) = crate::downloader::analysis::analyze_track_musical(ffmpeg_path, &output_path).await {
            let p_wav = output_path.clone();
            let _ = tokio::task::spawn_blocking(move || {
                let mut beats = analysis.beat_times_sec;
                let total_sec = crate::downloader::metadata::read_existing_tags(&p_wav).duration_sec;
                crate::downloader::analysis::extend_beat_grid(&mut beats, analysis.bpm, total_sec);
                let _ = crate::downloader::analysis::append_wav_beat_markers(&p_wav, &beats, 48000);
            })
            .await;
        }
    }

    if let Some(lh) = lyrics_handle {
        if let Ok(Some(lrc_text)) = lh.await {
            let lrc_path = output_path.with_extension("lrc");
            let _ = tokio::fs::write(&lrc_path, lrc_text).await;
        }
    }

    Ok(output_path)
}

fn compute_cpu_permits(speed: EncodingSpeed, logical_cpus: usize) -> usize {
    let phys_est = (logical_cpus / 2).max(2);
    match speed {
        EncodingSpeed::Eco => 4, // 2 heavy workers (weight=2) or 4 remux workers (weight=1), matches v1.2.0
        EncodingSpeed::Balanced => phys_est.saturating_sub(2).clamp(2, 6),
        EncodingSpeed::Turbo => phys_est.clamp(2, 8),
    }
}

fn compute_job_cpu_budget(
    speed: EncodingSpeed,
    cpu_max_permits: usize,
    is_remux: bool,
    format: &AudioFormat,
    _normalize_audio: bool,
) -> (u32, u8) {
    if is_remux {
        return (1, 1);
    }
    match speed {
        EncodingSpeed::Eco => (2u32.min(cpu_max_permits as u32), 2),
        EncodingSpeed::Balanced | EncodingSpeed::Turbo => {
            // Only FLAC benefits from multi-threaded FFmpeg encoding (-threads 2, 2 permits).
            // Single-threaded encoders (libmp3lame, native aac, libopus) AND loudnorm (-14 LUFS)
            // scale linearly with 1 permit + `-threads 1`, keeping all 6/8 workers busy!
            if matches!(format, AudioFormat::Flac) {
                (2u32.min(cpu_max_permits as u32), 2)
            } else {
                (1, 1)
            }
        }
    }
}

fn unique_path(
    dir: &Path,
    stem: &str,
    ext: &str,
    reserved: &std::sync::Mutex<std::collections::HashSet<String>>,
) -> PathBuf {
    let mut guard = reserved.lock().unwrap_or_else(|e| e.into_inner());
    let candidate = dir.join(format!("{}.{}", stem, ext));
    let cand_key = candidate.to_string_lossy().to_lowercase();
    if !candidate.exists() && !guard.contains(&cand_key) {
        guard.insert(cand_key);
        return candidate;
    }
    for i in 2..999 {
        let next = dir.join(format!("{} ({}).{}", stem, i, ext));
        let next_key = next.to_string_lossy().to_lowercase();
        if !next.exists() && !guard.contains(&next_key) {
            guard.insert(next_key);
            return next;
        }
    }
    let fallback = dir.join(format!("{}_{}.{}", stem, uuid::Uuid::new_v4(), ext));
    guard.insert(fallback.to_string_lossy().to_lowercase());
    fallback
}

/// yt-dlp errors that no retry or other client can fix, because the video itself is not served to guests.
fn is_video_unavailable(err: &str) -> bool {
    let err = err.to_lowercase();
    // Whole phrases: "503 Service Unavailable" or "Requested format is not available" must not count
    [
        AGE_RESTRICTED,
        "video unavailable",
        "video is unavailable",
        "video is not available",
        "video is no longer available",
        "content isn't available",
        "not made this video available",
        "private video",
        "video is private",
        "has been removed",
        "drm protected",
    ]
    .iter()
    .any(|s| err.contains(s))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_only_a_missing_video_switches_the_source() {
        assert!(is_video_unavailable("ERROR: [youtube] x: Sign in to confirm your age. This video may be inappropriate"));
        assert!(is_video_unavailable("ERROR: [youtube] x: Video unavailable. This video is not available"));
        assert!(is_video_unavailable("[soundcloud] 1: This video is DRM protected"));
        assert!(!is_video_unavailable("HTTP Error 503: Service Unavailable"));
        assert!(!is_video_unavailable("Requested format is not available"));
        assert!(!is_video_unavailable("Sign in to confirm you're not a bot"));
    }

    #[test]
    fn test_unique_path_case_insensitive_collision() {
        let dir = tempfile::tempdir().expect("tempdir");
        let reserved = std::sync::Mutex::new(std::collections::HashSet::<String>::new());

        let p1 = unique_path(dir.path(), "Intro", "m4a", &reserved);
        let p2 = unique_path(dir.path(), "intro", "m4a", &reserved);
        let p3 = unique_path(dir.path(), "INTRO", "m4a", &reserved);

        assert_eq!(p1.file_name().unwrap().to_str().unwrap(), "Intro.m4a");
        assert_eq!(p2.file_name().unwrap().to_str().unwrap(), "intro (2).m4a");
        assert_eq!(p3.file_name().unwrap().to_str().unwrap(), "INTRO (3).m4a");
    }

    #[test]
    fn test_detect_downloaded_codec_sniffing() {
        let dir = tempfile::tempdir().expect("tempdir");

        let webm = dir.path().join("a.raw");
        std::fs::write(&webm, [0x1A, 0x45, 0xDF, 0xA3, 0, 0, 0, 0, 0, 0, 0, 0]).unwrap();
        assert_eq!(detect_downloaded_codec(&webm, StreamCodec::Original), StreamCodec::Opus);

        let ogg = dir.path().join("b.raw");
        std::fs::write(&ogg, b"OggS\x00\x02\x00\x00\x00\x00\x00\x00").unwrap();
        assert_eq!(detect_downloaded_codec(&ogg, StreamCodec::Original), StreamCodec::Opus);

        let m4a = dir.path().join("c.raw");
        std::fs::write(&m4a, b"\x00\x00\x00\x20ftypM4A ").unwrap();
        assert_eq!(detect_downloaded_codec(&m4a, StreamCodec::Original), StreamCodec::Aac);

        let mp3 = dir.path().join("d.raw");
        std::fs::write(&mp3, b"ID3\x03\x00\x00\x00\x00\x00\x00\x00\x00").unwrap();
        assert_eq!(detect_downloaded_codec(&mp3, StreamCodec::Original), StreamCodec::Mp3);

        let unknown = dir.path().join("e.raw");
        std::fs::write(&unknown, b"RIFF\x00\x00\x00\x00WAVE").unwrap();
        assert_eq!(detect_downloaded_codec(&unknown, StreamCodec::Original), StreamCodec::Original);
    }

    #[test]
    fn test_encoding_speed_worker_scaling() {
        // 16-thread (8-core) CPU
        assert_eq!(compute_cpu_permits(EncodingSpeed::Eco, 16), 4);
        assert_eq!(compute_cpu_permits(EncodingSpeed::Balanced, 16), 6);
        assert_eq!(compute_cpu_permits(EncodingSpeed::Turbo, 16), 8);
        // 8-thread (4-core) laptop
        assert_eq!(compute_cpu_permits(EncodingSpeed::Balanced, 8), 2);
        assert_eq!(compute_cpu_permits(EncodingSpeed::Turbo, 8), 4);
        // Single-threaded MP3 in Balanced/Turbo gets 1 permit & -threads 1
        assert_eq!(
            compute_job_cpu_budget(EncodingSpeed::Balanced, 6, false, &AudioFormat::Mp3, false),
            (1, 1)
        );
        // FLAC in Turbo gets 2 permits & -threads 2 (4 concurrent FLAC workers on 8-core)
        assert_eq!(
            compute_job_cpu_budget(EncodingSpeed::Turbo, 8, false, &AudioFormat::Flac, false),
            (2, 2)
        );
        // Eco keeps v1.2.0 baseline (2 permits out of 4 = 2 heavy workers, -threads 2)
        assert_eq!(
            compute_job_cpu_budget(EncodingSpeed::Eco, 4, false, &AudioFormat::Mp3, false),
            (2, 2)
        );
    }
}
