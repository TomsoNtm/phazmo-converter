//! Remembers which recording belongs to a catalog track.
//!
//! Automatic choices are written to disk only when nothing about them is doubtful. A choice the user
//! made always wins, and a recording the user replaced is never picked for that track again.

use crate::storage::{config::app_config_dir, json_file};
use crate::universal::arch6::extract_youtube_video_id;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, MutexGuard, OnceLock};

/// Raise it when the scoring rules change: automatic matches are then searched again.
const RULES_VERSION: u32 = 2;
const MAX_ENTRIES: usize = 20_000;

/// The recording chosen for a track and what looks wrong about it.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SourceMatch {
    pub url: String,
    pub title: String,
    pub channel: String,
    pub duration_sec: Option<f64>,
    pub wanted_sec: Option<f64>,
    /// Short labels such as "+18 s" or "live"; empty means nothing is doubtful.
    pub reasons: Vec<String>,
    /// Probably another version or another song.
    pub weak: bool,
    /// Chosen or approved by the user.
    pub confirmed: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct Entry {
    #[serde(flatten)]
    source: SourceMatch,
    saved_ms: u64,
    /// Good enough for the disk. Others are only reused until the app closes.
    #[serde(skip)]
    session_only: bool,
    #[serde(skip)]
    from_this_session: bool,
}

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct Store {
    version: u32,
    entries: HashMap<String, Entry>,
    /// Recordings the user replaced, by track.
    refused: HashMap<String, Vec<String>>,
}

fn key(spec: &str) -> String {
    spec.trim().to_lowercase()
}

/// The same track without its length, for choices made where the length is not known.
fn key_without_length(spec: &str) -> String {
    let spec = key(spec);
    let mut parts = spec.split("|||");
    format!("{}|||{}|||", parts.next().unwrap_or(""), parts.next().unwrap_or(""))
}

fn video_id(url: &str) -> String {
    extract_youtube_video_id(url).unwrap_or_else(|| url.to_string())
}

impl Store {
    fn checked(mut self) -> Self {
        if self.version != RULES_VERSION {
            self.entries.retain(|_, e| e.source.confirmed);
            self.version = RULES_VERSION;
        }
        self
    }

    fn lookup(&self, spec: &str, use_saved: bool) -> Option<SourceMatch> {
        let usable = |e: &&Entry| use_saved || e.from_this_session;
        let exact = self.entries.get(&key(spec)).filter(usable);
        let any_length = self.entries.get(&key_without_length(spec)).filter(usable).filter(|e| e.source.confirmed);
        exact
            .filter(|e| e.source.confirmed)
            .or(any_length)
            .or(exact.filter(|e| !self.refused(spec).contains(&video_id(&e.source.url))))
            .map(|e| e.source.clone())
    }

    fn insert(&mut self, spec: &str, source: &SourceMatch, trusted: bool, now_ms: u64) {
        if self.entries.len() >= MAX_ENTRIES {
            let mut ages: Vec<u64> = self.entries.values().filter(|e| !e.source.confirmed).map(|e| e.saved_ms).collect();
            ages.sort_unstable();
            let limit = ages.get(ages.len() / 4).copied().unwrap_or(0);
            self.entries.retain(|_, e| e.source.confirmed || e.saved_ms > limit);
        }
        self.entries.insert(
            key(spec),
            Entry {
                source: source.clone(),
                saved_ms: now_ms,
                session_only: !trusted && !source.confirmed,
                from_this_session: true,
            },
        );
    }

    fn refused(&self, spec: &str) -> Vec<String> {
        let mut ids = self.refused.get(&key(spec)).cloned().unwrap_or_default();
        ids.extend(self.refused.get(&key_without_length(spec)).cloned().unwrap_or_default());
        ids
    }

    /// The user picked `source` for this track, instead of `replaced` or the match used so far.
    fn confirm(&mut self, spec: &str, source: &SourceMatch, replaced: Option<&str>, now_ms: u64) {
        let chosen = video_id(&source.url);
        let previous = self.entries.get(&key(spec)).filter(|e| !e.source.confirmed).map(|e| e.source.url.clone());
        for k in [key(spec), key_without_length(spec)] {
            if let Some(ids) = self.refused.get_mut(&k) {
                ids.retain(|id| *id != chosen);
            }
        }
        if let Some(old) = replaced.or(previous.as_deref()).map(video_id).filter(|old| !old.is_empty() && *old != chosen) {
            let ids = self.refused.entry(key(spec)).or_default();
            if !ids.contains(&old) {
                ids.push(old);
            }
        }
        self.refused.retain(|_, ids| !ids.is_empty());
        let confirmed = SourceMatch { confirmed: true, reasons: vec![], weak: false, ..source.clone() };
        self.insert(spec, &confirmed, true, now_ms);
    }

    /// The recording can no longer be downloaded.
    fn forget(&mut self, spec: &str, url: &str) {
        let id = video_id(url);
        for k in [key(spec), key_without_length(spec)] {
            if self.entries.get(&k).is_some_and(|e| video_id(&e.source.url) == id) {
                self.entries.remove(&k);
            }
        }
    }

    fn to_disk(&self) -> Store {
        Store {
            version: RULES_VERSION,
            entries: self.entries.iter().filter(|(_, e)| !e.session_only).map(|(k, e)| (k.clone(), e.clone())).collect(),
            refused: self.refused.clone(),
        }
    }
}

/// Off until the app reads its settings, so tests and tools never touch the user's file.
static ENABLED: AtomicBool = AtomicBool::new(false);
static SAVE_PENDING: AtomicBool = AtomicBool::new(false);

fn file_path() -> PathBuf {
    app_config_dir().join("matches.json")
}

