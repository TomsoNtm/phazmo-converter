//! Auto-ID: which song is in a file? First by its sound (AcoustID), then by its tags or name (iTunes).

use crate::downloader::ffmpeg::{background_ffmpeg, detect_ffmpeg};
use crate::storage::dedup::normalize_text;
use crate::{encode_base64, AppState};
use reqwest::Client;
use serde_json::Value;
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::time::Duration;
use tauri::State;

const ACOUSTID_APP_KEY: &str = "dka0Msy68w";

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IdentifiedTrack {
    title: String,
    artist: String,
    album: Option<String>,
    year: Option<u32>,
    artwork_url: Option<String>,
    /// "acoustid" (by the sound) or "itunes" (by the name, so only a possible match)
    source: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    hint: Option<String>,
}

#[derive(Debug)]
enum AcoustIdOutcome {
    Found(IdentifiedTrack),
    KeyError,
    NoMatch,
}

#[tauri::command]
pub async fn identify_audio_track(state: State<'_, AppState>, path: String) -> Result<IdentifiedTrack, String> {
    let path = PathBuf::from(path);
    let user_key = state.config.read().await.acoustid_user_key.trim().to_string();
    let file = path.clone();
    let read = tokio::task::spawn_blocking(move || file.is_file().then(|| length_and_name(&file))).await;
    let (seconds, wanted) = read.map_err(|e| e.to_string())?.ok_or("Audio file not found.")?;
    let mut hint: Option<String> = None;
    if user_key.is_empty() {
        hint = Some("Add a free AcoustID key in Settings for audio fingerprinting.".into());
    } else if let Some(print) = fingerprint(&path).await {
        match ask_acoustid(&state.sc.http, &print, seconds, &user_key).await {
            AcoustIdOutcome::Found(found) => return Ok(found),
            AcoustIdOutcome::KeyError => {
                hint = Some("AcoustID rejected your user key — check it in Settings.".into());
            }
            AcoustIdOutcome::NoMatch => {}
        }
    }
    match ask_itunes(&state.sc.http, &wanted, seconds).await {
        Ok(mut found) => {
            found.hint = hint;
            Ok(found)
        }
        Err(err) => match hint {
            Some(h) => Err(format!("{err} {h}")),
            None => Err(err),
        },
    }
}

/// What is known about a song before the search.
#[derive(Debug, PartialEq)]
struct Wanted {
    /// Empty when nobody knows
    artist: String,
    title: String,
}

impl Wanted {
    /// A title without an artist often is `Artist - Title`, maybe with a track number in front.
    fn new(artist: &str, title: &str) -> Self {
        let (artist, title) = (artist.trim(), title.trim());
        if artist.is_empty() {
            let parts: Vec<&str> = title.split(" - ").map(str::trim).filter(|p| !p.is_empty()).collect();
            let is_number = |p: &str| p.len() <= 3 && p.trim_end_matches('.').bytes().all(|b| b.is_ascii_digit());
            let parts = if parts.len() > 2 && is_number(parts[0]) { &parts[1..] } else { &parts[..] };
            if let [artist, title @ ..] = parts {
                if !title.is_empty() {
                    return Self { artist: artist.to_string(), title: title.join(" - ") };
                }
            }
        }
        Self { artist: artist.into(), title: title.into() }
    }
}

/// Length in seconds, and the name from the tags or else the file name.
fn length_and_name(path: &Path) -> (u64, Wanted) {
    use lofty::prelude::*;
    let stem = path.file_stem().and_then(|s| s.to_str()).unwrap_or("").to_string();
    let Ok(file) = lofty::probe::Probe::open(path).and_then(|p| p.read()) else { return (0, Wanted::new("", &stem)) };
    let tag = file.primary_tag().or_else(|| file.first_tag());
    let title = tag.and_then(|t| t.title()).unwrap_or_default();
    let artist = tag.and_then(|t| t.artist()).unwrap_or_default();
    let wanted = if title.trim().is_empty() { Wanted::new("", &stem) } else { Wanted::new(&artist, &title) };
    (file.properties().duration().as_secs(), wanted)
}

/// Chromaprint of the first minute, in the form AcoustID takes.
async fn fingerprint(path: &Path) -> Option<String> {
    let raw = raw_fingerprint(&detect_ffmpeg().await.path?, path, Some(60)).await?;
    let packed = rusty_chromaprint::FingerprintCompressor::from(&rusty_chromaprint::Configuration::preset_test2()).compress(&raw);
    Some(encode_base64(&packed).replace('+', "-").replace('/', "_").trim_end_matches('=').to_string())
}

