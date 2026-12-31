//! Song lists typed by people: pasted tracklists, and chapter times from a video, its description or a paste.

use crate::library::cached_artist;
use crate::models::{
    DuplicateStatus, ResolveResult, StreamCandidate, StreamCodec, StreamKind, StreamProtocol, TrackInfo,
};
use crate::soundcloud::api::sanitize_filename;
use crate::universal::ytdlp::{ensure_ytdlp, hash_str_to_u64};
use crate::AppState;
use regex::Regex;
use std::path::Path;
use std::sync::LazyLock;
use tauri::State;

const MAX_LINES: usize = 2000;

macro_rules! re {
    ($name:ident, $pattern:expr) => {
        static $name: LazyLock<Regex> = LazyLock::new(|| Regex::new($pattern).expect("valid pattern"));
    };
}
re!(URL, r"https?://\S+");
re!(HEAD_TIME, r"^[\[(]?\s*(?:(\d{1,2}):)?(\d{1,3}):([0-5]\d)(?:\.\d+)?\s*[\])]?");
re!(HEAD_UNKNOWN_TIME, r"^[\[(]?\s*\?{1,2}:\?{2}(?::\?{2})?\s*[\])]?");
re!(TAIL_TIME, r"^(.*?)(?:\s+[-–—|@]\s+|\s+|\s*[\[(])(?:(\d{1,2}):)?(\d{1,3}):([0-5]\d)\s*[\])]?$");
re!(HEAD_NUMBER, r"^(?:#\s*\d{1,3}[.):]?\s+|[\[(]?\d{1,3}[.)\]]+\s*|\d{1,3}\t)");
re!(HEAD_NUMBER_DASH, r"^\d{1,3}\s*[-–—]\s+");
re!(BARE_NUMBER, r"^(\d{1,3})\s+\S");
re!(HEAD_MARK, r"^(?:[-–—•·*▶►>|:]+\s*|(?:w/|\+)\s+)");
re!(SEPARATOR, r"\s+[-–—−]+\s+");
re!(LOOSE_SEPARATOR, r"\t+|\s[-–—−]|[–—]|[-−]\s");
re!(BRACKET_AT_END, r"\s*\[([^\[\]]*)\]\s*$");
re!(VERSION_WORD, r"(?i)\b(re)?(mix|edit|version|dub|bootleg|vip|live|feat|ft|instrumental|acoustic|work|cover|mashup|flip|extended|original|master(ed)?|demo|acapella)\b");
re!(UNKNOWN, r"(?i)^(id\d*|\?+|unknown(\s+(track|artist|title))?)(\s*[(\[].*)?$");
re!(HEADING, r"(?i)^(full\s+)?(track\s?list(ing)?|set\s?list|play\s?list|songs?)\s*[:.-]*$");

#[derive(Debug, Clone, PartialEq)]
struct Line {
    time: Option<f64>,
    /// The time stands before the name, as in a real list, not somewhere at the end of a sentence.
    is_time_first: bool,
    numbered: bool,
    artist: Option<String>,
    title: String,
}

impl Line {
    fn skip_reason(&self) -> Option<&'static str> {
        if UNKNOWN.is_match(&self.title) || self.artist.as_deref().is_some_and(|a| UNKNOWN.is_match(a)) {
            Some("Unknown track (ID)")
        } else if self.artist.is_none() {
            Some("No artist")
        } else {
            None
        }
    }
}

fn seconds(c: &regex::Captures, first: usize) -> f64 {
    let n = |i: usize| c.get(i).and_then(|m| m.as_str().parse::<f64>().ok()).unwrap_or(0.0);
    n(first) * 3600.0 + n(first + 1) * 60.0 + n(first + 2)
}

/// `Artist - Title`; a line without a dash is only a title.
fn split_artist(text: &str) -> (Option<String>, String) {
    let found = SEPARATOR.find(text).or_else(|| LOOSE_SEPARATOR.find(text));
    if let Some(m) = found {
        let (artist, title) = (text[..m.start()].trim(), text[m.end()..].trim());
        if !artist.is_empty() && !title.is_empty() {
            return (Some(artist.to_string()), clean_title(title));
        }
    }
    (None, clean_title(text))
}

/// Drops `[Label]` at the end, but keeps `[Extended Mix]`.
fn clean_title(raw: &str) -> String {
    let mut title = raw.trim();
    while let Some(c) = BRACKET_AT_END.captures(title) {
        let rest = title[..c.get(0).unwrap().start()].trim();
        if rest.is_empty() || VERSION_WORD.is_match(&c[1]) {
            break;
        }
        title = rest;
    }
    title.trim_matches(|ch: char| ch.is_whitespace() || matches!(ch, '"' | '“' | '”')).to_string()
}

