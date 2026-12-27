use crate::models::{DuplicateStatus, TrackInfo};
use crate::soundcloud::api::sanitize_filename;
use crate::storage::config::app_config_dir;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use unicode_normalization::UnicodeNormalization;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct DuplicateArchive {
    pub track_ids: HashSet<u64>,
    pub normalized_keys: HashSet<String>,
}

impl DuplicateArchive {
    pub fn archive_path() -> PathBuf {
        app_config_dir().join("archive.json")
    }

    pub fn load() -> Self {
        let path = Self::archive_path();
        if let Ok(content) = std::fs::read_to_string(&path) {
            if let Ok(archive) = serde_json::from_str::<Self>(&content) {
                return archive;
            }
        }
        Self::default()
    }

    pub fn save(&self) -> Result<(), String> {
        let dir = app_config_dir();
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let json = serde_json::to_string(self).map_err(|e| e.to_string())?;
        let target = Self::archive_path();
        let tmp = dir.join(format!("archive.{}.tmp", uuid::Uuid::new_v4()));
        if let Err(e) = std::fs::write(&tmp, json) {
            let _ = std::fs::remove_file(&tmp);
            return Err(e.to_string());
        }
        if let Err(e) = std::fs::rename(&tmp, &target) {
            let _ = std::fs::remove_file(&tmp);
            return Err(e.to_string());
        }
        Ok(())
    }

    pub fn clear(&mut self) -> Result<(), String> {
        self.track_ids.clear();
        self.normalized_keys.clear();
        self.save()
    }

    pub fn record_download(&mut self, id: u64, artist: &str, title: &str) {
        if id > 0 {
            self.track_ids.insert(id);
        }
        let key = normalize_key(artist, title);
        if !key.is_empty() {
            self.normalized_keys.insert(key);
        }
    }

    /// Annotate every track in a resolved list with its DuplicateStatus
    /// (checking within-playlist duplicates, output folder files, and archive history).
    pub fn annotate_tracks(
        &self,
        tracks: &mut [TrackInfo],
        output_dir: &Path,
        playlist_subfolder: Option<&str>,
    ) -> usize {
        let mut seen_ids = HashSet::<u64>::new();
        let mut seen_keys = HashSet::<String>::new();

        // Collect normalized stems of existing audio files in target folder(s)
        let mut folder_stems = scan_folder_stems(output_dir);
        if let Some(sub) = playlist_subfolder {
            let sub_path = output_dir.join(sanitize_filename(sub));
            folder_stems.extend(scan_folder_stems(&sub_path));
        }

        let mut dup_count = 0usize;

        for track in tracks.iter_mut() {
            let key = normalize_key(&track.artist, &track.title);
            let stem_key = normalize_text(&track.suggested_filename);

            if (track.id > 0 && seen_ids.contains(&track.id))
                || (!key.is_empty() && seen_keys.contains(&key))
            {
                track.duplicate_status = DuplicateStatus::InPlaylist;
                dup_count += 1;
            } else if (!stem_key.is_empty() && folder_stems.contains(&stem_key))
                || (!key.is_empty() && folder_stems.contains(&key))
            {
                track.duplicate_status = DuplicateStatus::InFolder;
                dup_count += 1;
            } else if (track.id > 0 && self.track_ids.contains(&track.id))
                || (!key.is_empty() && self.normalized_keys.contains(&key))
            {
                track.duplicate_status = DuplicateStatus::InArchive;
                dup_count += 1;
            } else {
                track.duplicate_status = DuplicateStatus::None;
            }

            if track.id > 0 {
                seen_ids.insert(track.id);
            }
            if !key.is_empty() {
                seen_keys.insert(key);
            }
        }

        dup_count
    }
}