/// Chromaprint of a file or of its first `seconds`.
pub async fn raw_fingerprint(ffmpeg: &str, path: &Path, seconds: Option<u32>) -> Option<Vec<u32>> {
    let mut cmd = background_ffmpeg(ffmpeg);
    cmd.args(["-loglevel", "error"]);
    if let Some(seconds) = seconds {
        cmd.args(["-t", &seconds.to_string()]);
    }
    cmd.arg("-i").arg(path).arg("-vn");
    let out = crate::child_job::output(cmd.args(["-ac", "1", "-ar", "11025", "-f", "s16le", "pipe:1"])).await.ok()?;
    if !out.status.success() || out.stdout.len() < 4096 {
        return None;
    }
    let print = move || {
        let samples: Vec<i16> = out.stdout.as_chunks().0.iter().map(|b| i16::from_le_bytes(*b)).collect();
        let config = rusty_chromaprint::Configuration::preset_test2();
        let mut printer = rusty_chromaprint::Fingerprinter::new(&config);
        printer.start(11025, 1).ok()?;
        printer.consume(&samples);
        printer.finish();
        Some(printer.fingerprint().to_vec()).filter(|raw| !raw.is_empty())
    };
    tokio::task::spawn_blocking(print).await.ok().flatten()
}

async fn ask_acoustid(http: &Client, fingerprint: &str, seconds: u64, user_key: &str) -> AcoustIdOutcome {
    let duration = seconds.max(30).to_string();
    let form = [
        ("client", ACOUSTID_APP_KEY),
        ("user", user_key),
        ("duration", duration.as_str()),
        ("fingerprint", fingerprint),
        ("meta", "recordings releasegroups"),
    ];
    let request = http.post("https://api.acoustid.org/v2/lookup").form(&form).timeout(Duration::from_secs(6));
    let Ok(resp) = request.send().await else { return AcoustIdOutcome::NoMatch };
    let Ok(body) = resp.json().await else { return AcoustIdOutcome::NoMatch };
    parse_acoustid_response(&body)
}

fn parse_acoustid_response(answer: &Value) -> AcoustIdOutcome {
    if answer["status"].as_str() == Some("error") {
        let code = answer["error"]["code"].as_u64();
        // 6 = invalid user key, 21 = user_key_required (enforced from 2027-01-01)
        if matches!(code, Some(6 | 21)) {
            return AcoustIdOutcome::KeyError;
        }
        return AcoustIdOutcome::NoMatch;
    }
    match acoustid_track(answer) {
        Some(track) => AcoustIdOutcome::Found(track),
        None => AcoustIdOutcome::NoMatch,
    }
}

/// The best sure result that names a recording.
fn acoustid_track(answer: &Value) -> Option<IdentifiedTrack> {
    let score = |r: &Value| r["score"].as_f64().unwrap_or(0.0);
    let results = answer["results"].as_array()?.iter();
    let best = results
        .filter(|r| score(r) >= 0.5 && r["recordings"].get(0).is_some())
        .max_by(|a, b| score(a).total_cmp(&score(b)))?;
    let recording = &best["recordings"][0];
    let artists = recording["artists"].as_array().into_iter().flatten().filter_map(|a| a["name"].as_str());
    let release = &recording["releasegroups"][0];
    let track = IdentifiedTrack {
        title: recording["title"].as_str().unwrap_or("").trim().to_string(),
        artist: artists.collect::<Vec<_>>().join(", "),
        album: release["title"].as_str().map(str::to_string),
        year: None,
        artwork_url: release["id"].as_str().map(|id| format!("https://coverartarchive.org/release-group/{id}/front-500")),
        source: "acoustid",
        hint: None,
    };
    Some(track).filter(|t| !t.title.is_empty() && !t.artist.is_empty())
}

async fn ask_itunes(http: &Client, wanted: &Wanted, seconds: u64) -> Result<IdentifiedTrack, String> {
    let words = format!("{} {}", wanted.artist, wanted.title).replace(['_', '-'], " ").split_whitespace().collect::<Vec<_>>().join(" ");
    if words.len() < 2 {
        return Err("Could not identify track acoustically or from filename.".into());
    }
    let answer = http
        .get("https://itunes.apple.com/search")
        .query(&[("term", words.as_str()), ("media", "music"), ("entity", "song"), ("limit", "6")])
        .timeout(Duration::from_secs(7))
        .send()
        .await
        .map_err(|e| format!("Auto-ID lookup failed: {}", e))?;
    itunes_track(&answer.json().await.map_err(|e| e.to_string())?, wanted, seconds)
}

