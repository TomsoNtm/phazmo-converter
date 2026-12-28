//! Keeps a playlist folder's `.m3u8` in the order of the source playlist.

use crate::downloader::metadata::read_source_info;
use crate::library_export::playlist_line;
use crate::parallel;
use crate::soundcloud::api::sanitize_filename;
use crate::storage::dedup::{audio_files, file_artist_matches, normalize_key, normalize_text};
use serde::Deserialize;
use std::collections::HashMap;
use std::path::{Path, PathBuf};

/// Marks files written here, so a playlist the user made is never overwritten.
const MARK: &str = "#Phazmo playlist order";

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaylistEntry {
    pub title: String,
    pub artist: String,
    pub permalink_url: String,
    pub file_name: String,
    pub duration_ms: u64,
    /// Where this session saved the track, if it did.
    pub path: Option<String>,
}

/// Write `<title>.m3u8` into the playlist folder. Tracks without a file are left out.
/// Returns how many tracks were listed.
pub fn write(output_dir: &Path, title: &str, entries: &[PlaylistEntry]) -> Result<usize, String> {
    let name = sanitize_filename(title);
    let dir = output_dir.join(&name);
    if name.is_empty() || !dir.is_dir() {
        return Ok(0);
    }

    let mut by_link = HashMap::<String, PathBuf>::new();
    let mut by_key = HashMap::<String, PathBuf>::new();
    let mut by_stem = HashMap::<String, Vec<PathBuf>>::new();
    let files = audio_files(&dir);
    let infos = parallel::map(&files, |path| read_source_info(path));
    for (path, info) in files.into_iter().zip(infos) {
        if let Some(link) = info.link {
            by_link.insert(link, path.clone());
        }
        let key = normalize_key(&info.artist, &info.title);
        if !info.artist.is_empty() && !info.title.is_empty() && !key.is_empty() {
            by_key.insert(key, path.clone());
        }
        add_stem(&mut by_stem, path);
    }
    // Tracks downloaded earlier as singles may sit one folder up
    let mut parent_stems = HashMap::<String, Vec<PathBuf>>::new();
    audio_files(output_dir).into_iter().for_each(|path| add_stem(&mut parent_stems, path));

    let find = |e: &PlaylistEntry| -> Option<PathBuf> {
        if let Some(path) = e.path.as_deref().map(PathBuf::from).filter(|p| p.is_file()) {
            return Some(path);
        }
        if let Some(path) = by_link.get(e.permalink_url.trim()) {
            return Some(path.clone());
        }
        let key = normalize_key(&e.artist, &e.title);
        if let Some(path) = by_key.get(&key).filter(|_| !key.is_empty()) {
            return Some(path.clone());
        }
        let name = normalize_text(&e.file_name);
        [&by_stem, &parent_stems].into_iter().find_map(|stems| {
            stems.get(&key).and_then(|files| files.first()).or_else(|| {
                stems.get(&name)?.iter().find(|p| file_artist_matches(p, &e.artist))
            })
        }).cloned()
    };

    let mut text = format!("#EXTM3U\n{MARK}\n#PLAYLIST:{}\n", one_line(title));
    let mut count = 0;
    for entry in entries {
        let Some(relative) = find(entry).and_then(|p| relative_path(&p, &dir, output_dir)) else {
            continue;
        };
        text.push_str(&format!(
            "#EXTINF:{},{} - {}\n{}\n",
            entry.duration_ms / 1000,
            one_line(&entry.artist),
            one_line(&entry.title),
            playlist_line(&relative)
        ));
        count += 1;
    }
    if count == 0 {
        return Ok(0);
    }

    let mut target = dir.join(format!("{name}.m3u8"));
    if std::fs::read(&target).is_ok_and(|old| !String::from_utf8_lossy(&old).contains(MARK)) {
        target = dir.join(format!("{name} (Phazmo).m3u8"));
    }
    crate::storage::json_file::write_atomic(&target, &text)?;
    Ok(count)
}

fn add_stem(stems: &mut HashMap<String, Vec<PathBuf>>, path: PathBuf) {
    if let Some(stem) = path.file_stem().and_then(|s| s.to_str()).map(normalize_text).filter(|s| !s.is_empty()) {
        stems.entry(stem).or_default().push(path);
    }
}

fn one_line(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn relative_path(path: &Path, dir: &Path, output_dir: &Path) -> Option<String> {
    if let Ok(inside) = path.strip_prefix(dir) {
        return Some(inside.to_string_lossy().replace('\\', "/"));
    }
    let above = path.strip_prefix(output_dir).ok()?;
    Some(format!("../{}", above.to_string_lossy().replace('\\', "/")))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(artist: &str, title: &str, path: Option<&Path>) -> PlaylistEntry {
        PlaylistEntry {
            title: title.into(),
            artist: artist.into(),
            permalink_url: String::new(),
            file_name: title.into(),
            duration_ms: 61_000,
            path: path.map(|p| p.to_string_lossy().into_owned()),
        }
    }

    #[test]
    fn test_playlist_keeps_source_order_and_relative_paths() {
        let out = tempfile::tempdir().unwrap();
        let dir = out.path().join("Mix_ 1");
        std::fs::create_dir(&dir).unwrap();
        for f in ["Alpha.mp3", "Zulu.mp3", "#tag.mp3"] {
            std::fs::write(dir.join(f), b"x").unwrap();
        }
        std::fs::write(out.path().join("Single.mp3"), b"x").unwrap();
        let entries = [
            entry("Z", "Zulu", None),
            entry("M", "Missing", None),
            entry("S", "Single", None),
            entry("T", "#tag", Some(&dir.join("#tag.mp3"))),
            entry("A", "Renamed\nLater", Some(&dir.join("Alpha.mp3"))),
        ];

        assert_eq!(write(out.path(), "Mix: 1", &entries).unwrap(), 4);
        let file = dir.join("Mix_ 1.m3u8");
        let text = std::fs::read_to_string(&file).unwrap();
        let paths: Vec<_> = text.lines().filter(|l| !l.starts_with('#')).collect();
        assert_eq!(paths, ["Zulu.mp3", "../Single.mp3", "./#tag.mp3", "Alpha.mp3"]);
        assert!(text.contains("#EXTINF:61,A - Renamed Later\n"));

        // A playlist somebody else wrote stays as it is
        std::fs::write(&file, "#EXTM3U\nmine.mp3\n").unwrap();
        write(out.path(), "Mix: 1", &entries).unwrap();
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "#EXTM3U\nmine.mp3\n");
        assert!(dir.join("Mix_ 1 (Phazmo).m3u8").is_file());
        assert_eq!(write(out.path(), "No such folder", &entries).unwrap(), 0);
    }
}
