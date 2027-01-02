//! Batch Tag Tools. The preview and the real change use the same plan, so they cannot differ.

use crate::audio_undo::path_key;
use crate::downloader::metadata::{lock_tags, read_tag_values, TagEdit, TagLock};
use crate::parallel;
use crate::soundcloud::api::sanitize_filename;
use crate::storage::config::app_config_dir;
use crate::tag_journal::{self, FileChange};
use crate::AppState;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use tauri::State;

#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum BatchOp {
    TagsFromFilename { template: String },
    RenameFromTags { template: String },
    SetCommon { artist: Option<String>, album: Option<String>, year: Option<u32> },
    CleanTitles { rename_files: bool },
}

impl BatchOp {
    fn name(&self) -> &'static str {
        match self {
            Self::TagsFromFilename { .. } => "tagsFromFilename",
            Self::RenameFromTags { .. } => "renameFromTags",
            Self::SetCommon { .. } => "setCommon",
            Self::CleanTitles { .. } => "cleanTitles",
        }
    }
}

/// What will happen to one file.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlannedFile {
    pub path: String,
    /// "change" | "skip"
    pub status: &'static str,
    pub reason: Option<String>,
    /// Current file name
    pub name: String,
    /// File name after the change, when it differs
    pub new_name: Option<String>,
    /// Changed fields only: values now and after. An empty text or a zero means no value.
    pub old: TagEdit,
    pub new: TagEdit,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileResult {
    pub path: String,
    /// Differs from `path` when the file was renamed
    pub new_path: String,
    /// "updated" | "skipped" | "failed"
    pub status: &'static str,
    pub reason: Option<String>,
}

impl FileResult {
    pub fn new(path: &str, status: &'static str, reason: Option<String>) -> Self {
        Self { path: path.into(), new_path: path.into(), status, reason }
    }

    pub fn from_result(path: &str, result: Result<(), String>) -> Self {
        match result {
            Ok(()) => Self::new(path, "updated", None),
            Err(e) => Self::new(path, "failed", Some(e)),
        }
    }
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchReport {
    pub updated: usize,
    pub skipped: usize,
    pub failed: usize,
    /// Reason of the first failure
    pub first_error: Option<String>,
    /// Pass to `undo_batch_tags`; missing when nothing changed
    pub undo_id: Option<String>,
    pub files: Vec<FileResult>,
}

impl BatchReport {
    pub fn from_files(files: Vec<FileResult>) -> Self {
        let count = |status| files.iter().filter(|f| f.status == status).count();
        Self {
            updated: count("updated"),
            skipped: count("skipped"),
            failed: count("failed"),
            first_error: files.iter().find(|f| f.status == "failed").and_then(|f| f.reason.clone()),
            undo_id: None,
            files,
        }
    }
}

const FIELDS: [&str; 5] = ["artist", "title", "album", "year", "track"];

#[derive(Debug, PartialEq)]
enum Part {
    Text(String),
    Field(&'static str),
}

/// Split `{Artist} - %title%` into its parts. Fields are found in any letter case; one that does not
/// exist is an error, because it would end up as text in every file name.
fn parse_template(template: &str) -> Result<Vec<Part>, String> {
    static FIELD: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    let re = FIELD.get_or_init(|| regex::Regex::new(r"\{([^{}]*)\}|%([A-Za-z]+)%").unwrap());
    let known = "Use {artist}, {title}, {album}, {year} or {track}.";
    let mut parts = Vec::new();
    let mut last = 0;
    for cap in re.captures_iter(template) {
        let (Some(whole), Some(name)) = (cap.get(0), cap.get(1).or(cap.get(2))) else { continue };
        let Some(field) = FIELDS.into_iter().find(|f| f.eq_ignore_ascii_case(name.as_str().trim())) else {
            return Err(format!("Unknown field {}. {known}", whole.as_str()));
        };
        if whole.start() > last {
            parts.push(Part::Text(template[last..whole.start()].to_string()));
        }
        parts.push(Part::Field(field));
        last = whole.end();
    }
    if last < template.len() {
        parts.push(Part::Text(template[last..].to_string()));
    }
    if parts.iter().any(|p| matches!(p, Part::Text(t) if t.contains(['{', '}']))) {
        return Err(format!("A bracket in the pattern is not closed. {known}"));
    }
    if !parts.iter().any(|p| matches!(p, Part::Field(_))) {
        return Err(format!("The pattern has no field. {known}"));
    }
    Ok(parts)
}

/// A template turned around: finds the fields in a file name. Made once per batch.
struct NamePattern {
    /// Missing only when the template is too long for a pattern
    re: Option<regex::Regex>,
    fields: Vec<&'static str>,
}

impl NamePattern {
    fn new(parts: &[Part]) -> Self {
        let last_field = parts.iter().rposition(|p| matches!(p, Part::Field(_)));
        let mut pattern = String::from("^");
        let mut fields = Vec::new();
        for (i, part) in parts.iter().enumerate() {
            match part {
                Part::Text(text) => pattern.push_str(&regex::escape(text)),
                Part::Field(name) => {
                    fields.push(*name);
                    // The last field takes the rest, so titles with dashes still fit
                    pattern.push_str(if Some(i) == last_field { "(.+)" } else { "(.+?)" });
                }
            }
        }
        pattern.push('$');
        Self { re: regex::Regex::new(&pattern).ok(), fields }
    }

