//! Playlist files for other programs. Tracks keep the order given by the caller.

use crate::downloader::analysis::analyze_track_musical;
use crate::downloader::ffmpeg::detect_ffmpeg;
use crate::downloader::musical_key::MusicalKey;
use crate::models::LibraryTrack;
use crate::universal::cancelled;
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{AppHandle, Emitter};

/// A cue point for Rekordbox. `num` 0-7 is hot cue A-H; any other number gives only a memory cue.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RekordboxCue {
    #[serde(default)]
    pub name: String,
    #[serde(alias = "start_sec")]
    pub start_sec: f64,
    #[serde(default)]
    pub num: i32,
}

/// Constant tempo from the first beat on.
#[derive(Debug, Clone, Copy)]
struct BeatGrid {
    first_beat_sec: f64,
    bpm: f64,
}

/// What a Rekordbox file can hold besides the tags, by track path.
#[derive(Default)]
struct RekordboxExtras {
    grids: HashMap<String, BeatGrid>,
    cues: HashMap<String, Vec<RekordboxCue>>,
}

/// Grids for all tracks. A first beat the caller does not know is measured from the file; a track
/// where that fails gets no grid, because one that starts at a wrong place is worse than none.
/// `progress` gets the number of finished tracks, first 0.
async fn beat_grids(
    tracks: &[LibraryTrack],
    first_beats: &HashMap<String, f64>,
    progress: impl Fn(usize),
) -> HashMap<String, BeatGrid> {
    let ffmpeg = &detect_ffmpeg().await.path;
    let grid_of = |track: LibraryTrack| async move {
        let tagged = track.bpm.filter(|b| b.is_finite() && *b > 0.0);
        let known = first_beats.get(&track.path).copied().filter(|s| s.is_finite() && *s >= 0.0);
        if let (Some(bpm), Some(first_beat_sec)) = (tagged, known) {
            return Some((track.path, BeatGrid { first_beat_sec, bpm }));
        }
        let found = analyze_track_musical(ffmpeg.as_deref()?, Path::new(&track.path)).await.ok()?;
        let first_beat_sec = known.or(found.beat_times_sec.first().map(|b| *b as f64))?;
        let bpm = tagged.or(Some(found.bpm).filter(|b| *b > 0.0))?;
        Some((track.path, BeatGrid { first_beat_sec, bpm }))
    };
    let mut work = futures_util::stream::iter(tracks.to_vec()).map(grid_of).buffer_unordered(4);
    let mut grids = HashMap::new();
    let mut done = 0;
    progress(done);
    while let Some(grid) = work.next().await {
        grids.extend(grid);
        done += 1;
        progress(done);
    }
    grids
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct RekordboxExportProgress {
    /// Finished files, also those without a grid
    pub done: usize,
    pub total: usize,
}

const CANCELLED: &str = "Cancelled";
static CANCEL: AtomicBool = AtomicBool::new(false);
/// One at a time, because the flag and the progress belong to a single export.
static RUNNING: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

/// Stop the export that measures beat grids. It ends with the error `Cancelled` and writes no file.
#[tauri::command]
pub fn cancel_rekordbox_export() {
    CANCEL.store(true, Ordering::Relaxed);
}

/// Write a playlist. `format`: `rekordbox` (XML), or `m3u8`, `serato` and `traktor` (all .m3u8).
/// The playlist is called like the file unless `playlist_name` says otherwise.
/// `include_beatgrid`, `cues` and `first_beats` (seconds) are for Rekordbox only; both maps go by track path.
/// With `include_beatgrid` it sends `rekordbox-export-progress` after every file.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn export_library_playlist(
    app: AppHandle,
    dest_path: String,
    format: String,
    tracks: Vec<LibraryTrack>,
    playlist_name: Option<String>,
    include_beatgrid: Option<bool>,
    cues: Option<HashMap<String, Vec<RekordboxCue>>>,
    first_beats: Option<HashMap<String, f64>>,
) -> Result<usize, String> {
    let _only = if include_beatgrid == Some(true) {
        let only = RUNNING.try_lock().map_err(|_| "Another export is still running.".to_string())?;
        CANCEL.store(false, Ordering::Relaxed);
        Some(only)
    } else {
        None
    };
    let progress = move |event| drop(app.emit("rekordbox-export-progress", event));
    export(dest_path, format, tracks, playlist_name, include_beatgrid, cues, first_beats, &CANCEL, progress).await
}

