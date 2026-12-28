//! Is a doubtful match the right recording? Compares its sound with the 30-second sample Spotify publishes.

use crate::identify::raw_fingerprint;
use crate::temp_files::TempFile;
use crate::trace;
use crate::universal::matches::SourceMatch;
use crate::universal::ytdlp::extract_spotify_track_id;
use reqwest::{Client, StatusCode};
use serde_json::json;
use std::path::Path;
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// Label of a file whose sound is not the wanted song.
const OTHER_RECORDING: &str = "other recording";
/// Spotify refuses after some 200 samples in a row; it is then left alone for a while.
const REST: Duration = Duration::from_secs(15 * 60);
static REFUSED_AT: Mutex<Option<Instant>> = Mutex::new(None);

/// Fingerprint of the sample. None for other services, songs without a sample, and while Spotify refuses.
pub async fn fetch_sample(http: &Client, ffmpeg: &str, permalink: &str) -> Option<Vec<u32>> {
    if !permalink.contains("spotify") {
        return None;
    }
    let id = extract_spotify_track_id(permalink)?;
    let refused_at = || REFUSED_AT.lock().unwrap_or_else(|e| e.into_inner());
    if refused_at().is_some_and(|at| at.elapsed() < REST) {
        return None;
    }
    let get = |url: String| http.get(url).header("User-Agent", "Mozilla/5.0").timeout(Duration::from_secs(5)).send();
    let page = get(format!("https://open.spotify.com/embed/track/{id}")).await.ok()?;
    if page.status() == StatusCode::TOO_MANY_REQUESTS {
        *refused_at() = Some(Instant::now());
    }
    let url = sample_url(&page.error_for_status().ok()?.text().await.ok()?)?;
    let sample = get(url).await.ok()?.error_for_status().ok()?.bytes().await.ok()?;
    let file = TempFile::in_temp_dir("sample", "mp3").ok()?;
    tokio::fs::write(file.path(), &sample).await.ok()?;
    raw_fingerprint(ffmpeg, file.path(), None).await
}

fn sample_url(page: &str) -> Option<String> {
    let url = page.split_once("\"audioPreview\":{\"url\":\"")?.1.split('"').next()?;
    url.starts_with("https://").then(|| url.to_string())
}

/// None when the sound gives no clear answer.
pub async fn is_same_recording(ffmpeg: &str, file: &Path, sample: &[u32]) -> Option<bool> {
    let started = Instant::now();
    let print = raw_fingerprint(ffmpeg, file, None).await?;
    let difference = difference(sample, &print)?;
    trace::event("sound_check", json!({ "ms": trace::ms(started), "difference": difference }));
    verdict(difference)
}

/// Different bits per 32-bit item of the sample at its best place in the file. Parts found nowhere count as noise.
fn difference(sample: &[u32], print: &[u32]) -> Option<f64> {
    const NOISE: f64 = 16.0;
    let config = rusty_chromaprint::Configuration::preset_test2();
    let parts = rusty_chromaprint::match_fingerprints(sample, print, &config).ok()?;
    let better_than_noise: f64 = parts.iter().map(|p| (NOISE - p.score) * p.items_count as f64).sum();
    Some(NOISE - better_than_noise / sample.len().max(1) as f64)
}

/// Measured on 335 pairs of a sample and a file: up to about 6 for the right recording, 11 or more for another song
/// or another performance of the same piece.
fn verdict(difference: f64) -> Option<bool> {
    match difference {
        d if d <= 7.0 => Some(true),
        d if d >= 10.0 => Some(false),
        _ => None,
    }
}

/// The sound is right, so a strange channel or title no longer matters. Another length or version still does.
pub fn approve(found: &mut SourceMatch) {
    found.reasons.retain(|r| r != "other channel" && r != "other title");
    found.weak &= !found.reasons.is_empty();
}

pub fn mark_wrong(found: &mut SourceMatch) {
    found.reasons.insert(0, OTHER_RECORDING.into());
    found.weak = true;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_sample_is_found_inside_its_song_only() {
        // Any fixed noise will do as a fingerprint
        let noise = |seed: u32| (1..1500u32).map(|i| i.wrapping_mul(seed).wrapping_mul(i ^ 0x9E37_79B9).rotate_left(i % 31)).collect::<Vec<_>>();
        let (song, other) = (noise(2_654_435_761), noise(1_103_515_245));
        let sample = &song[400..640];
        assert_eq!(verdict(difference(sample, &song).unwrap()), Some(true));
        assert_eq!(verdict(difference(sample, &other).unwrap()), Some(false));
        assert_eq!(verdict(8.5), None);
    }

    #[test]
    fn test_sample_address_comes_from_the_embed_page() {
        let page = r#"{"title":"x","audioPreview":{"url":"https://p.scdn.co/mp3-preview/abc"},"hasVideo":false}"#;
        assert_eq!(sample_url(page).as_deref(), Some("https://p.scdn.co/mp3-preview/abc"));
        assert_eq!(sample_url(r#"{"audioPreview":null}"#), None);
    }

    #[test]
    fn test_right_sound_clears_only_doubts_about_the_name() {
        let found = |reasons: &[&str], weak| SourceMatch { reasons: reasons.iter().map(|r| r.to_string()).collect(), weak, ..Default::default() };
        let mut renamed = found(&["other channel", "other title"], true);
        approve(&mut renamed);
        assert_eq!((renamed.reasons.len(), renamed.weak), (0, false));
        let mut longer = found(&["+136 s", "other channel"], true);
        approve(&mut longer);
        assert_eq!((longer.reasons, longer.weak), (vec!["+136 s".to_string()], true));
        let mut wrong = found(&["other channel"], false);
        mark_wrong(&mut wrong);
        assert_eq!((wrong.reasons, wrong.weak), (vec!["other recording".to_string(), "other channel".to_string()], true));
    }
}
