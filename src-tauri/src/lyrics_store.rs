//! Lyrics of the user's songs. They are kept in the app data folder, so the music folder holds only
//! music. Older versions wrote a `.lrc` file next to each song; such a file is still read, and it
//! moves here when its song gets a new name.

use crate::audio_undo::path_key;
use crate::library::{is_library_file, DELETABLE_EXTS};
use crate::soundcloud::api::sanitize_filename;
use crate::storage::config::app_config_dir;
use crate::storage::json_file::{self, Loaded};
use crate::universal::checksum::sha256_hex;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};

const MAX_LYRICS_BYTES: u64 = 1024 * 1024;
/// Letters of the song's file name in the name of its lyrics file.
const MAX_NAME_CHARS: usize = 80;

/// Name of the lyrics file by `path_key` of the song.
type Index = BTreeMap<String, String>;

static LOCK: Mutex<()> = Mutex::new(());

fn lock() -> MutexGuard<'static, ()> {
    LOCK.lock().unwrap_or_else(|e| e.into_inner())
}

pub struct LyricsStore {
    dir: PathBuf,
}

impl LyricsStore {
    pub fn app() -> Self {
        Self::in_data_dir(&app_config_dir())
    }

    pub fn in_data_dir(data_dir: &Path) -> Self {
        Self { dir: data_dir.join("lyrics") }
    }

    fn index_file(&self) -> PathBuf {
        self.dir.join("index.json")
    }

    fn load(&self) -> Result<Index, String> {
        match json_file::load_json(&self.index_file()) {
            Loaded::Value(index) => Ok(index),
            Loaded::Missing | Loaded::Broken(_) => Ok(Index::new()),
            Loaded::Unread => Err("The list of saved lyrics is used by another program. Try again.".into()),
        }
    }

    fn save_index(&self, index: &Index) -> Result<(), String> {
        json_file::save_atomic(&self.index_file(), index, true)
    }

    fn stored_text(&self, index: &Index, song: &Path) -> Option<String> {
        read_text(&self.dir.join(index.get(&path_key(&song.to_string_lossy()))?))
    }

    /// Write lyrics and note them in `index`, which the caller saves.
    fn put(&self, index: &mut Index, song: &Path, text: &str) -> Result<(), String> {
        let key = path_key(&song.to_string_lossy());
        let name = index.get(&key).cloned().unwrap_or_else(|| file_name(index, song, &key));
        json_file::write_atomic(&self.dir.join(&name), text)?;
        index.insert(key, name);
        Ok(())
    }

    /// Lyrics of a song: the ones kept here, or those in an old `.lrc` file next to it.
    pub fn read(&self, song: &Path) -> Option<String> {
        if !is_library_file(song) {
            return None;
        }
        let stored = {
            let _lock = lock();
            self.load().ok().and_then(|index| self.stored_text(&index, song))
        };
        stored.or_else(|| read_text(&sidecar(song)))
    }

    /// For which songs `read` finds lyrics. The index is read only once.
    pub fn which_have(&self, songs: &[&Path]) -> Vec<bool> {
        let index = {
            let _lock = lock();
            self.load().unwrap_or_default()
        };
        crate::parallel::map(songs, |song| {
            is_library_file(song) && self.stored_text(&index, song).or_else(|| read_text(&sidecar(song))).is_some()
        })
    }

    pub fn save(&self, song: &Path, text: &str) -> Result<(), String> {
        let _lock = lock();
        let mut index = self.load()?;
        self.put(&mut index, song, text)?;
        self.save_index(&index)
    }

    /// The song was deleted. Its old `.lrc` file is not touched here.
    pub fn forget(&self, song: &Path) -> Result<(), String> {
        let _lock = lock();
        let mut index = self.load()?;
        if let Some(name) = index.remove(&path_key(&song.to_string_lossy())) {
            self.save_index(&index)?;
            let _ = std::fs::remove_file(self.dir.join(name));
        }
        Ok(())
    }