#[allow(clippy::too_many_arguments)]
async fn export(
    dest_path: String,
    format: String,
    tracks: Vec<LibraryTrack>,
    playlist_name: Option<String>,
    include_beatgrid: Option<bool>,
    cues: Option<HashMap<String, Vec<RekordboxCue>>>,
    first_beats: Option<HashMap<String, f64>>,
    cancel: &AtomicBool,
    progress: impl Fn(RekordboxExportProgress),
) -> Result<usize, String> {
    if tracks.is_empty() {
        return Err("No tracks to export.".into());
    }
    let out = PathBuf::from(dest_path.trim());
    let is_xml = out.extension().is_some_and(|e| e.eq_ignore_ascii_case("xml"));
    let name = playlist_name
        .filter(|n| !n.trim().is_empty())
        .or_else(|| out.file_stem().map(|s| s.to_string_lossy().into_owned()))
        .unwrap_or_else(|| "Phazmo".into());
    let content = if format.trim().eq_ignore_ascii_case("rekordbox") || is_xml {
        let grids = match include_beatgrid {
            Some(true) => {
                let (first_beats, total) = (first_beats.unwrap_or_default(), tracks.len());
                tokio::select! {
                    biased;
                    // Dropping the analysis also stops its FFmpeg
                    _ = cancelled(cancel) => return Err(CANCELLED.into()),
                    grids = beat_grids(&tracks, &first_beats, |done| progress(RekordboxExportProgress { done, total })) => grids,
                }
            }
            _ => HashMap::new(),
        };
        rekordbox_xml(&tracks, name.trim(), &RekordboxExtras { grids, cues: cues.unwrap_or_default() })
    } else {
        m3u8(tracks.iter().map(|t| (t, t.path.clone())))
    };
    tokio::fs::write(&out, content.as_bytes())
        .await
        .map_err(|e| format!("Failed to write playlist: {}", e))?;
    Ok(tracks.len())
}

/// A line that starts with `#` is a comment for players, so such a file name gets `./` in front.
pub fn playlist_line(path: &str) -> String {
    if path.starts_with('#') { format!("./{path}") } else { path.to_string() }
}

/// Extended M3U with one `(track, path to write)` per entry.
pub fn m3u8<'a>(tracks: impl Iterator<Item = (&'a LibraryTrack, String)>) -> String {
    let one_line = |s: &str| s.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut text = String::from("#EXTM3U\n");
    for (track, path) in tracks {
        let (artist, title) = (one_line(&track.artist), one_line(&track.title));
        let shown = if artist.is_empty() { title } else { format!("{artist} - {title}") };
        text.push_str(&format!("#EXTINF:{},{}\n{}\n", track.duration_sec, shown, playlist_line(&path)));
    }
    text
}

fn escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '"' => out.push_str("&quot;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            c if c.is_control() => out.push(' '), // not allowed in XML 1.0
            c => out.push(c),
        }
    }
    out
}

fn kind(ext: &str) -> String {
    match ext.to_ascii_lowercase().as_str() {
        "aif" | "aiff" => "AIFF File".into(),
        other => format!("{} File", other.to_ascii_uppercase()),
    }
}

/// `<TEMPO>` and `<POSITION_MARK>` lines of one track.
fn track_marks(track: &LibraryTrack, extras: &RekordboxExtras) -> String {
    let mut xml = String::new();
    if let Some(grid) = extras.grids.get(&track.path) {
        xml.push_str(&format!(
            "      <TEMPO Inizio=\"{:.3}\" Bpm=\"{:.2}\" Metro=\"4/4\" Battito=\"1\"/>\n",
            grid.first_beat_sec, grid.bpm
        ));
    }
    let cues = extras.cues.get(&track.path).map(Vec::as_slice).unwrap_or_default();
    for cue in cues.iter().filter(|c| c.start_sec.is_finite()) {
        // Older players have no hot cues, so each one is also a memory cue (-1)
        for num in Some(cue.num).filter(|n| (0..8).contains(n)).into_iter().chain([-1]) {
            xml.push_str(&format!(
                "      <POSITION_MARK Name=\"{}\" Type=\"0\" Start=\"{:.3}\" Num=\"{num}\"/>\n",
                escape(&cue.name),
                cue.start_sec.max(0.0)
            ));
        }
    }
    xml
}