/// Words without case, accents and punctuation.
fn words(text: &str) -> HashSet<String> {
    normalize_text(&text.replace(['\'', '’'], "")).split(' ').filter(|w| !w.is_empty()).map(str::to_string).collect()
}

/// The title without what stands in brackets (versions, guests), unless that is all of it.
fn core_words(title: &str) -> HashSet<String> {
    let mut depth = 0u32;
    let outside = title.chars().filter(|c| match c {
        '(' | '[' => {
            depth += 1;
            false
        }
        ')' | ']' => {
            depth = depth.saturating_sub(1);
            false
        }
        _ => depth == 0,
    });
    let core = words(&outside.collect::<String>());
    if core.is_empty() { words(title) } else { core }
}

/// Share of `part` that is in `whole`.
fn coverage(part: &HashSet<String>, whole: &HashSet<String>) -> f64 {
    if part.is_empty() { 0.0 } else { part.intersection(whole).count() as f64 / part.len() as f64 }
}

/// How well a song of the catalog fits what is known, up to 1. `None` when title or artist are different ones.
fn similarity(wanted: &Wanted, artist: &str, title: &str) -> Option<f64> {
    const ENOUGH: f64 = 0.6;
    let all_wanted = &words(&wanted.artist) | &words(&wanted.title);
    let all_found = &words(artist) | &words(title);
    let same_title = coverage(&core_words(title), &all_wanted) >= ENOUGH && coverage(&core_words(&wanted.title), &all_found) >= ENOUGH;
    // The tag may hold the name of a channel while the real artist stands in the title
    let same_artist = wanted.artist.is_empty()
        || coverage(&words(&wanted.artist), &all_found) >= ENOUGH
        || coverage(&words(artist), &all_wanted) >= ENOUGH;
    let shared = all_wanted.intersection(&all_found).count() as f64;
    (same_title && same_artist).then(|| 2.0 * shared / (all_wanted.len() + all_found.len()) as f64)
}