fn store() -> MutexGuard<'static, Store> {
    static STORE: OnceLock<Mutex<Store>> = OnceLock::new();
    static LOADED: AtomicBool = AtomicBool::new(false);
    let mut guard = STORE.get_or_init(Default::default).lock().unwrap_or_else(|e| e.into_inner());
    if ENABLED.load(Ordering::Relaxed) && !LOADED.load(Ordering::Relaxed) {
        let saved = json_file::load_json::<Store>(&file_path());
        // A locked file is tried again next time
        LOADED.store(!matches!(saved, json_file::Loaded::Unread), Ordering::Relaxed);
        let saved = saved.value().unwrap_or_default().checked();
        for (k, e) in saved.entries {
            guard.entries.entry(k).or_insert(e);
        }
        for (k, ids) in saved.refused {
            guard.refused.entry(k).or_default().extend(ids);
        }
    }
    guard
}

fn now_ms() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

/// Written 20 seconds later (or by `save_pending` when the app closes), so a playlist does not rewrite the file for every track.
fn save_soon() {
    if !ENABLED.load(Ordering::Relaxed) || SAVE_PENDING.swap(true, Ordering::Relaxed) {
        return;
    }
    tokio::spawn(async {
        tokio::time::sleep(std::time::Duration::from_secs(20)).await;
        let _ = tokio::task::spawn_blocking(save_pending).await;
    });
}

/// Writes what `save_soon` still holds back. When this returns, everything is on the disk.
pub fn save_pending() {
    static WRITING: Mutex<()> = Mutex::new(());
    let _writing = WRITING.lock().unwrap_or_else(|e| e.into_inner());
    if SAVE_PENDING.swap(false, Ordering::Relaxed) {
        let snapshot = store().to_disk();
        let _ = json_file::save_atomic(&file_path(), &snapshot, false);
    }
}

pub fn set_enabled(on: bool) {
    ENABLED.store(on, Ordering::Relaxed);
}

pub fn lookup(spec: &str) -> Option<SourceMatch> {
    store().lookup(spec, ENABLED.load(Ordering::Relaxed))
}

/// `trusted`: no doubt at all, so it may be reused after a restart.
pub fn remember(spec: &str, source: &SourceMatch, trusted: bool) {
    store().insert(spec, source, trusted, now_ms());
    if trusted {
        save_soon();
    }
}

pub fn refused(spec: &str) -> Vec<String> {
    store().refused(spec)
}

pub fn confirm(spec: &str, source: &SourceMatch, replaced: Option<&str>) {
    store().confirm(spec, source, replaced, now_ms());
    save_soon();
}

pub fn forget(spec: &str, url: &str) {
    store().forget(spec, url);
    save_soon();
}

pub fn clear() -> Result<(), String> {
    let mut guard = store();
    *guard = Store { version: RULES_VERSION, ..Default::default() };
    match std::fs::remove_file(file_path()) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
        _ => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn found(id: &str) -> SourceMatch {
        SourceMatch { url: format!("https://www.youtube.com/watch?v={id}"), ..Default::default() }
    }

    fn restart(store: &Store) -> Store {
        serde_json::from_str::<Store>(&serde_json::to_string(&store.to_disk()).unwrap()).unwrap().checked()
    }

    #[test]
    fn test_only_trusted_and_confirmed_matches_survive_a_restart() {
        let mut s = Store { version: RULES_VERSION, ..Default::default() };
        s.insert("A|||Sure|||200", &found("aaaaaaaaaaa"), true, 1);
        s.insert("A|||Doubtful|||200", &found("bbbbbbbbbbb"), false, 1);
        assert!(s.lookup("a|||doubtful|||200", false).is_some(), "reused in this session");

        let after = restart(&s);
        assert!(after.lookup("A|||Sure|||200", true).is_some());
        assert!(after.lookup("A|||Sure|||200", false).is_none(), "switched off in Settings");
        assert!(after.lookup("A|||Doubtful|||200", true).is_none());
        assert!(after.lookup("A|||Sure|||260", true).is_none(), "another length is another version");
    }

    #[test]
    fn test_user_choice_wins_and_replaced_recording_is_not_used_again() {
        let mut s = Store { version: RULES_VERSION, ..Default::default() };
        s.insert("A|||Song|||200", &found("wrong_video"), true, 1);
        // Made in Library, where the wanted length is unknown
        s.confirm("A|||Song|||", &found("right_video"), Some(&found("wrong_video").url), 2);
        let mut s = restart(&s);
        assert!(s.lookup("A|||Song|||200", true).unwrap().url.ends_with("right_video"));
        assert_eq!(s.refused("A|||Song|||200"), ["wrong_video"]);

        s.forget("A|||Song|||200", &found("right_video").url);
        assert!(s.lookup("A|||Song|||200", true).is_none(), "search again instead of using the wrong one");
        s.confirm("A|||Song|||200", &found("wrong_video"), None, 3);
        s.confirm("A|||Song|||", &found("wrong_video"), None, 3);
        assert!(s.refused("A|||Song|||200").is_empty(), "the user changed their mind");
    }

    #[test]
    fn test_new_rules_drop_automatic_matches_only() {
        let mut s = Store { version: RULES_VERSION, ..Default::default() };
        s.insert("A|||Auto|||200", &found("aaaaaaaaaaa"), true, 1);
        s.confirm("A|||Mine|||200", &found("bbbbbbbbbbb"), None, 1);
        let mut old = s.to_disk();
        old.version = RULES_VERSION + 1;
        let s = old.checked();
        assert!(s.lookup("A|||Auto|||200", true).is_none());
        assert!(s.lookup("A|||Mine|||200", true).is_some());
    }
}
