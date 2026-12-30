//! Is a doubtful match the right recording? Compares its sound with the 30-second sample that Spotify, Deezer or
//! Apple publishes.

use crate::identify::raw_fingerprint;
use crate::temp_files::TempFile;
use crate::trace;
use crate::universal::matches::SourceMatch;
use crate::universal::read_body;
use crate::universal::catalog::{self, Service, Song};
use crate::universal::ytdlp::{extract_spotify_track_id, OTHER_PERFORMER};
use reqwest::{Client, StatusCode};
use serde_json::{json, Value};
use std::collections::VecDeque;
use std::path::Path;
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// Label of a file whose sound is not the wanted song.
const OTHER_RECORDING: &str = "other recording";
/// Spotify refuses after some 200 samples in a row; it is then left alone for a while.
const REST: Duration = Duration::from_secs(15 * 60);
static REFUSED_AT: Mutex<Option<Instant>> = Mutex::new(None);

/// The song a sample is needed of.
#[derive(Debug, Clone, Default)]
pub struct Wanted {
    pub permalink: String,
    pub artist: String,
    pub title: String,
    /// 0 when unknown.
    pub seconds: f64,
}

/// Keeps the number of requests below what a service allows.
struct Limiter {
    max: usize,
    window: Duration,
    sent: Mutex<VecDeque<Instant>>,
    rest_until: Mutex<Option<Instant>>,
}

impl Limiter {
    const fn new(max: usize, window: Duration) -> Self {
        Self { max, window, sent: Mutex::new(VecDeque::new()), rest_until: Mutex::new(None) }
    }

    /// Waits for a free place, but not longer than `patience`: a sample is not worth holding up a download.
    async fn may_ask(&self, patience: Duration) -> bool {
        let deadline = Instant::now() + patience;
        loop {
            let free_at = {
                let now = Instant::now();
                if self.rest_until.lock().unwrap_or_else(|e| e.into_inner()).is_some_and(|until| now < until) {
                    return false;
                }
                let mut sent = self.sent.lock().unwrap_or_else(|e| e.into_inner());
                while sent.front().is_some_and(|at| now.duration_since(*at) >= self.window) {
                    sent.pop_front();
                }
                match sent.front() {
                    Some(first) if sent.len() >= self.max => *first + self.window,
                    _ => {
                        sent.push_back(now);
                        return true;
                    }
                }
            };
            if free_at > deadline {
                return false;
            }
            tokio::time::sleep_until(free_at.into()).await;
        }
    }

    fn rest(&self) {
        *self.rest_until.lock().unwrap_or_else(|e| e.into_inner()) = Some(Instant::now() + Duration::from_secs(60));
    }
}

/// Deezer allows 50 requests in 5 s and Apple about 20 a minute.
static DEEZER: Limiter = Limiter::new(8, Duration::from_secs(1));
static APPLE: Limiter = Limiter::new(18, Duration::from_secs(60));
const PATIENCE: Duration = Duration::from_secs(3);
/// For all services together; the download of the song goes on in the meantime.
const SAMPLE_TIMEOUT: Duration = Duration::from_secs(15);

/// Fingerprint of a sample from the first service that has one. None when nobody does or they do not answer in time.
pub async fn fetch_sample(http: &Client, ffmpeg: &str, wanted: &Wanted) -> Option<Vec<u32>> {
    let find = async {
        for service in ["spotify", "deezer", "apple"] {
            let url = match service {
                "spotify" => spotify_sample(http, wanted).await,
                "deezer" => deezer_sample(http, wanted).await,
                _ => apple_sample(http, wanted).await,
            };
            let Some(url) = url else { continue };
            let print = fingerprint_of(http, ffmpeg, &url).await;
            trace::event("sample", json!({ "service": service, "ok": print.is_some() }));
            if print.is_some() {
                return print;
            }
        }
        None
    };
    tokio::time::timeout(SAMPLE_TIMEOUT, find).await.ok().flatten()
}

fn get(http: &Client, url: &str) -> reqwest::RequestBuilder {
    http.get(url).header("User-Agent", "Mozilla/5.0").timeout(Duration::from_secs(5))
}

/// 30 seconds take up to about 1 MB.
const MAX_SAMPLE_BYTES: usize = 16 * 1024 * 1024;