/// A text search always returns something, so songs with another name or a clearly different length are left out.
fn itunes_track(answer: &Value, wanted: &Wanted, seconds: u64) -> Result<IdentifiedTrack, String> {
    let results = answer["results"].as_array().ok_or("No matches found.")?;
    let difference = |r: &Value| match r["trackTimeMillis"].as_u64().unwrap_or(0) / 1000 {
        0 => 0,
        _ if seconds == 0 => 0,
        length => length.abs_diff(seconds),
    };
    let name = |r: &Value, field: &str| r[field].as_str().unwrap_or_default().to_string();
    let (best, _) = results
        .iter()
        .filter(|r| difference(r) <= 10)
        .filter_map(|r| Some((r, similarity(wanted, &name(r, "artistName"), &name(r, "trackName"))?)))
        // The most similar one, then the closest length, then the order of iTunes
        .min_by(|(a, a_fits), (b, b_fits)| b_fits.total_cmp(a_fits).then(difference(a).cmp(&difference(b))))
        .ok_or("No matching track found.")?;
    let text = |name: &str| best[name].as_str().map(str::trim).filter(|s| !s.is_empty()).map(str::to_string);
    Ok(IdentifiedTrack {
        title: text("trackName").ok_or("No matching track found.")?,
        artist: text("artistName").unwrap_or_default(),
        album: text("collectionName"),
        year: text("releaseDate").and_then(|d| d.get(..4)?.parse().ok()),
        artwork_url: text("artworkUrl100").map(|u| u.replace("100x100bb", "600x600bb")),
        source: "itunes",
        hint: None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn test_acoustid_answer_needs_a_sure_named_recording() {
        let recording = json!({ "title": " Song ", "artists": [{ "name": "A" }, { "name": "B" }], "releasegroups": [{ "id": "x1", "title": "LP" }] });
        let found = acoustid_track(&json!({ "results": [
            { "score": 0.99 }, // no recording behind it
            { "score": 0.6, "recordings": [{ "title": "Other", "artists": [{ "name": "C" }] }] },
            { "score": 0.9, "recordings": [recording] },
        ]}))
        .unwrap();
        assert_eq!((found.title.as_str(), found.artist.as_str(), found.album.as_deref()), ("Song", "A, B", Some("LP")));
        assert_eq!(found.source, "acoustid");
        assert_eq!(found.artwork_url.as_deref(), Some("https://coverartarchive.org/release-group/x1/front-500"));
        assert!(acoustid_track(&json!({ "results": [{ "score": 0.4, "recordings": [recording] }] })).is_none());
        assert!(acoustid_track(&json!({ "status": "error" })).is_none());
    }

    #[test]
    fn test_acoustid_detects_missing_or_invalid_user_key() {
        assert!(matches!(
            parse_acoustid_response(&json!({ "status": "error", "error": { "code": 21, "message": "user key required" } })),
            AcoustIdOutcome::KeyError
        ));
        assert!(matches!(
            parse_acoustid_response(&json!({ "status": "error", "error": { "code": 6, "message": "invalid user API key" } })),
            AcoustIdOutcome::KeyError
        ));
        assert!(matches!(
            parse_acoustid_response(&json!({ "status": "error", "error": { "code": 5, "message": "internal error" } })),
            AcoustIdOutcome::NoMatch
        ));
    }

    #[test]
    fn test_itunes_answer_must_have_a_similar_length() {
        let song = |name: &str, seconds: u64| json!({ "trackName": name, "artistName": "A", "trackTimeMillis": seconds * 1000, "releaseDate": "2020-05-01T00:00:00Z", "artworkUrl100": "https://x/100x100bb.jpg" });
        let answer = json!({ "results": [song("Song (Long)", 300), song("Song (Near)", 205), song("Song (Same)", 200)] });
        let wanted = Wanted::new("A", "Song");
        let found = itunes_track(&answer, &wanted, 200).unwrap();
        assert_eq!((found.title.as_str(), found.year, found.artwork_url.as_deref()), ("Song (Same)", Some(2020), Some("https://x/600x600bb.jpg")));
        let sent = serde_json::to_value(&found).unwrap();
        assert_eq!((sent["source"].as_str(), sent["artworkUrl"].as_str()), (Some("itunes"), Some("https://x/600x600bb.jpg")));
        assert_eq!(itunes_track(&answer, &wanted, 0).unwrap().title, "Song (Long)", "the first one when the length is not known");
        assert_eq!(itunes_track(&answer, &wanted, 100).unwrap_err(), "No matching track found.");
        assert_eq!(itunes_track(&json!({}), &wanted, 100).unwrap_err(), "No matches found.");
    }

    #[test]
    fn test_itunes_answer_must_have_a_similar_name() {
        let song = |artist: &str, name: &str, seconds: u64| json!({ "trackName": name, "artistName": artist, "trackTimeMillis": seconds * 1000 });
        let answer = json!({ "results": [
            song("Britney Spears", "Stronger", 200), song("Kanye West", "Gold Digger", 200),
            song("Kanye West", "Stronger (Live)", 200), song("Kanye West", "Stronger", 207),
        ]});
        let found = |wanted: &Wanted| itunes_track(&answer, wanted, 200).map(|t| format!("{} - {}", t.artist, t.title));
        assert_eq!(found(&Wanted::new("Kanye West", "Stronger")).unwrap(), "Kanye West - Stronger", "the name counts more than the length");
        assert_eq!(found(&Wanted::new("", "03 - Kanye West - Stronger (Official Video)")).unwrap(), "Kanye West - Stronger");
        assert_eq!(found(&Wanted::new("Some Channel", "KANYE WEST - Stronger")).unwrap(), "Kanye West - Stronger");
        assert_eq!(found(&Wanted::new("", "Stronger")).unwrap(), "Britney Spears - Stronger", "nothing else is known");
        for (artist, title) in [("Kanye West", "Power"), ("Daft Punk", "Stronger"), ("", "Daft Punk - Stronger"), ("", "Track 01"), ("", "???")] {
            assert!(found(&Wanted::new(artist, title)).is_err(), "{artist} {title}");
        }
        assert!(similarity(&Wanted::new("Beyonce", "Dont Hurt Yourself"), "Beyoncé", "Don't Hurt Yourself (feat. Jack White)").is_some());
        assert!(similarity(&Wanted::new("Queen", "Under Pressure"), "Queen & David Bowie", "Under Pressure").is_some());
        assert!(similarity(&Wanted::new("Avicii", "Levels"), "Nick Jonas", "Levels").is_none());
    }
}
