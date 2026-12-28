//! Playlist files for other programs. Tracks keep the order given by the caller.

use crate::downloader::musical_key::MusicalKey;
use crate::models::LibraryTrack;
use std::path::{Path, PathBuf};

/// Write a playlist. `format`: `rekordbox` (XML), or `m3u8`, `serato` and `traktor` (all .m3u8).
/// The playlist is called like the file unless `playlist_name` says otherwise.
#[tauri::command]
pub async fn export_library_playlist(
    dest_path: String,
    format: String,
    tracks: Vec<LibraryTrack>,
    playlist_name: Option<String>,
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
        rekordbox_xml(&tracks, name.trim())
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

fn rekordbox_xml(tracks: &[LibraryTrack], name: &str) -> String {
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
        xml.push_str("/>\n");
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
    async fn exports_keep_the_given_order_and_the_file_name() {
        let dir = tempfile::tempdir().unwrap();
        let tracks = vec![track(r"C:\Music\zulu ż.mp3", "Zulu"), track(r"C:\Music\alpha.mp3", "Alpha\nx")];
        let xml_path = dir.path().join("Friday & Set.xml");
        let n = export_library_playlist(xml_path.to_string_lossy().into(), "rekordbox".into(), tracks.clone(), None).await;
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
            export_library_playlist(list.to_string_lossy().into(), format.into(), tracks.clone(), None).await.unwrap();
            let text = std::fs::read_to_string(&list).unwrap();
            assert_eq!(
                text,
                "#EXTM3U\n#EXTINF:61,A & B - Zulu\nC:\\Music\\zulu ż.mp3\n#EXTINF:61,A & B - Alpha x\nC:\\Music\\alpha.mp3\n"
            );
        }
    }
}
