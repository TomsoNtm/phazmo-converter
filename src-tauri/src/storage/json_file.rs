use serde::de::DeserializeOwned;
use serde::Serialize;
use std::collections::BTreeSet;
use std::io::{ErrorKind, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

/// Waits between attempts, for files held by an antivirus or a backup program.
const READ_WAITS_MS: [u64; 5] = [50, 100, 200, 400, 700];
const WRITE_WAITS_MS: [u64; 4] = [50, 100, 200, 400];

/// Files that exist but could not be read. Nothing may replace them, or their content would be lost.
static UNREAD: Mutex<BTreeSet<PathBuf>> = Mutex::new(BTreeSet::new());
/// Problems with the user's own files, shown when the window opens.
static NOTICES: Mutex<Vec<String>> = Mutex::new(Vec::new());

pub enum Loaded<T> {
    Value(T),
    Missing,
    /// Damaged. The file now has the name inside, so a new one can be written.
    Broken(String),
    /// Exists but cannot be read, and stays protected from saving until a later read works.
    Unread,
}

impl<T> Loaded<T> {
    pub fn value(self) -> Option<T> {
        match self {
            Self::Value(v) => Some(v),
            _ => None,
        }
    }
}

pub fn is_unread(path: &Path) -> bool {
    UNREAD.lock().unwrap_or_else(|e| e.into_inner()).contains(path)
}

pub fn set_unread(path: &Path, unread: bool) {
    let mut set = UNREAD.lock().unwrap_or_else(|e| e.into_inner());
    if unread {
        set.insert(path.to_path_buf());
    } else {
        set.remove(path);
    }
}

pub fn add_notice(text: String) {
    NOTICES.lock().unwrap_or_else(|e| e.into_inner()).push(text);
}

/// The problem went away by itself.
pub fn drop_notice(text: &str) {
    NOTICES.lock().unwrap_or_else(|e| e.into_inner()).retain(|notice| notice != text);
}

pub fn notices() -> Vec<String> {
    NOTICES.lock().unwrap_or_else(|e| e.into_inner()).clone()
}

/// Read a file, waiting a moment if another program holds it. A file already known to be locked gets one attempt.
pub fn load(path: &Path) -> Loaded<String> {
    let mut waits = READ_WAITS_MS.iter().skip(if is_unread(path) { READ_WAITS_MS.len() } else { 0 });
    let bytes = loop {
        match std::fs::read(path) {
            Ok(bytes) => break bytes,
            Err(e) if e.kind() == ErrorKind::NotFound => {
                set_unread(path, false);
                return Loaded::Missing;
            }
            Err(_) => match waits.next() {
                Some(ms) => std::thread::sleep(Duration::from_millis(*ms)),
                None => {
                    set_unread(path, true);
                    return Loaded::Unread;
                }
            },
        }
    };
    set_unread(path, false);
    let text = String::from_utf8_lossy(&bytes);
    Loaded::Value(text.strip_prefix('\u{feff}').unwrap_or(&text).to_string())
}

/// Read and parse a file. Damaged content is moved to `<name>.corrupt-<timestamp>.json`.
pub fn load_json<T: DeserializeOwned>(path: &Path) -> Loaded<T> {
    let text = match load(path) {
        Loaded::Value(text) => text,
        Loaded::Missing => return Loaded::Missing,
        Loaded::Broken(name) => return Loaded::Broken(name),
        Loaded::Unread => return Loaded::Unread,
    };
    match serde_json::from_str(&text) {
        Ok(value) => Loaded::Value(value),
        Err(_) => {
            let backup = backup_path(path);
            if std::fs::rename(path, &backup).is_ok() {
                Loaded::Broken(file_name(&backup))
            } else {
                back_up(path).map_or(Loaded::Unread, Loaded::Broken)
            }
        }
    }
}

/// Copy a partly damaged file before its repaired version replaces it. Returns the name of the copy.
/// Without a copy the file stays protected.
pub fn back_up(path: &Path) -> Option<String> {
    let backup = backup_path(path);
    let copied = std::fs::copy(path, &backup).is_ok();
    set_unread(path, !copied);
    copied.then(|| file_name(&backup))
}

fn backup_path(path: &Path) -> PathBuf {
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    path.with_extension(format!("corrupt-{}.json", stamp))
}

fn file_name(path: &Path) -> String {
    path.file_name().unwrap_or_default().to_string_lossy().into_owned()
}

/// Write JSON through a temp file + rename so a crash never leaves a half-written file.
pub fn save_atomic<T: Serialize>(path: &Path, value: &T, pretty: bool) -> Result<(), String> {
    let json = if pretty {
        serde_json::to_string_pretty(value)
    } else {
        serde_json::to_string(value)
    }
    .map_err(|e| e.to_string())?;
    write_atomic(path, &json)
}

/// Replace a file at once: it always has the whole old or the whole new content.
pub fn write_atomic(path: &Path, content: impl AsRef<[u8]>) -> Result<(), String> {
    if is_unread(path) {
        return Err(format!("{} could not be read, so it was not replaced", file_name(path)));
    }
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let tmp = path.with_extension(format!("{}.tmp", uuid::Uuid::new_v4()));
    // On the disk before it gets its name, or a power cut could leave an empty file under that name
    std::fs::File::create(&tmp)
        .and_then(|mut file| file.write_all(content.as_ref()).and_then(|_| file.sync_all()))
        .and_then(|_| {
            let mut waits = WRITE_WAITS_MS.iter();
            loop {
                match (std::fs::rename(&tmp, path), waits.next()) {
                    (Err(_), Some(ms)) => std::thread::sleep(Duration::from_millis(*ms)),
                    (res, _) => return res,
                }
            }
        })
        .map_err(|e| {
            let _ = std::fs::remove_file(&tmp);
            e.to_string()
        })
}

/// Opens a file the way a program that shares it with nobody does.
#[cfg(all(test, windows))]
pub fn lock_for_test(path: &Path) -> std::fs::File {
    use std::os::windows::fs::OpenOptionsExt;
    std::fs::OpenOptions::new().read(true).share_mode(0).open(path).unwrap()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_corrupt_file_is_kept_before_defaults_replace_it() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("archive.json");
        std::fs::write(&path, "{\"broken\": ").unwrap();

        let Loaded::Broken(name) = load_json::<Vec<u64>>(&path) else { panic!("must be broken") };
        assert!(!path.exists());
        save_atomic(&path, &vec![1u64], false).unwrap();

        assert_eq!(std::fs::read_to_string(&path).unwrap(), "[1]");
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 2, "no temp leftovers");
        assert_eq!(std::fs::read_to_string(dir.path().join(name)).unwrap(), "{\"broken\": ");
    }

    #[cfg(windows)]
    #[test]
    fn test_locked_file_is_never_replaced() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("archive.json");
        std::fs::write(&path, "[1,2,3]").unwrap();

        let lock = lock_for_test(&path);
        assert!(matches!(load_json::<Vec<u64>>(&path), Loaded::Unread));
        assert!(save_atomic(&path, &Vec::<u64>::new(), false).is_err());
        drop(lock);
        // Free again, but its content is still not known here
        assert!(save_atomic(&path, &Vec::<u64>::new(), false).is_err());
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "[1,2,3]");
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1);

        assert_eq!(load_json::<Vec<u64>>(&path).value(), Some(vec![1, 2, 3]));
        save_atomic(&path, &vec![4u64], false).unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "[4]");
    }

    #[cfg(windows)]
    #[test]
    fn test_short_lock_is_waited_out() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("config.json");
        std::fs::write(&path, "[7]").unwrap();
        for save in [false, true] {
            let lock = lock_for_test(&path);
            let release = std::thread::spawn(move || {
                std::thread::sleep(Duration::from_millis(200));
                drop(lock);
            });
            if save {
                save_atomic(&path, &vec![8u64], false).unwrap();
            } else {
                assert_eq!(load_json::<Vec<u64>>(&path).value(), Some(vec![7]));
            }
            release.join().unwrap();
        }
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "[8]");
    }
}