/// Takes numbers, times and bullets off the start of a line.
fn strip_head(raw: &str) -> (Option<f64>, bool, &str) {
    let (mut text, mut time, mut numbered) = (raw.trim(), None, false);
    loop {
        if let Some(c) = HEAD_TIME.captures(text) {
            let head = c.get(0).unwrap();
            let rest = &text[head.end()..];
            if head.as_str().ends_with(char::is_whitespace) || !rest.starts_with(|ch: char| ch.is_ascii_digit() || ch == ':') {
                time = time.or(Some(seconds(&c, 1)));
                text = rest.trim_start();
                continue;
            }
        }
        if let Some(m) = HEAD_UNKNOWN_TIME.find(text).or_else(|| HEAD_MARK.find(text)) {
            text = text[m.end()..].trim_start();
            continue;
        }
        if let Some(m) = HEAD_NUMBER.find(text).filter(|_| !numbered) {
            let rest = &text[m.end()..];
            // "3. 50 Cent" is a number, "2.5 Men" is not
            if m.as_str().ends_with(char::is_whitespace) || !rest.starts_with(|ch: char| ch.is_ascii_digit()) {
                numbered = true;
                text = rest.trim_start();
                continue;
            }
        }
        // "01 - Artist - Title", but not "808 - Title"
        if let Some(m) = HEAD_NUMBER_DASH.find(text).filter(|m| !numbered && SEPARATOR.is_match(&text[m.end()..])) {
            numbered = true;
            text = &text[m.end()..];
            continue;
        }
        return (time, numbered, text.trim());
    }
}

/// `is_chapters`: every line names a moment of one recording, so a time at the end is never a title.
fn parse_lines(text: &str, is_chapters: bool) -> Vec<Line> {
    let mut rows: Vec<(Option<f64>, bool, bool, String)> = Vec::new();
    let mut time_above = None;
    for raw in text.lines().take(MAX_LINES) {
        let raw = URL.replace_all(raw, " ");
        let (mut time, numbered, rest) = strip_head(&raw);
        let mut rest = rest.to_string();
        if !rest.chars().any(char::is_alphanumeric) && !rest.contains('?') {
            // Some pages put the time on a line of its own
            time_above = time.or(time_above);
            continue;
        }
        if HEADING.is_match(&rest) {
            continue;
        }
        let is_time_first = time.is_some();
        if time.is_none() {
            if let Some(c) = TAIL_TIME.captures(&rest) {
                let before = c[1].trim().to_string();
                // "Jay-Z - 4:44" is a title
                let is_title = SEPARATOR.is_match(&rest) && !SEPARATOR.is_match(&before);
                if !before.is_empty() && (is_chapters || !is_title) {
                    time = Some(seconds(&c, 2));
                    rest = before;
                }
            }
        }
        rows.push((time.or(time_above), is_time_first || time_above.is_some(), numbered, rest));
        time_above = None;
    }

    // "1 Artist - Title" is a number only when the lines count up; "50 Cent" is a name
    let bare: Vec<Option<u32>> = rows
        .iter()
        .map(|(_, _, numbered, rest)| BARE_NUMBER.captures(rest).filter(|_| !numbered).and_then(|c| c[1].parse().ok()))
        .collect();
    let counted = bare.iter().enumerate().filter(|(i, n)| n.is_some_and(|n| n as usize == i + 1)).count();
    if counted >= 3 && counted * 10 >= rows.len() * 6 {
        for (row, n) in rows.iter_mut().zip(bare) {
            if n.is_some() {
                row.2 = true;
                row.3 = row.3.trim_start_matches(|c: char| c.is_ascii_digit()).trim_start().to_string();
            }
        }
    }

    rows.into_iter()
        .map(|(time, is_time_first, numbered, rest)| {
            let (artist, title) = split_artist(&rest);
            Line { time, is_time_first, numbered, artist, title }
        })
        .filter(|l| !l.title.is_empty())
        .collect()
}

