//! Replacing the audio of a user's file, with a way back.
//!
//! The original goes to the Recycle Bin. Windows tells where it put the file, so Undo can move it
//! back, also after a restart. Drives without a bin (network, some USB sticks) get a copy in the app
//! data folder instead, kept for a week.

use crate::batch_tags::{BatchReport, FileResult};
use crate::recycle::{self, NO_RECYCLE_BIN};
use crate::storage::config::app_config_dir;
use crate::storage::json_file::{self, Loaded};
use crate::AppState;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;
use tauri::State;

const MAX_ENTRIES: usize = 2000;
const BACKUP_DAYS: u64 = 7;
/// Never fill the system drive with copies.
const FREE_MARGIN: u64 = 1 << 30;

static LOCK: Mutex<()> = Mutex::new(());

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Entry {
    path: String,
    /// "trim" | "normalize" | "replace"
    action: String,
    time_ms: u64,
    /// The original: a file inside the Recycle Bin or a copy in the app data folder.
    kept: PathBuf,
    in_bin: bool,
    size: u64,
}

impl Entry {
    fn available(&self) -> bool {
        std::fs::metadata(&self.kept).is_ok_and(|m| m.len() == self.size)
    }
}

pub fn now_ms() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

/// The same for every way to write one path, also with the prefix that `canonicalize` adds.
/// Works for files that no longer exist.
pub(crate) fn path_key(path: &str) -> String {
    recycle::plain_path(&path.replace('/', "\\").to_lowercase())
}

type Recycler = fn(&Path) -> Result<Option<PathBuf>, String>;

/// Where the journal and the copies are, and how files get to the bin (replaced in tests).
struct Store {
    dir: PathBuf,
    recycle: Recycler,
}

impl Store {
    fn app() -> Self {
        Self { dir: app_config_dir(), recycle: recycle::recycle }
    }

    fn file(&self) -> PathBuf {
        self.dir.join("audio_undo.json")
    }

    fn load(&self) -> Result<Vec<Entry>, String> {
        match json_file::load_json(&self.file()) {
            Loaded::Value(entries) => Ok(entries),
            Loaded::Missing | Loaded::Broken(_) => Ok(Vec::new()),
            Loaded::Unread => Err("The undo list is used by another program. Nothing was changed, try again.".into()),
        }
    }

    fn save(&self, entries: &mut Vec<Entry>) -> Result<(), String> {
        let week_ago = now_ms().saturating_sub(BACKUP_DAYS * 24 * 3600 * 1000);
        entries.retain(|e| {
            let old = !e.in_bin && e.time_ms < week_ago;
            if old {
                let _ = std::fs::remove_file(&e.kept);
            }
            !old
        });
        while entries.len() > MAX_ENTRIES {
            // Files in the bin stay there; only copies made here are never dropped early
            let Some(oldest) = entries.iter().position(|e| e.in_bin) else { break };
            entries.remove(oldest);
        }
        json_file::save_atomic(&self.file(), entries, false)
    }

    fn keep_copy(&self, path: &Path) -> Result<PathBuf, String> {
        let dir = self.dir.join("undo_audio");
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let size = std::fs::metadata(path).map_err(|e| e.to_string())?.len();
        if crate::downloader::sizes::free_space(&dir).is_some_and(|free| free < size + FREE_MARGIN) {
            return Err("This drive has no Recycle Bin and there is no space to keep the original. Save a copy instead.".into());
        }
        let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("bak");
        let copy = dir.join(format!("{}.{}", uuid::Uuid::new_v4(), ext));
        match std::fs::copy(path, &copy) {
            Ok(n) if n == size => Ok(copy),
            res => {
                let _ = std::fs::remove_file(&copy);
                Err(format!("Could not keep a copy of the original: {}", res.err().map_or("incomplete copy".into(), |e| e.to_string())))
            }
        }
    }

    /// Put the finished file `new` in the place of `old`. On any error `old` is still there.
    fn replace(&self, new: &Path, old: &Path, action: &str) -> Result<(), String> {
        let _lock = LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let mut entries = self.load()?;
        let size = std::fs::metadata(old).map_err(|e| e.to_string())?.len();
        let (kept, in_bin) = match (self.recycle)(old) {
            Ok(place) => (place, true),
            Err(e) if e == NO_RECYCLE_BIN => (Some(self.keep_copy(old)?), false),
            Err(e) => return Err(format!("{e} Stop playback first.")),
        };
        if let Err(e) = rename_patiently(new, old) {
            return Err(match kept {
                Some(kept) if in_bin => match recycle::restore(&kept, old) {
                    Ok(()) => format!("Could not save the finished file: {e}"),
                    Err(_) => format!("Could not save the finished file: {e}. The original is in the Recycle Bin."),
                },
                Some(copy) => {
                    let _ = std::fs::remove_file(copy);
                    format!("Could not save the finished file: {e}")
                }
                None => format!("Could not save the finished file: {e}. The original is in the Recycle Bin."),
            });
        }
        // Windows did not name the place: the file is in the bin, but only the user can take it back
        if let Some(kept) = kept {
            let path = old.to_string_lossy().into_owned();
            entries.push(Entry { path, action: action.into(), time_ms: now_ms(), kept, in_bin, size });
            // The new file is in place and the original is safe, so a failed note is not an error
            let _ = self.save(&mut entries);
        }
        Ok(())
    }