async fn fingerprint_of(http: &Client, ffmpeg: &str, url: &str) -> Option<Vec<u32>> {
    let sample = read_body(get(http, url).send().await.ok()?.error_for_status().ok()?, MAX_SAMPLE_BYTES).await.ok()?;
    let ext = if url.contains(".m4a") { "m4a" } else { "mp3" };
    let file = TempFile::in_temp_dir("sample", ext).ok()?;
    tokio::fs::write(file.path(), &sample).await.ok()?;
    raw_fingerprint(ffmpeg, file.path(), None).await
}

async fn spotify_sample(http: &Client, wanted: &Wanted) -> Option<String> {
    if !wanted.permalink.contains("spotify") {
        return None;
    }
    let id = extract_spotify_track_id(&wanted.permalink)?;
    let refused_at = || REFUSED_AT.lock().unwrap_or_else(|e| e.into_inner());
    if refused_at().is_some_and(|at| at.elapsed() < REST) {
        return None;
    }
    let page = get(http, &format!("https://open.spotify.com/embed/track/{id}")).send().await.ok()?;
    if page.status() == StatusCode::TOO_MANY_REQUESTS {
        *refused_at() = Some(Instant::now());
    }
    sample_url(&page.error_for_status().ok()?.text().await.ok()?)
}

async fn ask(limiter: &Limiter, request: reqwest::RequestBuilder) -> Option<Value> {
    if !limiter.may_ask(PATIENCE).await {
        return None;
    }
    let answer = request.send().await.ok()?;
    if [StatusCode::FORBIDDEN, StatusCode::TOO_MANY_REQUESTS].contains(&answer.status()) {
        limiter.rest();
    }
    let answer: Value = answer.error_for_status().ok()?.json().await.ok()?;
    if answer["error"]["code"] == 4 {
        limiter.rest(); // Deezer's "Quota limit exceeded" comes with status 200
    }
    Some(answer)
}

/// Number of the song when the user gave a link to this very service.
fn own_id(wanted: &Wanted, service: Service) -> Option<String> {
    (catalog::service_of(&wanted.permalink) == Some(service)).then(|| catalog::song_id(service, &wanted.permalink)).flatten()
}

/// Artist and title for a search, None when the answer could not be checked.
fn search_words(wanted: &Wanted) -> Option<(String, String)> {
    let artist = crate::universal::ytdlp::extract_primary_artist(&wanted.artist).replace('"', " ");
    let title = wanted.title.split(['(', '[']).next().unwrap_or("").replace('"', " ");
    let is_known = wanted.seconds > 5.0 && !artist.trim().is_empty() && !title.trim().is_empty();
    is_known.then(|| (artist.trim().to_string(), title.trim().to_string()))
}

async fn deezer_sample(http: &Client, wanted: &Wanted) -> Option<String> {
    if let Some(id) = own_id(wanted, Service::Deezer) {
        let song = ask(&DEEZER, get(http, &format!("https://api.deezer.com/track/{id}"))).await?;
        return https(&song["preview"]);
    }
    let (artist, title) = search_words(wanted)?;
    for query in [format!("artist:\"{artist}\" track:\"{title}\""), format!("{artist} {title}")] {
        let answer = ask(&DEEZER, get(http, "https://api.deezer.com/search").query(&[("q", query.as_str()), ("limit", "15")])).await?;
        if let Some(url) = pick_deezer(&answer, wanted) {
            return Some(url);
        }
    }
    None
}

async fn apple_sample(http: &Client, wanted: &Wanted) -> Option<String> {
    let (artist, title) = search_words(wanted)?;
    let term = format!("{artist} {title}");
    let query = [("term", term.as_str()), ("media", "music"), ("entity", "song"), ("limit", "15")];
    pick_apple(&ask(&APPLE, get(http, "https://itunes.apple.com/search").query(&query)).await?, wanted)
}

fn https(v: &Value) -> Option<String> {
    v.as_str().filter(|u| u.starts_with("https://")).map(str::to_string)
}

fn is_wanted(wanted: &Wanted, artist: &Value, title: &Value, seconds: Option<f64>) -> bool {
    let (Some(artist), Some(title), Some(seconds)) = (artist.as_str(), title.as_str(), seconds) else { return false };
    let song = Song { artist: &wanted.artist, title: &wanted.title, seconds: wanted.seconds };
    catalog::is_same_song(&song, &Song { artist, title, seconds })
}

fn pick_deezer(answer: &Value, wanted: &Wanted) -> Option<String> {
    let songs = answer["data"].as_array()?.iter();
    songs.filter(|s| is_wanted(wanted, &s["artist"]["name"], &s["title"], s["duration"].as_f64())).find_map(|s| https(&s["preview"]))
}