    /// Songs got new names: old and new path. Old `.lrc` files are taken over; one that cannot be
    /// (or that differs from the lyrics kept here) follows its song instead, so nothing is lost.
    pub fn files_moved(&self, moved: &[(PathBuf, PathBuf)]) {
        if moved.is_empty() {
            return;
        }
        let _lock = lock();
        let index = self.move_entries(moved).unwrap_or_default();
        let new_names: Vec<&Path> = moved.iter().map(|(_, to)| to.as_path()).collect();
        let is_kept = |(from, to): &&(PathBuf, PathBuf)| {
            read_text(&sidecar(from)).is_some_and(|text| self.stored_text(&index, to) == Some(text))
        };
        let (kept, left): (Vec<_>, Vec<_>) = moved.iter().partition(is_kept);
        for (from, _) in kept {
            if !sidecar_shared(from, &new_names) {
                let _ = std::fs::remove_file(sidecar(from));
            }
        }
        move_sidecars(&left, &new_names);
    }

    /// The index after the change, as it is on the disk.
    fn move_entries(&self, moved: &[(PathBuf, PathBuf)]) -> Result<Index, String> {
        let key = |path: &Path| path_key(&path.to_string_lossy());
        let before = self.load()?;
        let mut index = before.clone();
        // All old names go first, because one song may take the name another one has just left
        let names: Vec<_> = moved.iter().map(|(from, _)| index.remove(&key(from))).collect();
        // What is still noted under a new name belonged to a file that is gone
        let stale: Vec<_> = moved.iter().filter_map(|(_, to)| index.remove(&key(to))).collect();
        for ((_, to), name) in moved.iter().zip(&names) {
            if let Some(name) = name {
                index.insert(key(to), name.clone());
            }
        }
        for ((from, to), name) in moved.iter().zip(&names) {
            if let (None, true, Some(text)) = (name, is_library_file(from), read_text(&sidecar(from))) {
                let _ = self.put(&mut index, to, &text); // the old file stays when this fails
            }
        }
        if index != before {
            self.save_index(&index)?;
        }
        for name in stale.iter().filter(|name| !index.values().any(|used| used == *name)) {
            let _ = std::fs::remove_file(self.dir.join(name));
        }
        Ok(index)
    }
}

/// `<song> <part of the hash of its path>.lrc`. After a rename the lyrics keep their file, so the
/// name for the old path may be in use when another song gets that path.
fn file_name(index: &Index, song: &Path, key: &str) -> String {
    let stem: String = song.file_stem().unwrap_or_default().to_string_lossy().chars().take(MAX_NAME_CHARS).collect();
    let base = format!("{} {}", sanitize_filename(&stem), &sha256_hex(key.as_bytes())[..16]);
    (1u32..)
        .map(|n| if n == 1 { format!("{base}.lrc") } else { format!("{base} ({n}).lrc") })
        .find(|name| !index.values().any(|used| used == name))
        .expect("some number is free")
}

fn read_text(file: &Path) -> Option<String> {
    if std::fs::metadata(file).ok()?.len() > MAX_LYRICS_BYTES {
        return None;
    }
    let bytes = std::fs::read(file).ok()?;
    let text = String::from_utf8_lossy(&bytes).trim_start_matches('\u{feff}').trim().to_string();
    (!text.is_empty()).then_some(text)
}

/// Where older versions kept the lyrics of a song.
pub(crate) fn sidecar(song: &Path) -> PathBuf {
    song.with_extension("lrc")
}

/// Another file of the same song (`song.flac` next to `song.mp3`) uses the same old lyrics file.
pub(crate) fn sidecar_shared(song: &Path, except: &[&Path]) -> bool {
    DELETABLE_EXTS.iter().map(|ext| song.with_extension(ext)).any(|p| p != song && !except.contains(&p.as_path()) && p.is_file())
}