fn scan_folder_stems(dir: &Path) -> HashSet<String> {
    let mut stems = HashSet::new();
    let audio_exts = ["m4a", "mp3", "flac", "opus", "ogg", "wav", "aac"];
    let Ok(entries) = std::fs::read_dir(dir) else {
        return stems;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let ext = path
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| e.to_lowercase())
            .unwrap_or_default();
        if !audio_exts.contains(&ext.as_str()) {
            continue;
        }
        if let Some(stem) = path.file_stem().and_then(|s| s.to_str()) {
            let norm = normalize_text(stem);
            if !norm.is_empty() {
                stems.insert(norm);
            }
        }
    }
    stems
}

pub fn normalize_key(artist: &str, title: &str) -> String {
    normalize_text(&format!("{} {}", artist, title))
}

pub fn normalize_text(input: &str) -> String {
    // Strip combining marks (so Polish/accented letters like ó, ą, ę fold cleanly to o, a, e
    // instead of turning into spaces!) and fold Polish ł/Ł -> l.
    let folded: String = input
        .nfkd()
        .filter(|c| !unicode_normalization::char::is_combining_mark(*c))
        .map(|c| match c {
            'ł' | 'Ł' => 'l',
            _ => c,
        })
        .collect::<String>()
        .to_lowercase();
    // Strip common SoundCloud noise tags
    let stripped = folded
        .replace("(free dl)", "")
        .replace("[free dl]", "")
        .replace("(free download)", "")
        .replace("[free download]", "")
        .replace("(official audio)", "")
        .replace("(official video)", "");

    let mut out = String::with_capacity(stripped.len());
    let mut prev_space = true;
    for ch in stripped.chars() {
        if ch.is_alphanumeric() {
            out.push(ch);
            prev_space = false;
        } else if !prev_space {
            out.push(' ');
            prev_space = true;
        }
    }
    out.trim().to_string()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::TrackInfo;

    fn dummy_track(id: u64, artist: &str, title: &str) -> TrackInfo {
        TrackInfo {
            id,
            title: title.into(),
            raw_title: format!("{} - {}", artist, title),
            artist: artist.into(),
            uploader: artist.into(),
            album: None,
            genre: None,
            year: None,
            duration_ms: 180_000,
            playback_count: None,
            permalink_url: String::new(),
            artwork_url: None,
            artwork_url_hi_res: None,
            waveform_url: None,
            track_number: None,
            track_total: None,
            best_stream: None,
            streams: vec![],
            duplicate_status: DuplicateStatus::None,
            suggested_filename: format!("{} - {}", artist, title),
            bpm: None,
            initial_key: None,
        }
    }

    #[test]
    fn test_duplicate_detection_across_all_layers() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("Artist B - Song Two.m4a"), b"fake").unwrap();

        let mut archive = DuplicateArchive::default();
        archive.record_download(100, "Artist C", "Song Three");

        let mut tracks = vec![
            dummy_track(1, "Artist A", "Song One"),
            dummy_track(2, "Artist A", "Song One (Free DL)"), // InPlaylist dup!
            dummy_track(3, "Artist B", "Song Two"),           // InFolder dup!
            dummy_track(100, "Artist C", "Song Three"),       // InArchive dup!
        ];

        let dups = archive.annotate_tracks(&mut tracks, dir.path(), None);
        assert_eq!(dups, 3);
        assert_eq!(tracks[0].duplicate_status, DuplicateStatus::None);
        assert_eq!(tracks[1].duplicate_status, DuplicateStatus::InPlaylist);
        assert_eq!(tracks[2].duplicate_status, DuplicateStatus::InFolder);
        assert_eq!(tracks[3].duplicate_status, DuplicateStatus::InArchive);
    }

    #[test]
    fn test_normalize_text_polish_diacritics() {
        assert_eq!(
            normalize_text("Żółć Gęślą Jaźń ąęćłńóśźż ŁÓDŹ"),
            "zolc gesla jazn aeclnoszz lodz"
        );
        assert_eq!(
            normalize_key("WŁODAR", "Księżyc (Free DL)"),
            normalize_key("Wlodar", "Ksiezyc")
        );
    }
}