fn rekordbox_xml(tracks: &[LibraryTrack], name: &str, extras: &RekordboxExtras) -> String {
    let count = tracks.len();
    let mut xml = String::from("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n");
    xml.push_str("<DJ_PLAYLISTS Version=\"1.0.0\">\n");
    xml.push_str(concat!("  <PRODUCT Name=\"Phazmo\" Version=\"", env!("CARGO_PKG_VERSION"), "\" Company=\"Phazmo\"/>\n"));
    xml.push_str(&format!("  <COLLECTION Entries=\"{count}\">\n"));
    for (idx, track) in tracks.iter().enumerate() {
        let location = url::Url::from_file_path(Path::new(&track.path))
            .map(|u| u.to_string().replace("file:///", "file://localhost/"))
            .unwrap_or_else(|_| format!("file://localhost/{}", track.path.replace('\\', "/")));
        let key = track.initial_key.as_deref().map(str::trim).filter(|k| !k.is_empty());
        let fields = [
            ("TrackID", Some((idx + 1).to_string())),
            ("Name", Some(track.title.clone())),
            ("Artist", Some(track.artist.clone())),
            ("Album", track.album.clone().filter(|a| !a.trim().is_empty())),
            ("Kind", Some(kind(&track.ext))),
            ("Size", Some(track.size_bytes.to_string())),
            ("TotalTime", Some(track.duration_sec.to_string())),
            ("TrackNumber", track.track_number.map(|n| n.to_string())),
            ("Year", track.year.map(|y| y.to_string())),
            ("AverageBpm", track.bpm.filter(|b| *b > 0.0).map(|b| format!("{b:.2}"))),
            ("Tonality", key.map(|k| MusicalKey::parse(k).map_or_else(|| k.to_string(), MusicalKey::tag_text))),
            ("Location", Some(location)),
        ];
        xml.push_str("    <TRACK");
        for (field, value) in fields.into_iter().filter_map(|(f, v)| Some((f, v?))) {
            xml.push_str(&format!(" {field}=\"{}\"", escape(&value)));
        }
        let marks = track_marks(track, extras);
        if marks.is_empty() {
            xml.push_str("/>\n");
        } else {
            xml.push_str(&format!(">\n{marks}    </TRACK>\n"));
        }
    }
    xml.push_str("  </COLLECTION>\n  <PLAYLISTS>\n    <NODE Type=\"0\" Name=\"ROOT\" Count=\"1\">\n");
    xml.push_str(&format!("      <NODE Name=\"{}\" Type=\"1\" KeyType=\"0\" Entries=\"{count}\">\n", escape(name)));
    for id in 1..=count {
        xml.push_str(&format!("        <TRACK Key=\"{id}\"/>\n"));
    }
    xml.push_str("      </NODE>\n    </NODE>\n  </PLAYLISTS>\n</DJ_PLAYLISTS>\n");
    xml
}

#[cfg(test)]
pub mod tests {
    use super::*;

    pub fn track(path: &str, title: &str) -> LibraryTrack {
        serde_json::from_value(serde_json::json!({
            "path": path, "filename": "", "title": title, "artist": "A & B", "durationSec": 61, "ext": "mp3",
            "sizeBytes": 5, "modifiedMs": 0, "album": "LP \"1\"", "year": 1999, "trackNumber": 4,
            "bpm": 127.52, "initialKey": "8A (Am)"
        }))
        .unwrap()
    }

    #[tokio::test]
    async fn rekordbox_gets_beat_grid_and_cues() {
        let dir = tempfile::tempdir().unwrap();
        let out = dir.path().join("set.xml");
        let tracks = vec![track(r"C:\Music\one.mp3", "One"), track(r"C:\Music\two.mp3", "Two")];
        // As the window sends it
        let cues = serde_json::from_value(serde_json::json!({
            r"C:\Music\one.mp3": [
                { "name": "Drop <\"A\" & 'B'>\n", "startSec": 32.5, "num": 1 },
                { "name": "Memory", "startSec": 64, "num": -1 },
                { "name": "Early", "start_sec": -0.01, "num": 0 }
            ]
        }));
        let beats = HashMap::from([(tracks[0].path.clone(), 0.1234)]);
        let events = std::sync::Mutex::new(Vec::new());
        export(
            out.to_string_lossy().into(), "rekordbox".into(), tracks.clone(), None, Some(true), Some(cues.unwrap()), Some(beats),
            &AtomicBool::new(false), |e| events.lock().unwrap().push((e.done, e.total)),
        )
        .await
        .unwrap();
        assert_eq!(events.into_inner().unwrap(), [(0, 2), (1, 2), (2, 2)]);
        let xml = std::fs::read_to_string(&out).unwrap();
        let name = "Drop &lt;&quot;A&quot; &amp; 'B'&gt; ";
        let marks = format!(
            concat!(
                "one.mp3\">\n",
                "      <TEMPO Inizio=\"0.123\" Bpm=\"127.52\" Metro=\"4/4\" Battito=\"1\"/>\n",
                "      <POSITION_MARK Name=\"{0}\" Type=\"0\" Start=\"32.500\" Num=\"1\"/>\n",
                "      <POSITION_MARK Name=\"{0}\" Type=\"0\" Start=\"32.500\" Num=\"-1\"/>\n",
                "      <POSITION_MARK Name=\"Memory\" Type=\"0\" Start=\"64.000\" Num=\"-1\"/>\n",
                "      <POSITION_MARK Name=\"Early\" Type=\"0\" Start=\"0.000\" Num=\"0\"/>\n",
                "      <POSITION_MARK Name=\"Early\" Type=\"0\" Start=\"0.000\" Num=\"-1\"/>\n",
                "    </TRACK>\n",
            ),
            name
        );
        assert!(xml.contains(&marks), "{xml}");
        // The second file does not exist, so its first beat cannot be measured
        assert!(xml.contains("two.mp3\"/>\n"), "{xml}");
        assert_eq!(xml.matches("<TEMPO").count(), 1);
        assert_eq!(xml.matches("<TRACK ").count(), 4);
        assert_eq!(xml.matches("</TRACK>").count(), 1);
    }

