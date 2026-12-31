use crate::library::entry_file_meta;
use crate::models::{DuplicateStatus, TrackInfo};
use crate::parallel;
use crate::soundcloud::api::sanitize_filename;
use crate::storage::config::app_config_dir;
use crate::storage::json_file::{self, Loaded};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::{HashMap, HashSet};
use std::fs::{DirEntry, Metadata};
use std::path::{Path, PathBuf};
use unicode_normalization::UnicodeNormalization;

/// What `archive.json` is without a version: every file written before 0.8.0.
fn default_v1() -> u32 {
    1
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DuplicateArchive {
    /// Tells a later version how `normalized_keys` were made.
    #[serde(default = "default_v1")]
    pub version: u32,
    pub track_ids: HashSet<u64>,
    pub normalized_keys: HashSet<String>,
}

impl Default for DuplicateArchive {
    fn default() -> Self {
        Self { version: default_v1(), track_ids: HashSet::new(), normalized_keys: HashSet::new() }
    }
}

impl DuplicateArchive {
    pub fn archive_path() -> PathBuf {
        app_config_dir().join("archive.json")
    }

    pub fn load() -> Self {
        Self::load_from(&Self::archive_path())
    }

    fn load_from(path: &Path) -> Self {
        match json_file::load_json::<Map<String, Value>>(path) {
            Loaded::Value(saved) => Self::from_saved(path, &saved),
            Loaded::Missing => Self::default(),
            Loaded::Broken(copy) => {
                json_file::add_notice(format!("The download history was damaged, so a new one was started. The old file is kept as {copy}."));
                Self::default()
            }
            Loaded::Unread => {
                json_file::add_notice(
                    "The download history could not be read, probably because another program is using the file. Nothing was overwritten. Phazmo will try again before the next download check.".into(),
                );
                Self::default()
            }
        }
    }

    /// One damaged entry must not cost the user the whole history.
    fn from_saved(path: &Path, saved: &Map<String, Value>) -> Self {
        let list = |name: &str| match saved.get(name) {
            Some(Value::Array(items)) => (items.as_slice(), false),
            other => (&[][..], other.is_some()),
        };
        let ((ids, bad_ids), (keys, bad_keys)) = (list("track_ids"), list("normalized_keys"));
        let archive = Self {
            version: saved.get("version").and_then(Value::as_u64).and_then(|v| v.try_into().ok()).unwrap_or_else(default_v1),
            track_ids: ids.iter().filter_map(Value::as_u64).collect(),
            normalized_keys: keys.iter().filter_map(|v| v.as_str().map(str::to_string)).collect(),
        };
        let all_read = ids.iter().all(Value::is_u64) && keys.iter().all(Value::is_string);
        if bad_ids || bad_keys || !all_read {
            json_file::back_up(path);
        }
        archive
    }

    /// If the history was locked at start, add what is on disk to what this session knows.
    pub fn reload_if_unread(&mut self) {
        self.reload_from(&Self::archive_path());
    }

    fn reload_from(&mut self, path: &Path) {
        if !json_file::is_unread(path) {
            return;
        }
        if let Some(saved) = json_file::load_json::<Map<String, Value>>(path).value() {
            let saved = Self::from_saved(path, &saved);
            self.track_ids.extend(saved.track_ids);
            self.normalized_keys.extend(saved.normalized_keys);
        }
    }

    pub fn save(&self) -> Result<(), String> {
        json_file::save_atomic(&Self::archive_path(), self, false)
    }

    pub fn clear(&mut self) -> Result<(), String> {
        self.track_ids.clear();
        self.normalized_keys.clear();
        // The user asked for an empty history, so an unread file may go too
        let path = Self::archive_path();
        let unread = json_file::is_unread(&path);
        json_file::set_unread(&path, false);
        let res = self.save();
        json_file::set_unread(&path, unread && res.is_err());
        res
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
    /// `known_artist` tells the artist tag of a file without opening it, if it can. Blocking.
    pub fn annotate_tracks(
        &self,
        tracks: &mut [TrackInfo],
        output_dir: &Path,
        playlist_subfolder: Option<&str>,
        known_artist: impl Fn(&Path, &Metadata) -> Option<String> + Sync,
    ) -> usize {
        let mut seen_ids = HashSet::<u64>::new();
        let mut seen_keys = HashSet::<String>::new();

        // Collect normalized stems of existing audio files in target folder(s)
        let mut folder_stems = HashMap::new();
        scan_folder_stems(output_dir, &mut folder_stems);
        if let Some(sub) = playlist_subfolder {
            let sub_path = output_dir.join(sanitize_filename(sub));
            scan_folder_stems(&sub_path, &mut folder_stems);
        }

        // Files have to be opened when only the title is in their name, so this is done for many at once
        let checked = parallel::map(tracks, |track| {
            let key = normalize_key(&track.artist, &track.title);
            let in_folder = (!key.is_empty() && folder_stems.contains_key(&key))
                || folder_stems
                    .get(&normalize_text(&track.suggested_filename))
                    .is_some_and(|files| files.iter().any(|(path, meta)| {
                        match meta.as_ref().and_then(|meta| known_artist(path, meta)) {
                            Some(tagged) => is_same_artist(&tagged, &track.artist),
                            None => file_artist_matches(path, &track.artist),
                        }
                    }));
            (key, in_folder)
        });
        let mut dup_count = 0usize;

        for (track, (key, in_folder)) in tracks.iter_mut().zip(checked) {
            if (track.id > 0 && seen_ids.contains(&track.id))
                || (!key.is_empty() && seen_keys.contains(&key))
            {
                track.duplicate_status = DuplicateStatus::InPlaylist;
                dup_count += 1;
            } else if in_folder {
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

/// The default filename is only the title, so a different artist's song with the same title must
/// not count as already downloaded. Files without an artist tag still match by name.
pub(crate) fn file_artist_matches(path: &Path, artist: &str) -> bool {
    use lofty::prelude::*;
    is_same_artist(
        lofty::probe::Probe::open(path)
            .map(|p| p.options(lofty::config::ParseOptions::new().read_properties(false).read_cover_art(false)))
            .and_then(|p| p.read())
            .ok()
            .as_ref()
            .and_then(|t| t.primary_tag().or_else(|| t.first_tag()))
            .and_then(|t| t.artist())
            .as_deref()
            .unwrap_or(""),
        artist,
    )
}

fn is_same_artist(tagged: &str, wanted: &str) -> bool {
    let (tagged, wanted) = (normalize_text(tagged), normalize_text(wanted));
    wanted.is_empty() || tagged.is_empty() || tagged.contains(&wanted) || wanted.contains(&tagged)
}

/// Audio files directly in `dir`, without the unfinished ones Phazmo is still working on.
pub(crate) fn audio_files(dir: &Path) -> Vec<PathBuf> {
    audio_entries(dir).iter().map(DirEntry::path).collect()
}

fn audio_entries(dir: &Path) -> Vec<DirEntry> {
    let audio_exts = ["m4a", "mp3", "flac", "opus", "ogg", "wav", "aac"];
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    entries
        .flatten()
        .filter(|entry| {
            let name = entry.file_name().to_string_lossy().to_lowercase();
            let ext = name.rsplit_once('.').map(|(_, ext)| ext).unwrap_or_default();
            audio_exts.contains(&ext)
                && !name.starts_with(crate::downloader::workfiles::WORK_PREFIX)
                && entry.file_type().is_ok_and(|t| !t.is_dir())
        })
        .collect()
}

/// With size and time from the directory listing, so no file is opened.
fn scan_folder_stems(dir: &Path, stems: &mut HashMap<String, Vec<(PathBuf, Option<Metadata>)>>) {
    for entry in audio_entries(dir) {
        let path = entry.path();
        if let Some(stem) = path.file_stem().and_then(|s| s.to_str()) {
            let norm = normalize_text(stem);
            if !norm.is_empty() {
                stems.entry(norm).or_default().push((path, entry_file_meta(&entry)));
            }
        }
    }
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

    #[test]
    fn a_history_without_a_version_is_version_1() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("archive.json");
        let load = |text: &str| {
            std::fs::write(&path, text).unwrap();
            DuplicateArchive::load_from(&path)
        };
        let old = load(r#"{"track_ids":[7],"normalized_keys":["a|b"]}"#);
        assert_eq!((old.version, old.track_ids.len(), old.normalized_keys.len()), (1, 1, 1));
        assert_eq!(serde_json::to_value(&old).unwrap()["version"], 1);
        assert_eq!(load(r#"{"version":2,"track_ids":[],"normalized_keys":[]}"#).version, 2);
        let plain: DuplicateArchive = serde_json::from_str(r#"{"track_ids":[],"normalized_keys":[]}"#).unwrap();
        assert_eq!((plain.version, DuplicateArchive::default().version), (1, 1));
    }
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
            source_url: None,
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

        let dups = archive.annotate_tracks(&mut tracks, dir.path(), None, |_, _| None);
        assert_eq!(dups, 3);
        assert_eq!(tracks[0].duplicate_status, DuplicateStatus::None);
        assert_eq!(tracks[1].duplicate_status, DuplicateStatus::InPlaylist);
        assert_eq!(tracks[2].duplicate_status, DuplicateStatus::InFolder);
        assert_eq!(tracks[3].duplicate_status, DuplicateStatus::InArchive);
    }

    #[test]
    fn test_damaged_history_entries_do_not_drop_the_rest() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("archive.json");
        std::fs::write(&path, r#"{"track_ids":[1,2]}"#).unwrap();
        assert_eq!(DuplicateArchive::load_from(&path).track_ids.len(), 2);
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1);

        std::fs::write(&path, r#"{"track_ids":[1,null,3],"normalized_keys":["a b",4]}"#).unwrap();
        let archive = DuplicateArchive::load_from(&path);
        assert_eq!((archive.track_ids.len(), archive.normalized_keys.len()), (2, 1));
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 2, "the damaged file is copied first");
    }

    #[cfg(windows)]
    #[test]
    fn test_history_locked_at_start_is_merged_later() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("archive.json");
        std::fs::write(&path, r#"{"track_ids":[1,2],"normalized_keys":["artist song"]}"#).unwrap();

        let lock = json_file::lock_for_test(&path);
        let mut archive = DuplicateArchive::load_from(&path);
        archive.record_download(3, "New", "Track");
        archive.reload_from(&path);
        assert!(json_file::save_atomic(&path, &archive, false).is_err());
        drop(lock);

        archive.reload_from(&path);
        json_file::save_atomic(&path, &archive, false).unwrap();
        let after = DuplicateArchive::load_from(&path);
        assert_eq!(after.track_ids, HashSet::from([1, 2, 3]));
        assert_eq!(after.normalized_keys.len(), 2);
    }

    #[test]
    fn test_title_only_filename_needs_matching_artist_tag() {
        use lofty::prelude::*;
        let dir = tempfile::tempdir().unwrap();
        let flac = dir.path().join("Intro.flac");
        // Minimal FLAC: marker + STREAMINFO + empty PADDING
        let mut raw = b"fLaC\x00\x00\x00\x22".to_vec();
        raw.extend_from_slice(&[0x10, 0, 0x10, 0, 0, 0, 0, 0, 0, 0, 0x0A, 0xC4, 0x42, 0xF0]);
        raw.extend_from_slice(&[0u8; 20]);
        raw.extend_from_slice(&[0x81, 0, 0, 0]);
        std::fs::write(&flac, raw).unwrap();
        let mut tag = lofty::tag::Tag::new(lofty::tag::TagType::VorbisComments);
        tag.set_artist("The xx".into());
        tag.save_to_path(&flac, lofty::config::WriteOptions::default()).unwrap();

        let by_title = |id, artist: &str| TrackInfo {
            suggested_filename: "Intro".into(),
            ..dummy_track(id, artist, "Intro")
        };
        let mut tracks = vec![by_title(1, "Alt-J"), by_title(2, "The xx")];
        let archive = DuplicateArchive::default();
        archive.annotate_tracks(&mut tracks, dir.path(), None, |_, _| None);
        assert_eq!(tracks[0].duplicate_status, DuplicateStatus::None);
        assert_eq!(tracks[1].duplicate_status, DuplicateStatus::InFolder);

        // A known artist is used without opening the file
        archive.annotate_tracks(&mut tracks, dir.path(), None, |path, meta| {
            assert!(path == flac && meta.len() == std::fs::metadata(&flac).unwrap().len());
            Some("Alt-J".into())
        });
        assert_eq!(tracks[0].duplicate_status, DuplicateStatus::InFolder);
        assert_eq!(tracks[1].duplicate_status, DuplicateStatus::None);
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