/// The first line names the list when only the others have a time or a number.
fn take_heading(lines: &mut Vec<Line>) -> Option<String> {
    let is_marked = |l: &Line| l.time.is_some() || l.numbered;
    if lines.len() < 3 || is_marked(&lines[0]) || !lines[1..].iter().all(is_marked) {
        return None;
    }
    let first = lines.remove(0);
    Some(match first.artist {
        Some(artist) => format!("{} - {}", artist, first.title),
        None => first.title,
    })
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TracklistResult {
    pub list: ResolveResult,
    /// Why a track is not selected, in track order.
    pub skip_reasons: Vec<Option<&'static str>>,
}

fn to_playlist(text: &str) -> Result<TracklistResult, String> {
    let mut lines = parse_lines(text, false);
    let title = take_heading(&mut lines).unwrap_or_else(|| "Pasted Tracklist".into());
    if lines.is_empty() {
        return Err("No songs found in the pasted text.".into());
    }
    let skip_reasons: Vec<_> = lines.iter().map(Line::skip_reason).collect();
    let tracks: Vec<TrackInfo> = lines
        .into_iter()
        .zip(&skip_reasons)
        .map(|(line, reason)| {
            let artist = line.artist.unwrap_or_default();
            // No length in the text, so the match is marked for checking after the download
            let spec = format!("{}|||{}|||", artist.replace("|||", " "), line.title.replace("|||", " "));
            // An unknown track has no stream: a search for "ID" would only bring a random song
            let stream = (*reason != Some("Unknown track (ID)")).then(|| StreamCandidate {
                kind: StreamKind::Transcoding,
                protocol: StreamProtocol::Progressive,
                codec: StreamCodec::Original,
                bitrate_kbps: 160,
                url: format!("ytmatch::{}", spec),
                badge: "YT Music".into(),
                is_original_download: false,
            });
            TrackInfo {
                id: hash_str_to_u64(&format!("tracklist:{}", spec.to_lowercase())),
                suggested_filename: sanitize_filename(&line.title),
                raw_title: line.title.clone(),
                title: line.title,
                uploader: artist.clone(),
                artist,
                album: None,
                genre: None,
                year: None,
                duration_ms: 0,
                playback_count: None,
                permalink_url: String::new(),
                artwork_url: None,
                artwork_url_hi_res: None,
                waveform_url: None,
                track_number: None,
                track_total: None,
                best_stream: stream.clone(),
                streams: stream.into_iter().collect(),
                duplicate_status: DuplicateStatus::None,
                bpm: None,
                initial_key: None,
                source_url: None,
            }
        })
        .collect();
    Ok(TracklistResult {
        list: ResolveResult {
            kind: "playlist".into(),
            artist: format!("{} tracks", tracks.len()),
            title,
            artwork_url: None,
            permalink_url: String::new(),
            tracks,
            duplicate_count: 0,
            missing_count: 0,
        },
        skip_reasons,
    })
}

#[tauri::command]
pub async fn parse_tracklist(
    state: State<'_, AppState>,
    text: String,
    output_dir: String,
    create_playlist_subfolder: bool,
) -> Result<TracklistResult, String> {
    let mut res = to_playlist(&text)?;
    let (archive, cache) = (state.archive.clone(), state.library_cache.clone());
    let folder = create_playlist_subfolder.then(|| res.list.title.clone());
    tokio::task::spawn_blocking(move || {
        // A copy, so a slow folder does not hold up downloads that want to add to the history
        let known = archive.blocking_read().clone();
        res.list.duplicate_count = known.annotate_tracks(
            &mut res.list.tracks,
            Path::new(&output_dir),
            folder.as_deref(),
            |path, meta| cached_artist(&cache, path, meta),
        );
        res
    })
    .await
    .map_err(|e| e.to_string())
}

#[derive(Debug, Clone, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Chapter {
    pub title: String,
    pub artist: Option<String>,
    pub start_sec: f64,
    pub end_sec: f64,
}

/// Lines with a time, in rising order. Text around them, as in a video description, is ignored.
fn chapters_from_text(text: &str, duration_sec: f64) -> Vec<Chapter> {
    let mut starts: Vec<(f64, Line)> = Vec::new();
    let lines = parse_lines(text, true);
    let is_list = lines.iter().filter(|l| l.is_time_first).count() >= 2;
    for line in lines.into_iter().filter(|l| l.is_time_first || !is_list) {
        let Some(t) = line.time else { continue };
        let is_next = starts.last().is_none_or(|(prev, _)| t >= prev + 1.0);
        if is_next && (duration_sec <= 0.0 || t < duration_sec - 1.0) {
            starts.push((t, line));
        }
    }
    if starts.len() < 2 {
        return vec![];
    }
    let ends: Vec<f64> = starts[1..].iter().map(|(t, _)| *t).chain([duration_sec]).collect();
    starts
        .into_iter()
        .zip(ends)
        .filter(|((start, _), end)| end > start)
        .map(|((start_sec, line), end_sec)| Chapter { title: line.title, artist: line.artist, start_sec, end_sec })
        .collect()
}