fn pick_apple(answer: &Value, wanted: &Wanted) -> Option<String> {
    let songs = answer["results"].as_array()?.iter();
    let seconds = |s: &Value| s["trackTimeMillis"].as_f64().map(|ms| ms / 1000.0);
    songs.filter(|s| is_wanted(wanted, &s["artistName"], &s["trackName"], seconds(s))).find_map(|s| https(&s["previewUrl"]))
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
    found.reasons.retain(|r| r != "other channel" && r != "other title" && r != OTHER_PERFORMER);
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

    fn wanted() -> Wanted {
        Wanted { permalink: "https://open.spotify.com/track/x".into(), artist: "Daft Punk, Nile Rodgers".into(), title: "Get Lucky (feat. Nile Rodgers)".into(), seconds: 369.6 }
    }

    #[test]
    fn test_sample_of_another_service_has_to_be_the_same_song() {
        let song = |title: &str, sec: u64, name: &str, preview: &str| json!({ "title": title, "duration": sec, "artist": { "name": name }, "preview": preview });
        let answer = json!({ "data": [
            song("Get Lucky (Radio Edit)", 248, "Daft Punk", "https://d/radio"),
            song("Get Lucky", 369, "Piano Tribute", "https://d/tribute"),
            song("Get Lucky", 369, "Daft Punk", ""),
            song("Get Lucky", 369, "Daft Punk", "https://d/right"),
        ] });
        assert_eq!(pick_deezer(&answer, &wanted()).as_deref(), Some("https://d/right"));
        assert_eq!(pick_deezer(&json!({ "error": { "code": 4 } }), &wanted()), None);

        let song = |title: &str, ms: u64| json!({ "trackName": title, "trackTimeMillis": ms, "artistName": "Daft Punk & Nile Rodgers", "previewUrl": format!("https://a/{ms}.m4a") });
        let answer = json!({ "results": [song("Get Lucky (Daft Punk Remix)", 369_000), song("Get Lucky", 380_000), song("Get Lucky", 369_629)] });
        assert_eq!(pick_apple(&answer, &wanted()).as_deref(), Some("https://a/369629.m4a"));

        assert_eq!(search_words(&wanted()), Some(("Daft Punk".into(), "Get Lucky".into())));
        assert_eq!(search_words(&Wanted { seconds: 0.0, ..wanted() }), None, "nothing to check the length with");
        let link = |link: &str| own_id(&Wanted { permalink: link.into(), ..wanted() }, Service::Deezer);
        assert_eq!((link("https://www.deezer.com/track/3135556"), link("https://tidal.com/track/1")), (Some("3135556".into()), None));
    }

    #[tokio::test]
    async fn test_requests_stay_below_the_limit() {
        let limiter = Limiter::new(3, Duration::from_millis(400));
        let started = Instant::now();
        for _ in 0..3 {
            assert!(limiter.may_ask(Duration::ZERO).await);
        }
        assert!(started.elapsed().as_millis() < 200, "a few at once are fine");
        assert!(!limiter.may_ask(Duration::from_millis(50)).await);
        assert!(limiter.may_ask(Duration::from_secs(2)).await && started.elapsed().as_millis() >= 400);
        limiter.rest();
        assert!(!limiter.may_ask(Duration::from_secs(2)).await);
    }

    #[tokio::test]
    #[ignore]
    async fn test_live_samples_of_all_services_agree() {
        let http = Client::new();
        let ffmpeg = crate::downloader::ffmpeg::detect_ffmpeg().await.path.unwrap();
        let song = Wanted { permalink: String::new(), artist: "Daft Punk".into(), title: "Harder, Better, Faster, Stronger".into(), seconds: 224.7 };
        let deezer = deezer_sample(&http, &song).await.expect("Deezer has it");
        let apple = apple_sample(&http, &song).await.expect("Apple has it");
        println!("{deezer}\n{apple}");
        for url in [deezer, apple] {
            assert!(fingerprint_of(&http, &ffmpeg, &url).await.unwrap().len() > 100);
        }
        assert!(fetch_sample(&http, &ffmpeg, &song).await.is_some());
    }

    #[test]
    fn test_right_sound_clears_only_doubts_about_the_name() {
        let found = |reasons: &[&str], weak| SourceMatch { reasons: reasons.iter().map(|r| r.to_string()).collect(), weak, ..Default::default() };
        let mut renamed = found(&["other channel", "other title"], true);
        renamed.reasons.push(OTHER_PERFORMER.into());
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
