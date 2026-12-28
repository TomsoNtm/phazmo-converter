//! What the last batch changes did to each file, so that they can be taken back after a restart.

use crate::batch_tags::{rename_file, BatchReport, FileResult};
use crate::downloader::metadata::{edit_tags, read_tag_values, TagEdit};
use crate::storage::{config::app_config_dir, json_file};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};

pub const KEEP: usize = 10;

static LOCK: Mutex<()> = Mutex::new(());

/// Batches and undos run one at a time.
pub fn lock() -> MutexGuard<'static, ()> {
    LOCK.lock().unwrap_or_else(|e| e.into_inner())
}

pub fn app_dir() -> PathBuf {
    app_config_dir().join("tag_journal")
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileChange {
    /// Where the file is now
    pub path: PathBuf,
    /// Set when the batch renamed the file
    pub old_name: Option<String>,
    pub new_name: Option<String>,
    /// Only the changed fields; an empty text or a zero means there was no value.
    pub old: TagEdit,
    pub new: TagEdit,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Journal {
    pub id: String,
    pub action: String,
    pub time_ms: u64,
    pub files: Vec<FileChange>,
}

impl Journal {
    pub fn new(action: &str) -> Self {
        let id = uuid::Uuid::new_v4().simple().to_string();
        Self { id, action: action.into(), time_ms: crate::audio_undo::now_ms(), files: Vec::new() }
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JournalInfo {
    pub id: String,
    pub action: String,
    pub time_ms: u64,
    pub files: usize,
}

fn file(dir: &Path, id: &str) -> PathBuf {
    dir.join(format!("{id}.json"))
}

/// All journals, newest first.
fn load_all(dir: &Path) -> Vec<Journal> {
    let mut all: Vec<Journal> = std::fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| e.path())
        // A damaged journal is renamed to `<id>.corrupt-<time>.json`
        .filter(|p| p.extension().is_some_and(|x| x == "json") && !p.to_string_lossy().contains(".corrupt-"))
        .filter_map(|p| json_file::load_json(&p).value())
        .collect();
    all.sort_by_key(|j| std::cmp::Reverse(j.time_ms));
    all
}

pub fn save(dir: &Path, journal: &Journal) -> Result<(), String> {
    json_file::save_atomic(&file(dir, &journal.id), journal, false)?;
    load_all(dir).iter().skip(KEEP).for_each(|old| remove(dir, &old.id));
    Ok(())
}

pub fn remove(dir: &Path, id: &str) {
    let _ = std::fs::remove_file(file(dir, id));
}

pub fn list(dir: &Path) -> Vec<JournalInfo> {
    let info = |j: Journal| JournalInfo { id: j.id, action: j.action, time_ms: j.time_ms, files: j.files.len() };
    load_all(dir).into_iter().map(info).collect()
}

/// Files got new names: the other journals have to find them there.
pub fn files_moved(dir: &Path, except: &str, moved: &[(PathBuf, PathBuf)]) {
    if moved.is_empty() {
        return;
    }
    for mut journal in load_all(dir).into_iter().filter(|j| j.id != except) {
        let mut changed = false;
        for change in &mut journal.files {
            // In order, because one file may take the name another one has just left
            let now = moved.iter().find(|(from, _)| *from == change.path);
            if let Some((_, to)) = now {
                change.path = to.clone();
                changed = true;
            }
        }
        if changed {
            let _ = json_file::save_atomic(&file(dir, &journal.id), &journal, false);
        }
    }
}

const CHANGED: &str = "The file was changed after the batch.";

fn has_name(path: &Path, name: &Option<String>) -> bool {
    path.file_name().map(|n| n.to_string_lossy()).as_deref() == name.as_deref()
}

fn still_as_left(path: &Path, change: &FileChange) -> bool {
    // After a crash some files of the batch may still have the old name
    let same_name = change.new_name.is_none() || has_name(path, &change.new_name) || has_name(path, &change.old_name);
    let Ok(now) = read_tag_values(path) else { return false };
    fn same<T: PartialEq>(new: &Option<T>, now: &Option<T>) -> bool {
        new.is_none() || new == now
    }
    let new = &change.new;
    same_name
        && same(&new.title, &now.title)
        && same(&new.artist, &now.artist)
        && same(&new.album, &now.album)
        && same(&new.year, &now.year)
        && same(&new.track_number, &now.track_number)
}

/// Tags go back first, then names. Files that differ from what the batch left are not touched.
pub fn undo(dir: &Path, id: &str) -> Result<BatchReport, String> {
    let Some(journal) = load_all(dir).into_iter().find(|j| j.id == id) else {
        return Err("This change can no longer be undone.".into());
    };
    let mut files = Vec::with_capacity(journal.files.len());
    let mut moved = Vec::new();
    // Backwards, so that every name is free again before its first owner needs it
    for change in journal.files.iter().rev() {
        // The journal of a batch that was cut short knows only the old places
        let renamed = change.new_name.as_ref().map(|name| change.path.with_file_name(name));
        let path = renamed.filter(|to| !change.path.exists() && to.exists()).unwrap_or_else(|| change.path.clone());
        let path_text = path.to_string_lossy();
        if !still_as_left(&path, change) {
            files.push(FileResult::new(&path_text, "skipped", Some(CHANGED.into())));
            continue;
        }
        let tags = if change.old == TagEdit::default() { Ok(()) } else { edit_tags(&path, &change.old) };
        let mut result = FileResult::from_result(&path_text, tags.map_err(|e| e.to_string()));
        if let (Some(name), "updated") = (change.old_name.as_ref().filter(|_| !has_name(&path, &change.old_name)), result.status) {
            let target = path.with_file_name(name);
            match rename_file(&path, &target) {
                Ok(()) => {
                    result.new_path = target.to_string_lossy().into_owned();
                    moved.push((path.clone(), target));
                }
                Err(e) => (result.status, result.reason) = ("failed", Some(e)),
            }
        }
        files.push(result);
    }
    files.reverse();
    files_moved(dir, id, &moved);
    remove(dir, id);
    Ok(BatchReport::from_files(files))
}