    /// Files got new names: their originals have to be found under those.
    fn files_moved(&self, moved: &[(PathBuf, PathBuf)]) -> Result<(), String> {
        let new_places: HashMap<String, &PathBuf> = moved.iter().map(|(from, to)| (path_key(&from.to_string_lossy()), to)).collect();
        let _lock = LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let mut entries = self.load()?;
        let mut changed = false;
        for entry in &mut entries {
            if let Some(to) = new_places.get(&path_key(&entry.path)) {
                entry.path = to.to_string_lossy().into_owned();
                changed = true;
            }
        }
        if changed { self.save(&mut entries) } else { Ok(()) }
    }

    /// Bring back what was in `path` before its last change.
    fn undo(&self, path: &str) -> Result<(), String> {
        let _lock = LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let mut entries = self.load()?;
        let key = path_key(path);
        let Some(index) = entries.iter().rposition(|e| path_key(&e.path) == key) else {
            return Err("There is nothing to undo for this file.".into());
        };
        let entry = entries[index].clone();
        if !entry.available() {
            let place = if entry.in_bin { "in the Recycle Bin" } else { "in the app data folder" };
            return Err(format!("The original is no longer {place}."));
        }
        let target = PathBuf::from(&entry.path);
        let mut edited = None;
        if target.exists() {
            match (self.recycle)(&target) {
                Ok(place) => edited = place,
                Err(e) if e == NO_RECYCLE_BIN => {}
                Err(e) => return Err(format!("{e} Stop playback first.")),
            }
        }
        let restored = if entry.in_bin {
            recycle::restore(&entry.kept, &target)
        } else {
            put_copy_back(&entry.kept, &target)
        };
        if let Err(e) = restored {
            if let Some(edited) = edited.filter(|_| !target.exists()) {
                let _ = recycle::restore(&edited, &target);
            }
            return Err(format!("Could not restore the original: {e}"));
        }
        entries.remove(index);
        self.save(&mut entries)
    }
}

/// An antivirus may hold a new file for a moment.
fn rename_patiently(from: &Path, to: &Path) -> std::io::Result<()> {
    let mut attempt = 0;
    loop {
        match std::fs::rename(from, to) {
            Err(_) if attempt < 4 && from.exists() => {
                attempt += 1;
                std::thread::sleep(Duration::from_millis(200 * attempt));
            }
            res => return res,
        }
    }
}

/// The copy may be on another drive: write it next to the target first, then swap.
fn put_copy_back(copy: &Path, target: &Path) -> std::io::Result<()> {
    let dir = target.parent().unwrap_or(Path::new("."));
    let ext = target.extension().and_then(|e| e.to_str()).unwrap_or("bak");
    let work = crate::downloader::workfiles::work_path(dir, ext);
    let _in_use = crate::downloader::workfiles::InUse::new(&work);
    let moved = std::fs::copy(copy, &work).and_then(|_| rename_patiently(&work, target));
    if moved.is_err() {
        let _ = std::fs::remove_file(&work);
    } else {
        let _ = std::fs::remove_file(copy);
    }
    moved
}

/// Replace `old` with the finished file `new`; the original can be brought back with Undo.
pub fn replace_with_undo(new: &Path, old: &Path, action: &str) -> Result<(), String> {
    Store::app().replace(new, old, action)
}