    #[tokio::test]
    async fn a_cancelled_export_leaves_the_old_file() {
        let dir = tempfile::tempdir().unwrap();
        let out = dir.path().join("set.xml");
        std::fs::write(&out, "old").unwrap();
        let tracks = vec![track(r"C:\Music\one.mp3", "One"); 9];
        let cancel = AtomicBool::new(true);
        let start = |beatgrid| {
            export(out.to_string_lossy().into(), "rekordbox".into(), tracks.clone(), None, beatgrid, None, None, &cancel, |_| {})
        };
        assert_eq!(start(Some(true)).await.unwrap_err(), "Cancelled");
        assert_eq!(std::fs::read_to_string(&out).unwrap(), "old");
        assert_eq!(start(None).await, Ok(9), "nothing to wait for without grids");
    }

    #[test]
    fn rekordbox_without_extras_has_plain_tracks() {
        let tracks = [track(r"C:\Music\one.mp3", "One")];
        let xml = rekordbox_xml(&tracks, "Set", &RekordboxExtras::default());
        assert!(xml.contains("one.mp3\"/>\n") && !xml.contains("<TEMPO") && !xml.contains("<POSITION_MARK"));
    }

    #[tokio::test]
    async fn exports_keep_the_given_order_and_the_file_name() {
        let dir = tempfile::tempdir().unwrap();
        let tracks = vec![track(r"C:\Music\zulu ż.mp3", "Zulu"), track(r"C:\Music\alpha.mp3", "Alpha\nx")];
        let xml_path = dir.path().join("Friday & Set.xml");
        let plain = |path: &Path, format: &str| {
            export(path.to_string_lossy().into(), format.into(), tracks.clone(), None, None, None, None, &CANCEL, |_| panic!("no grids"))
        };
        let n = plain(&xml_path, "rekordbox").await;
        assert_eq!(n, Ok(2));
        let xml = std::fs::read_to_string(&xml_path).unwrap();
        assert!(xml.contains("<NODE Name=\"Friday &amp; Set\" Type=\"1\""));
        assert!(xml.find("Zulu").unwrap() < xml.find("Alpha").unwrap());
        for part in [
            "Artist=\"A &amp; B\"", "Album=\"LP &quot;1&quot;\"", "Kind=\"MP3 File\"", "TrackNumber=\"4\"", "Year=\"1999\"",
            "AverageBpm=\"127.52\"", "Tonality=\"Am\"", "Location=\"file://localhost/C:/Music/zulu%20%C5%BC.mp3\"", "Name=\"Alpha x\"",
        ] {
            assert!(xml.contains(part), "{part} in {xml}");
        }

        for format in ["m3u8", "serato", "traktor"] {
            let list = dir.path().join(format!("{format}.m3u8"));
            plain(&list, format).await.unwrap();
            let text = std::fs::read_to_string(&list).unwrap();
            assert_eq!(
                text,
                "#EXTM3U\n#EXTINF:61,A & B - Zulu\nC:\\Music\\zulu ż.mp3\n#EXTINF:61,A & B - Alpha x\nC:\\Music\\alpha.mp3\n"
            );
        }
    }
}