    /// Read fields out of a file name. Empty when the name does not fit the pattern.
    fn parse(&self, stem: &str) -> HashMap<&'static str, String> {
        let Some(caps) = self.re.as_ref().and_then(|re| re.captures(stem.trim())) else {
            return HashMap::new();
        };
        self.fields
            .iter()
            .enumerate()
            .filter_map(|(i, name)| Some((*name, caps.get(i + 1)?.as_str().trim().to_string())))
            .filter(|(_, value)| !value.is_empty())
            .collect()
    }
}

/// File name (without extension) for these tags; `None` when all used fields are empty.
fn format_name(parts: &[Part], tags: &TagEdit) -> Option<String> {
    let number = |n: Option<u32>, width: usize| n.filter(|n| *n > 0).map(|n| format!("{n:0width$}")).unwrap_or_default();
    let mut any = false;
    let mut out = String::new();
    for part in parts {
        match part {
            Part::Text(text) => out.push_str(text),
            Part::Field(name) => {
                let value = match *name {
                    "artist" => tags.artist.clone().unwrap_or_default(),
                    "title" => tags.title.clone().unwrap_or_default(),
                    "album" => tags.album.clone().unwrap_or_default(),
                    "year" => number(tags.year, 1),
                    _ => number(tags.track_number, 2),
                };
                any |= !value.trim().is_empty();
                out.push_str(&value);
            }
        }
    }
    any.then(|| sanitize_filename(out.trim().trim_matches('-').trim()))
}

/// Words about the upload go. Those that tell versions of a song apart (Explicit, Clean Version, Original Mix) stay.
pub fn clean_music_title(raw: &str) -> String {
    static JUNK_RE: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    let re = JUNK_RE.get_or_init(|| {
        regex::Regex::new(
            r"(?i)\s*[\(\[]\s*(official\s+(music\s+)?video|official\s+audio|official\s+lyric\s+video|official\s+visualizer|music\s+video|lyric\s+video|lyrics|visualizer|full\s+audio|audio|video|hd|hq|4k|8k|1080p)\s*[\)\]]"
        ).unwrap()
    });
    let mut s = re.replace_all(raw, "").to_string();
    while s.contains("  ") {
        s = s.replace("  ", " ");
    }
    s.trim().trim_end_matches(['-', '|', '·']).trim().to_string()
}

fn text(p: Option<&std::ffi::OsStr>) -> String {
    p.map(|s| s.to_string_lossy().into_owned()).unwrap_or_default()
}

fn lower(p: &Path) -> String {
    p.to_string_lossy().to_lowercase()
}

/// Names that the files before this one will take or free.
#[derive(Default)]
struct Names {
    taken: HashSet<String>,
    freed: HashSet<String>,
}

impl Names {
    /// A free name for `path`, with ` (2)` and so on when needed. `None` when it already has it.
    fn pick(&mut self, path: &Path, stem: &str) -> Option<String> {
        let ext = path.extension().map(|e| format!(".{}", e.to_string_lossy())).unwrap_or_default();
        for n in 1.. {
            let name = if n == 1 { format!("{stem}{ext}") } else { format!("{stem} ({n}){ext}") };
            let target = path.with_file_name(&name);
            if target == path {
                break;
            }
            let key = lower(&target);
            let only_case = key == lower(path);
            if only_case || (!self.taken.contains(&key) && (!target.exists() || self.freed.contains(&key))) {
                self.freed.insert(lower(path));
                self.freed.remove(&key);
                self.taken.insert(key);
                return Some(name);
            }
        }
        None
    }
}

/// Work out the new tags and names without touching any file.
pub fn plan(paths: &[String], op: &BatchOp) -> Result<Vec<PlannedFile>, String> {
    let template = match op {
        BatchOp::TagsFromFilename { template } | BatchOp::RenameFromTags { template } => parse_template(template)?,
        _ => Vec::new(),
    };
    let pattern = NamePattern::new(&template);
    let mut names = Names::default();
    let mut seen = HashSet::new();
    let unique: Vec<&String> = paths.iter().filter(|p| seen.insert(p.to_lowercase())).collect();
    let tags = parallel::map(&unique, |path| current_tags(Path::new(path)));
    Ok(unique.into_iter().zip(tags).map(|(path, tags)| plan_file(path, tags, op, &template, &pattern, &mut names)).collect())
}

fn current_tags(path: &Path) -> Result<TagEdit, String> {
    if !path.is_file() {
        return Err("The file no longer exists.".into());
    }
    read_tag_values(path).map_err(|e| e.to_string())
}

fn plan_file(
    path_text: &str,
    tags: Result<TagEdit, String>,
    op: &BatchOp,
    template: &[Part],
    pattern: &NamePattern,
    names: &mut Names,
) -> PlannedFile {
    let path = Path::new(path_text);
    let mut file = PlannedFile {
        path: path_text.into(),
        status: "skip",
        reason: None,
        name: text(path.file_name()),
        new_name: None,
        old: TagEdit::default(),
        new: TagEdit::default(),
    };
    let skip = |mut file: PlannedFile, reason: &str| {
        file.reason = Some(reason.into());
        file
    };
    let tags = match tags {
        Ok(tags) => tags,
        Err(reason) => return skip(file, &reason),
    };
    let stem = text(path.file_stem());
    let clean = |v: &Option<String>| v.as_deref().map(str::trim).filter(|s| !s.is_empty()).map(str::to_string);
    let valid_year = |y: &u32| (1000..=9999).contains(y);
    let mut new = TagEdit::default();
    let mut new_stem = None;
    match op {
        BatchOp::TagsFromFilename { .. } => {
            let mut found = pattern.parse(&stem);
            if found.is_empty() {
                return skip(file, "The file name does not fit the pattern.");
            }
            new.title = found.remove("title");
            new.artist = found.remove("artist");
            new.album = found.remove("album");
            new.year = found.remove("year").and_then(|s| s.parse().ok()).filter(valid_year);
            new.track_number = found.remove("track").and_then(|s| s.parse().ok()).filter(|n| *n > 0);
        }
        BatchOp::RenameFromTags { .. } => {
            // A file without a title is known by its name
            let mut shown = tags.clone();
            if shown.title.as_deref().is_none_or(|t| t.trim().is_empty()) {
                shown.title = Some(stem.clone());
            }
            match format_name(template, &shown) {
                Some(name) => new_stem = Some(name),
                None => return skip(file, "The tags used in the pattern are empty."),
            }
        }
        BatchOp::SetCommon { artist, album, year } => {
            new.artist = clean(artist);
            new.album = clean(album);
            new.year = year.filter(valid_year);
        }
        BatchOp::CleanTitles { rename_files } => {
            new.title = tags.title.as_deref().map(clean_music_title).filter(|t| !t.is_empty());
            let cleaned = clean_music_title(&stem);
            if *rename_files && !cleaned.is_empty() && cleaned != stem {
                new_stem = Some(sanitize_filename(&cleaned));
            }
        }
    }
    // Keep only what really changes
    macro_rules! keep_changes {
        ($($field:ident),*) => {$(
            if new.$field == tags.$field {
                new.$field = None;
            }
            if new.$field.is_some() {
                file.old.$field = tags.$field.clone();
            }
        )*};
    }
    keep_changes!(title, artist, album, year, track_number);
    file.new_name = new_stem.and_then(|stem| names.pick(path, &stem));
    file.new = new;
    if file.new == TagEdit::default() && file.new_name.is_none() {
        return skip(file, "Nothing to change.");
    }
    file.status = "change";
    file
}

/// Rename inside one folder. Never replaces another file.
pub fn rename_file(from: &Path, to: &Path) -> Result<(), String> {
    if lower(from) == lower(to) {
        // Windows ignores a rename that only changes letter case, so go through another name
        let middle = from.with_file_name(format!(".phazmo_case_{}.tmp", uuid::Uuid::new_v4()));
        std::fs::rename(from, &middle).map_err(|e| e.to_string())?;
        return std::fs::rename(&middle, to).map_err(|e| {
            let _ = std::fs::rename(&middle, from);
            e.to_string()
        });
    }
    if to.exists() {
        return Err(format!("The name {} is already taken.", text(to.file_name())));
    }
    std::fs::rename(from, to).map_err(|e| format!("Could not rename: {e}"))
}

/// Do what `plan` describes and write a journal for Undo to `dir`.
fn apply_in(dir: &Path, paths: &[String], op: &BatchOp) -> Result<BatchReport, String> {
    let _lock = tag_journal::lock();
    // From reading the old values to the last change. Only batches hold several files, and they run one at a time
    let mut locks: HashMap<String, TagLock> = HashMap::new();
    for path in paths {
        locks.entry(path_key(path)).or_insert_with(|| lock_tags(Path::new(path)));
    }
    let plan = plan(paths, op)?;
    let change = |f: &PlannedFile| FileChange {
        path: PathBuf::from(&f.path),
        old_name: f.new_name.is_some().then(|| f.name.clone()),
        new_name: f.new_name.clone(),
        old: f.old.clone(),
        new: f.new.clone(),
    };
    // Written before the first change, so that a crash halfway can be undone too
    let mut journal = tag_journal::Journal::new(op.name());
    journal.files = plan.iter().filter(|f| f.status == "change").map(change).collect();
    if !journal.files.is_empty() {
        tag_journal::save(dir, &journal).map_err(|e| format!("Nothing was changed, the undo journal failed: {e}"))?;
    }

    let mut done = Vec::new();
    let mut moved = Vec::new();
    let mut files = Vec::with_capacity(plan.len());
    for planned in &plan {
        let mut result = FileResult::new(&planned.path, "skipped", planned.reason.clone());
        if planned.status == "change" {
            let path = Path::new(&planned.path);
            let mut entry = change(planned);
            result.status = "updated";
            if planned.new != TagEdit::default() {
                if let Err(e) = locks[&path_key(&planned.path)].edit(&planned.new) {
                    (result.status, result.reason) = ("failed", Some(e.to_string()));
                    files.push(result);
                    continue;
                }
            }
            if let Some(name) = &planned.new_name {
                let target = path.with_file_name(name);
                match rename_file(path, &target) {
                    Ok(()) => {
                        result.new_path = target.to_string_lossy().into_owned();
                        moved.push((path.to_path_buf(), target.clone()));
                        entry.path = target;
                    }
                    Err(e) => {
                        (result.status, result.reason) = ("failed", Some(e));
                        (entry.old_name, entry.new_name) = (None, None);
                    }
                }
            }
            if entry.new_name.is_some() || entry.new != TagEdit::default() {
                done.push(entry);
            }
        }
        files.push(result);
    }

    let mut report = BatchReport::from_files(files);
    tag_journal::files_moved(dir, &journal.id, &moved);
    if done.is_empty() {
        tag_journal::remove(dir, &journal.id);
    } else {
        journal.files = done;
        let _ = tag_journal::save(dir, &journal);
        report.undo_id = Some(journal.id);
    }
    Ok(report)
}

/// Tell the rest of the app about changed and renamed files.
async fn finish(state: &AppState, report: &BatchReport) {
    let renamed = report.files.iter().filter(|f| f.path != f.new_path);
    let moved: Vec<(PathBuf, PathBuf)> = renamed.map(|f| (PathBuf::from(&f.path), PathBuf::from(&f.new_path))).collect();
    let _ = tokio::task::spawn_blocking(move || {
        crate::audio_undo::files_moved(&moved);
        crate::library::files_moved(&app_config_dir(), &moved);
    })
    .await;
    let paths: Vec<String> = report.files.iter().flat_map(|f| [f.path.clone(), f.new_path.clone()]).collect();
    state.forget_library_entries(&paths).await;
}

#[tauri::command]
pub async fn preview_batch_tags(paths: Vec<String>, op: BatchOp) -> Result<Vec<PlannedFile>, String> {
    tokio::task::spawn_blocking(move || plan(&paths, &op)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn apply_batch_tags(state: State<'_, AppState>, paths: Vec<String>, op: BatchOp) -> Result<BatchReport, String> {
    let report = tokio::task::spawn_blocking(move || apply_in(&tag_journal::app_dir(), &paths, &op))
        .await
        .map_err(|e| e.to_string())??;
    finish(&state, &report).await;
    Ok(report)
}

#[tauri::command]
pub async fn list_batch_undo() -> Result<Vec<tag_journal::JournalInfo>, String> {
    tokio::task::spawn_blocking(|| {
        let _lock = tag_journal::lock();
        tag_journal::list(&tag_journal::app_dir())
    })
    .await
    .map_err(|e| e.to_string())
}

/// Take back one batch. Files changed since then are skipped.
#[tauri::command]
pub async fn undo_batch_tags(state: State<'_, AppState>, id: String) -> Result<BatchReport, String> {
    let report = tokio::task::spawn_blocking(move || {
        let _lock = tag_journal::lock();
        tag_journal::undo(&tag_journal::app_dir(), &id)
    })
    .await
    .map_err(|e| e.to_string())??;
    finish(&state, &report).await;
    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::downloader::metadata::{edit_tags, tests::make_sine};

    fn tags(title: &str, artist: &str, album: &str, year: u32, track: u32) -> TagEdit {
        TagEdit {
            title: Some(title.into()),
            artist: Some(artist.into()),
            album: Some(album.into()),
            year: Some(year),
            track_number: Some(track),
            ..Default::default()
        }
    }

    fn songs(dir: &Path, list: &[(&str, TagEdit)]) -> Option<Vec<String>> {
        let base = dir.join("base.mp3");
        if !make_sine(&base, &["-c:a", "libmp3lame", "-b:a", "64k"]) {
            return None;
        }
        let paths = list.iter().map(|(name, tags)| {
            let path = dir.join(name);
            std::fs::copy(&base, &path).unwrap();
            edit_tags(&path, tags).unwrap();
            path.to_string_lossy().into_owned()
        });
        Some(paths.collect())
    }

    fn names(dir: &Path) -> Vec<String> {
        let mut list: Vec<_> = std::fs::read_dir(dir)
            .unwrap()
            .flatten()
            .filter(|e| e.path().is_file() && e.file_name() != "base.mp3")
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .collect();
        list.sort();
        list
    }

    #[test]
    fn file_names_and_tags_convert_both_ways() {
        let read = |stem: &str, template: &str| NamePattern::new(&parse_template(template).unwrap()).parse(stem);
        let m = read("OKI - SIRI", "{Artist} - {TITLE}");
        assert_eq!((m["artist"].as_str(), m["title"].as_str()), ("OKI", "SIRI"));
        let m = read("03 - Don Toliver - NEW LIFE - Bonus", "%track% - %Artist% - %title%");
        assert_eq!((m["track"].as_str(), m["artist"].as_str(), m["title"].as_str()), ("03", "Don Toliver", "NEW LIFE - Bonus"));
        assert!(read("no dash here", "{artist} - {title}").is_empty());

        let song = tags("SIRI {artist}", "OKI", "ERA47", 2024, 3);
        for template in ["{artist} - {title}", "{Artist} - {Title}", "%Artist% - %TITLE%", "{ artist } - %title%"] {
            assert_eq!(format_name(&parse_template(template).unwrap(), &song).unwrap(), "OKI - SIRI {artist}");
        }
        assert_eq!(format_name(&parse_template("{track} {year}").unwrap(), &song).unwrap(), "03 2024");
        // Tags can hold anything, but the result must stay a plain file name
        let odd = format_name(&parse_template("{artist} - {title}").unwrap(), &tags("a/b\\..\\c: d?", "", "", 0, 0)).unwrap();
        assert!(!odd.is_empty() && !odd.contains(['/', '\\', ':', '?']), "{odd}");
        assert_eq!(format_name(&parse_template("{track} {title}").unwrap(), &tags("Song", "", "", 0, 0)).unwrap(), "Song");
        assert_eq!(format_name(&parse_template("{album}").unwrap(), &TagEdit::default()), None);
    }

    #[test]
    fn clean_titles_keep_the_version_of_a_song() {
        for kept in ["Stronger (Explicit)", "Stronger (Clean Version)", "Your Mind (Original Mix)", "Song [Extended Mix]"] {
            assert_eq!(clean_music_title(kept), kept);
        }
        for junk in ["(Official Music Video)", "[Official Audio]", "(Lyrics)", "[HD]", "(4K)", "(Visualizer)"] {
            assert_eq!(clean_music_title(&format!("Stronger {junk}")), "Stronger", "{junk}");
        }
        assert_eq!(clean_music_title("Stronger (Explicit) (Official Music Video)"), "Stronger (Explicit)");
    }

    #[test]
    fn wrong_patterns_are_refused() {
        assert!(parse_template("{artist} - {titel}").unwrap_err().starts_with("Unknown field {titel}."));
        assert!(parse_template("%name%").unwrap_err().starts_with("Unknown field %name%."));
        for bad in ["{artist} - {title", "artist} x {title}", "just text", "", "{}"] {
            assert!(parse_template(bad).is_err(), "{bad}");
        }
        assert!(parse_template("100% {title}").is_ok());
        assert!(plan(&[], &BatchOp::RenameFromTags { template: "{x}".into() }).is_err());
    }

    #[test]
    fn rename_does_what_the_preview_says_and_can_be_undone() {
        let (dir, app) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let list = [
            ("a.mp3", tags("One", "X", "", 0, 0)),
            ("b.mp3", tags("One", "X", "", 0, 0)),
            // Takes the name that the file after it still has
            ("c.mp3", tags("d", "", "", 0, 0)),
            ("d.mp3", tags("e", "", "", 0, 0)),
            ("x - two.mp3", tags("Two", "X", "", 0, 0)),
            ("X - Three.mp3", tags("Three", "X", "", 0, 0)),
        ];
        let Some(paths) = songs(dir.path(), &list) else { return };
        let before = names(dir.path());
        let op = BatchOp::RenameFromTags { template: "{Artist} - {Title}".into() };
        let preview = plan(&paths, &op).unwrap();
        assert_eq!(names(dir.path()), before, "a preview changes nothing");
        let expected: Vec<_> = preview.iter().map(|f| f.new_name.clone().unwrap_or_else(|| f.name.clone())).collect();
        assert_eq!(expected, ["X - One.mp3", "X - One (2).mp3", "d (2).mp3", "e.mp3", "X - Two.mp3", "X - Three.mp3"]);

        let report = apply_in(app.path(), &paths, &op).unwrap();
        assert_eq!((report.updated, report.skipped, report.failed), (5, 1, 0), "{report:?}");
        let mut sorted = expected.clone();
        sorted.sort();
        assert_eq!(names(dir.path()), sorted);
        for (file, name) in report.files.iter().zip(&expected) {
            assert_eq!(text(Path::new(&file.new_path).file_name()), *name);
        }

        // A second run finds nothing to do, also for "(2)"
        let again: Vec<_> = report.files.iter().map(|f| f.new_path.clone()).collect();
        assert!(plan(&again[..2], &op).unwrap().iter().all(|f| f.status == "skip"));

        let undone = tag_journal::undo(app.path(), &report.undo_id.unwrap()).unwrap();
        assert_eq!((undone.updated, undone.skipped, undone.failed), (5, 0, 0), "{undone:?}");
        assert_eq!(names(dir.path()), before);
        assert!(tag_journal::list(app.path()).is_empty());
    }

    #[test]
    fn undo_skips_files_changed_later_and_follows_renames() {
        let (dir, app) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let list = [("a.mp3", tags("A", "Old", "LP", 1999, 7)), ("b.mp3", tags("B", "", "", 0, 0)), ("c.mp3", tags("C", "Old", "", 0, 0))];
        let Some(paths) = songs(dir.path(), &list) else { return };
        let op = BatchOp::SetCommon { artist: Some(" New ".into()), album: None, year: Some(2020) };
        let first = apply_in(app.path(), &paths, &op).unwrap();
        assert_eq!(first.updated, 3);
        let rename = BatchOp::RenameFromTags { template: "{artist} {title}".into() };
        let second = apply_in(app.path(), &paths, &rename).unwrap();
        assert_eq!(names(dir.path()), ["New A.mp3", "New B.mp3", "New C.mp3"]);
        assert_eq!(tag_journal::list(app.path()).len(), 2);

        // Edited by hand after the batch
        let c = dir.path().join("New C.mp3");
        edit_tags(&c, &TagEdit { artist: Some("Mine".into()), ..Default::default() }).unwrap();

        // The older batch is undone first, although the files have new names now
        let undone = tag_journal::undo(app.path(), &first.undo_id.unwrap()).unwrap();
        assert_eq!((undone.updated, undone.skipped, undone.failed), (2, 1, 0), "{undone:?}");
        let values = |name: &str| read_tag_values(&dir.path().join(name)).unwrap();
        assert_eq!(values("New A.mp3"), tags("A", "Old", "LP", 1999, 7));
        assert_eq!(values("New B.mp3"), tags("B", "", "", 0, 0));
        assert_eq!(values("New C.mp3").artist.as_deref(), Some("Mine"));

        // An old name that is taken again is not overwritten
        std::fs::write(dir.path().join("a.mp3"), b"other").unwrap();
        let undone = tag_journal::undo(app.path(), &second.undo_id.unwrap()).unwrap();
        assert_eq!((undone.updated, undone.failed), (2, 1), "{undone:?}");
        assert!(undone.first_error.unwrap().contains("a.mp3"));
        assert_eq!(names(dir.path()), ["New A.mp3", "a.mp3", "b.mp3", "c.mp3"]);
        assert_eq!(std::fs::read(dir.path().join("a.mp3")).unwrap(), b"other");
    }

    #[test]
    fn only_a_few_journals_are_kept() {
        let app = tempfile::tempdir().unwrap();
        for i in 0..tag_journal::KEEP + 3 {
            let mut journal = tag_journal::Journal::new("setCommon");
            journal.time_ms = i as u64;
            tag_journal::save(app.path(), &journal).unwrap();
        }
        let list = tag_journal::list(app.path());
        assert_eq!(list.len(), tag_journal::KEEP);
        assert_eq!(list[0].time_ms, tag_journal::KEEP as u64 + 2);
    }
}