/// After renaming, so that Undo still works for these files.
pub fn files_moved(moved: &[(PathBuf, PathBuf)]) {
    if !moved.is_empty() {
        let _ = Store::app().files_moved(moved);
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioUndoItem {
    path: String,
    action: String,
    time_ms: u64,
}

/// Files whose original can still be brought back, newest first.
#[tauri::command]
pub async fn list_audio_undo() -> Result<Vec<AudioUndoItem>, String> {
    tokio::task::spawn_blocking(|| {
        let _lock = LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let entries = Store::app().load()?;
        let usable = entries.into_iter().rev().filter(Entry::available);
        Ok(usable.map(|e| AudioUndoItem { path: e.path, action: e.action, time_ms: e.time_ms }).collect())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Undo the last Trim, Normalize or audio replacement of each file.
#[tauri::command]
pub async fn undo_audio_edits(state: State<'_, AppState>, paths: Vec<String>) -> Result<BatchReport, String> {
    let list = paths.clone();
    let report = tokio::task::spawn_blocking(move || {
        let store = Store::app();
        BatchReport::from_files(list.iter().map(|p| FileResult::from_result(p, store.undo(p))).collect())
    })
    .await
    .map_err(|e| e.to_string())?;
    state.forget_library_entries(&paths).await;
    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Stands in for the real bin: a folder next to the file.
    fn fake_bin(path: &Path) -> Result<Option<PathBuf>, String> {
        let bin = path.parent().unwrap().join("bin");
        std::fs::create_dir_all(&bin).unwrap();
        let place = bin.join(format!("$R{}.mp3", uuid::Uuid::new_v4()));
        std::fs::rename(path, &place).map_err(|e| e.to_string())?;
        Ok(Some(place))
    }

    fn no_bin(_: &Path) -> Result<Option<PathBuf>, String> {
        Err(NO_RECYCLE_BIN.into())
    }

    fn read(p: &Path) -> String {
        std::fs::read_to_string(p).unwrap()
    }

    #[test]
    fn edits_are_undone_one_by_one() {
        for recycle in [fake_bin as Recycler, no_bin] {
            let dir = tempfile::tempdir().unwrap();
            let store = Store { dir: dir.path().join("app"), recycle };
            let (song, work) = (dir.path().join("song.mp3"), dir.path().join("work.mp3"));
            std::fs::write(&song, "original").unwrap();
            for version in ["trimmed", "normalized version"] {
                std::fs::write(&work, version).unwrap();
                store.replace(&work, &song, "trim").unwrap();
                assert_eq!(read(&song), version);
                assert!(!work.exists());
            }
            let path = song.to_string_lossy().replace('\\', "/").to_uppercase();
            store.undo(&path).unwrap();
            assert_eq!(read(&song), "trimmed");
            store.undo(&path).unwrap();
            assert_eq!(read(&song), "original");
            assert!(store.undo(&path).is_err());
            assert_eq!(read(&song), "original");
        }
    }

    #[test]
    fn a_renamed_file_can_still_be_undone() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store { dir: dir.path().join("app"), recycle: fake_bin };
        let (song, renamed, work) = (dir.path().join("song.mp3"), dir.path().join("new name.mp3"), dir.path().join("work.mp3"));
        std::fs::write(&song, "original").unwrap();
        std::fs::write(&work, "trimmed").unwrap();
        store.replace(&work, &song, "trim").unwrap();
        std::fs::rename(&song, &renamed).unwrap();
        store.files_moved(&[(song.clone(), renamed.clone())]).unwrap();
        store.undo(&renamed.to_string_lossy()).unwrap();
        assert_eq!(read(&renamed), "original");
        assert!(!song.exists());
    }

    #[test]
    fn a_failed_swap_leaves_the_original() {
        for recycle in [fake_bin as Recycler, no_bin] {
            let dir = tempfile::tempdir().unwrap();
            let store = Store { dir: dir.path().join("app"), recycle };
            let song = dir.path().join("song.mp3");
            std::fs::write(&song, "original").unwrap();
            assert!(store.replace(&dir.path().join("missing.mp3"), &song, "trim").is_err());
            assert_eq!(read(&song), "original");
            assert!(store.load().unwrap().is_empty());
        }
    }

    #[test]
    fn an_emptied_bin_keeps_the_edited_file() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store { dir: dir.path().join("app"), recycle: fake_bin };
        let (song, work) = (dir.path().join("song.mp3"), dir.path().join("work.mp3"));
        std::fs::write(&song, "original").unwrap();
        std::fs::write(&work, "edited").unwrap();
        store.replace(&work, &song, "normalize").unwrap();
        std::fs::remove_dir_all(dir.path().join("bin")).unwrap();
        assert!(store.undo(&song.to_string_lossy()).unwrap_err().contains("no longer"));
        assert_eq!(read(&song), "edited");
    }

    /// Uses the real Recycle Bin, so it only runs on request. Leaves nothing behind.
    #[test]
    #[ignore]
    fn real_bin_gives_the_original_back() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store { dir: dir.path().join("app"), recycle: recycle::recycle };
        let (song, work) = (dir.path().join("phazmo undo żółw.mp3"), dir.path().join("work.mp3"));
        std::fs::write(&song, "original").unwrap();
        std::fs::write(&work, "edited!").unwrap();
        store.replace(&work, &song, "trim").unwrap();
        assert_eq!(read(&song), "edited!");
        assert!(store.load().unwrap()[0].in_bin);
        std::fs::remove_file(&song).unwrap();
        store.undo(&song.to_string_lossy()).unwrap();
        assert_eq!(read(&song), "original");
    }
}