#[tauri::command]
pub fn parse_chapter_list(text: String, duration_sec: f64) -> Vec<Chapter> {
    chapters_from_text(&text, duration_sec)
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChapterScan {
    /// "chapters" set by the uploader, "description" for times read from its text, or "none".
    pub source: &'static str,
    pub chapters: Vec<Chapter>,
}

fn scan_video(json: &serde_json::Value) -> ChapterScan {
    let chapters: Vec<Chapter> = json["chapters"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|ch| {
            let (start_sec, end_sec) = (ch["start_time"].as_f64()?, ch["end_time"].as_f64()?);
            let raw = ch["title"].as_str().unwrap_or("").trim();
            // Titles are often "3. Artist - Title"
            let line = parse_lines(raw, true).into_iter().next();
            let (artist, title) = line.map_or((None, "Chapter".into()), |l| (l.artist, l.title));
            (end_sec > start_sec + 1.0).then_some(Chapter { title, artist, start_sec, end_sec })
        })
        .collect();
    if chapters.len() > 1 {
        return ChapterScan { source: "chapters", chapters };
    }
    let from_text = chapters_from_text(json["description"].as_str().unwrap_or(""), json["duration"].as_f64().unwrap_or(0.0));
    let source = if from_text.is_empty() { "none" } else { "description" };
    ChapterScan { source, chapters: from_text }
}

#[tauri::command]
pub async fn detect_track_chapters(state: State<'_, AppState>, url: String) -> Result<ChapterScan, String> {
    if !url.starts_with("https://") && !url.starts_with("http://") {
        return Err("This track has no page to read chapters from.".into());
    }
    let ytdlp = ensure_ytdlp(&state.sc.http).await?;
    let mut cmd = tokio::process::Command::new(&ytdlp);
    #[cfg(target_os = "windows")]
    cmd.creation_flags(0x08000000);
    cmd.kill_on_drop(true);
    cmd.args(["--dump-single-json", "--no-playlist", "--no-warnings", "--skip-download", "--", &url]);
    let out = crate::child_job::output(&mut cmd).await.map_err(|e| e.to_string())?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr);
        return Err(stderr.lines().find(|l| l.starts_with("ERROR:")).unwrap_or("The page could not be read.").to_string());
    }
    let json: serde_json::Value = serde_json::from_slice(&out.stdout).map_err(|e| e.to_string())?;
    Ok(scan_video(&json))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn songs(text: &str) -> Vec<(String, String)> {
        parse_lines(text, false).into_iter().map(|l| (l.artist.unwrap_or_default(), l.title)).collect()
    }

    #[test]
    fn numbers_and_times_are_removed_in_every_common_style() {
        for line in [
            "Daft Punk - Aerodynamic",
            "12:30 Daft Punk - Aerodynamic",
            "[1:02:30] Daft Punk – Aerodynamic",
            "(02:30) Daft Punk — Aerodynamic",
            "3. Daft Punk - Aerodynamic",
            "03) Daft Punk - Aerodynamic",
            "03 - Daft Punk - Aerodynamic",
            "#3 Daft Punk - Aerodynamic",
            "3. 12:30 Daft Punk - Aerodynamic",
            "12:30 3. Daft Punk - Aerodynamic",
            "00:00 - 03:45 Daft Punk - Aerodynamic",
            "12:30 | Daft Punk - Aerodynamic",
            "?:?? Daft Punk - Aerodynamic",
            "• Daft Punk - Aerodynamic",
            "w/ Daft Punk - Aerodynamic [VIRGIN]",
            "Daft Punk - Aerodynamic 12:30",
            "Daft Punk - Aerodynamic (12:30)",
            "Daft Punk\tAerodynamic",
            "Daft Punk -Aerodynamic",
            "Daft Punk - \"Aerodynamic\"",
            "Daft Punk - Aerodynamic https://example.com/x",
        ] {
            assert_eq!(songs(line), [("Daft Punk".to_string(), "Aerodynamic".to_string())], "{line}");
        }
    }

    #[test]
    fn names_that_look_like_numbers_or_times_stay() {
        let one = |l: &str| songs(l).remove(0);
        assert_eq!(one("50 Cent - In Da Club"), ("50 Cent".into(), "In Da Club".into()));
        assert_eq!(one("2 Unlimited - No Limit"), ("2 Unlimited".into(), "No Limit".into()));
        assert_eq!(one("Jay-Z - 4:44"), ("Jay-Z".into(), "4:44".into()));
        assert_eq!(one("The Strokes - 12:51"), ("The Strokes".into(), "12:51".into()));
        assert_eq!(one("Fisher - Losing It [Extended Mix] [Catch & Release]"), ("Fisher".into(), "Losing It [Extended Mix]".into()));
        assert_eq!(one("Jean-Michel Jarre - Oxygene - Part 4"), ("Jean-Michel Jarre".into(), "Oxygene - Part 4".into()));
        assert_eq!(songs("50 Cent - A\n2 Unlimited - B\n808 State - C").len(), 3);
        assert_eq!(songs("50 Cent - A\n2 Unlimited - B\n808 State - C")[2].0, "808 State");
        let counted = songs("1 Moby - Porcelain\n2 50 Cent - In Da Club\n3 Air - Sexy Boy");
        assert_eq!(counted[0].0, "Moby");
        assert_eq!(counted[1].0, "50 Cent");
    }

    #[test]
    fn unknown_tracks_and_lines_without_artist_say_why() {
        let res = to_playlist(
            "Boiler Room Berlin\nTracklist:\n00:00 Intro\n02:10 ID - ID\n05:00 Bicep - Glue\n09:00 ID (Bicep Remix)\n12:00 Bicep - ID\n----\n",
        )
        .unwrap();
        assert_eq!(res.list.title, "Boiler Room Berlin");
        let id = Some("Unknown track (ID)");
        assert_eq!(res.skip_reasons, [Some("No artist"), id, None, id, id]);
        assert!(res.list.tracks[1].best_stream.is_none());
        assert_eq!(res.list.tracks[2].best_stream.as_ref().unwrap().url, "ytmatch::Bicep|||Glue|||");
        assert_eq!(songs("Idles - Mother")[0].0, "Idles");
        assert!(parse_lines("Idles - Mother", false)[0].skip_reason().is_none());
        assert!(to_playlist("\n---\n").is_err());
    }

    #[test]
    fn times_become_chapters() {
        let text = "My mix, 60 min of music\nEvery Friday 20:15\n\n0:00 Intro\n3:10 Bicep - Glue\nBooking: me@example.com\n1:01:05 ID - ID\n9:99 no\nInstagram 5";
        let got = chapters_from_text(text, 3900.0);
        let short: Vec<_> = got.iter().map(|c| (c.title.as_str(), c.start_sec, c.end_sec)).collect();
        assert_eq!(short, [("Intro", 0.0, 190.0), ("Glue", 190.0, 3665.0), ("ID", 3665.0, 3900.0)]);
        assert_eq!(got[1].artist.as_deref(), Some("Bicep"));

        let own_line = chapters_from_text("00:00\nA - B\n04:00\nC - D", 600.0);
        assert_eq!(own_line.iter().map(|c| c.start_sec).collect::<Vec<_>>(), [0.0, 240.0]);
        let at_end = chapters_from_text("Intro - 0:00\nGlue - 3:10", 600.0);
        assert_eq!(at_end.iter().map(|c| c.title.as_str()).collect::<Vec<_>>(), ["Intro", "Glue"]);
        assert!(chapters_from_text("Doors open 20:00\nNo list here", 600.0).is_empty());
        assert_eq!(chapters_from_text("0:00 A\n1:00 B\n50:00 C", 120.0).len(), 2, "past the end");
    }

    #[test]
    fn description_is_read_only_without_real_chapters() {
        let mut json = serde_json::json!({
            "duration": 600.0, "description": "0:00 One\n5:00 Two",
            "chapters": [
                { "title": "1. Bicep - Glue", "start_time": 0.0, "end_time": 100.0 },
                { "title": "Outro", "start_time": 100.0, "end_time": 600.0 },
            ],
        });
        let scan = scan_video(&json);
        assert_eq!((scan.source, scan.chapters[0].title.as_str()), ("chapters", "Glue"));
        json["chapters"] = serde_json::Value::Null;
        let scan = scan_video(&json);
        assert_eq!((scan.source, scan.chapters.len()), ("description", 2));
        json["description"] = "nothing".into();
        assert_eq!(scan_video(&json).source, "none");
    }
}