/// Give old lyrics files the new names of their songs. Never replaces other lyrics.
fn move_sidecars(moved: &[&(PathBuf, PathBuf)], new_names: &[&Path]) {
    let mut left: Vec<_> = moved.iter().map(|(from, to)| (from, sidecar(from), sidecar(to))).collect();
    left.retain(|(_, from, to)| from != to && from.is_file());
    // One song may take the old name of another, whose lyrics have to go first
    loop {
        let before = left.len();
        left.retain(|(song, from, to)| {
            let same_file = from.to_string_lossy().to_lowercase() == to.to_string_lossy().to_lowercase();
            if to.exists() && !same_file {
                return true;
            }
            let _ = if sidecar_shared(song, new_names) { std::fs::copy(from, to).map(|_| ()) } else { std::fs::rename(from, to) };
            false
        });
        if left.is_empty() || left.len() == before {
            return;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Setup {
        music: tempfile::TempDir,
        data: tempfile::TempDir,
        store: LyricsStore,
    }

    impl Setup {
        fn new(files: &[&str]) -> Self {
            let (music, data) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
            for name in files {
                std::fs::write(music.path().join(name), name).unwrap();
            }
            let store = LyricsStore::in_data_dir(data.path());
            Self { music, data, store }
        }

        fn file(&self, name: &str) -> PathBuf {
            self.music.path().join(name)
        }

        fn read(&self, name: &str) -> Option<String> {
            self.store.read(&self.file(name))
        }

        fn save(&self, name: &str, text: &str) {
            self.store.save(&self.file(name), text).unwrap();
        }

        /// Rename the songs in this order, then tell the store about all of them.
        fn rename(&self, moved: &[(&str, &str)]) {
            let moved: Vec<_> = moved.iter().map(|(from, to)| (self.file(from), self.file(to))).collect();
            for (from, to) in &moved {
                std::fs::rename(from, to).unwrap();
            }
            self.store.files_moved(&moved);
        }

        fn sidecars(&self) -> Vec<String> {
            lrc_files(self.music.path())
        }

        fn stored(&self) -> usize {
            lrc_files(&self.data.path().join("lyrics")).len()
        }
    }

    fn lrc_files(dir: &Path) -> Vec<String> {
        let names = std::fs::read_dir(dir).into_iter().flatten().flatten().map(|e| e.file_name().into_string().unwrap());
        let mut names: Vec<_> = names.filter(|n| n.ends_with(".lrc")).collect();
        names.sort();
        names
    }

    #[test]
    fn lyrics_are_kept_outside_the_music_folder() {
        let s = Setup::new(&["Żółw - Song.mp3"]);
        assert_eq!(s.read("Żółw - Song.mp3"), None);
        s.save("Żółw - Song.mp3", "[00:01.00]one");
        s.save("Żółw - Song.mp3", "[00:01.00]two");
        assert_eq!(s.read("Żółw - Song.mp3").as_deref(), Some("[00:01.00]two"));
        assert_eq!((s.sidecars().len(), s.stored()), (0, 1));
        // Other ways to write the same path
        let path = s.file("Żółw - Song.mp3").to_string_lossy().into_owned();
        #[cfg(windows)]
        for same in [path.replace('\\', "/"), path.to_uppercase(), format!(r"\\?\{path}")] {
            assert_eq!(s.store.read(Path::new(&same)).as_deref(), Some("[00:01.00]two"), "{same}");
        }
        // Long names still fit into the limit of the file system
        let long = format!("{}.mp3", "ż".repeat(200));
        s.save(&long, "long");
        assert_eq!(s.read(&long).as_deref(), Some("long"));
        assert_eq!(s.store.read(&PathBuf::from(path).with_extension("txt")), None);
    }

    #[test]
    fn an_old_file_next_to_the_song_is_still_read() {
        let s = Setup::new(&["a.mp3"]);
        std::fs::write(s.file("a.lrc"), "\u{feff}[00:01.00]Hej\r\n").unwrap();
        assert_eq!(s.read("a.mp3").as_deref(), Some("[00:01.00]Hej"));
        assert_eq!(s.read("a.txt"), None);
        s.save("b.mp3", "B");
        let songs = ["a.mp3", "a.txt", "b.mp3", "c.mp3"].map(|name| s.file(name));
        assert_eq!(s.store.which_have(&songs.each_ref().map(|p| p.as_path())), [true, false, true, false]);
        s.store.forget(&songs[2]).unwrap();
        s.save("a.mp3", "new");
        assert_eq!(s.read("a.mp3").as_deref(), Some("new"), "the store comes first");
        // Its file is gone, but not the old one
        s.store.forget(&s.file("a.mp3")).unwrap();
        assert_eq!((s.read("a.mp3").as_deref(), s.stored()), (Some("[00:01.00]Hej"), 0));
    }

    #[test]
    fn lyrics_follow_renamed_songs() {
        let s = Setup::new(&["a.mp3", "c.mp3", "d.mp3"]);
        s.save("a.mp3", "A");
        s.rename(&[("a.mp3", "A.mp3")]);
        s.rename(&[("A.mp3", "b.mp3")]);
        assert_eq!((s.read("a.mp3"), s.read("b.mp3").as_deref()), (None, Some("A")));
        // Another song at the old path does not write into the lyrics of the first one
        s.save("a.mp3", "other");
        assert_eq!((s.read("a.mp3").as_deref(), s.read("b.mp3").as_deref()), (Some("other"), Some("A")));

        // A batch where one song takes the old name of another
        s.save("c.mp3", "C");
        s.save("e.mp3", "of a file that is gone");
        s.rename(&[("d.mp3", "e.mp3"), ("c.mp3", "d.mp3")]);
        assert_eq!((s.read("c.mp3"), s.read("d.mp3").as_deref(), s.read("e.mp3")), (None, Some("C"), None));
        assert_eq!(s.stored(), 3);
        // And back, in the order Undo reports it
        s.rename(&[("d.mp3", "c.mp3"), ("e.mp3", "d.mp3")]);
        assert_eq!((s.read("c.mp3").as_deref(), s.read("d.mp3")), (Some("C"), None));
    }

    #[test]
    fn old_files_move_into_the_store_with_a_rename() {
        let s = Setup::new(&["c.mp3", "c.lrc", "d.mp3", "d.lrc", "two.mp3", "two.flac", "two.lrc"]);
        s.rename(&[("d.mp3", "e.mp3"), ("c.mp3", "d.mp3")]);
        assert_eq!((s.read("d.mp3").as_deref(), s.read("e.mp3").as_deref()), (Some("c.lrc"), Some("d.lrc")));
        assert_eq!(s.sidecars(), ["two.lrc"]);
        // Another format of the same song still needs its lyrics
        s.rename(&[("two.mp3", "three.mp3")]);
        assert_eq!((s.read("three.mp3").as_deref(), s.read("two.flac").as_deref()), (Some("two.lrc"), Some("two.lrc")));
        s.rename(&[("two.flac", "three.flac")]);
        assert_eq!((s.read("three.flac").as_deref(), s.sidecars().len()), (Some("two.lrc"), 0));
    }

    #[test]
    fn old_files_that_are_not_in_the_store_are_never_deleted() {
        let s = Setup::new(&["a.mp3", "a.lrc", "b.lrc", "x.mp3"]);
        s.save("a.mp3", "different");
        s.rename(&[("a.mp3", "n.mp3")]);
        assert_eq!(s.read("n.mp3").as_deref(), Some("different"));
        assert_eq!(s.sidecars(), ["b.lrc", "n.lrc"]);
        // Lyrics of another song are not replaced either
        s.rename(&[("n.mp3", "b.mp3")]);
        assert_eq!(std::fs::read_to_string(s.file("b.lrc")).unwrap(), "b.lrc");
        assert_eq!(s.sidecars(), ["b.lrc", "n.lrc"]);

        // Nothing can be written to the store
        std::fs::write(s.file("x.lrc"), "X").unwrap();
        std::fs::write(s.data.path().join("file"), "").unwrap();
        let broken = LyricsStore { dir: s.data.path().join("file") };
        std::fs::rename(s.file("x.mp3"), s.file("y.mp3")).unwrap();
        broken.files_moved(&[(s.file("x.mp3"), s.file("y.mp3"))]);
        assert_eq!(broken.read(&s.file("y.mp3")).as_deref(), Some("X"));
    }
}
