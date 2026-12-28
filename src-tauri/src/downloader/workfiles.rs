//! Unfinished files: they carry a work name until they are complete, and cleanup never touches one in use.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

/// Every unfinished file next to the user's music starts with this; the Library hides such files.
pub const WORK_PREFIX: &str = ".sounddrop_";

/// How many users each protected file has: the parts of one set are cut from the same file at once.
static IN_USE: Mutex<Option<HashMap<PathBuf, usize>>> = Mutex::new(None);

/// Protects a temp or work file from cleanup for as long as it lives.
pub struct InUse(PathBuf);

impl InUse {
    pub fn new(path: &Path) -> Self {
        *IN_USE.lock().unwrap_or_else(|e| e.into_inner()).get_or_insert_default().entry(path.to_path_buf()).or_default() += 1;
        Self(path.to_path_buf())
    }

    pub fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for InUse {
    fn drop(&mut self) {
        if let Some(files) = IN_USE.lock().unwrap_or_else(|e| e.into_inner()).as_mut() {
            if let Some(users) = files.get_mut(&self.0) {
                *users -= 1;
                if *users == 0 {
                    files.remove(&self.0);
                }
            }
        }
    }
}

/// A temp or work file that is deleted when this is dropped, unless `publish` gave it a final name.
pub struct TempFile(InUse);

impl TempFile {
    pub fn new(path: &Path) -> Self {
        Self(InUse::new(path))
    }

    pub fn path(&self) -> &Path {
        self.0.path()
    }
}

impl Drop for TempFile {
    fn drop(&mut self) {
        if is_gone(self.path()) {
            return;
        }
        // An FFmpeg that was just stopped holds its files for a moment longer
        let path = self.path().to_path_buf();
        std::thread::spawn(move || {
            (0..20).any(|_| {
                std::thread::sleep(std::time::Duration::from_millis(100));
                is_gone(&path)
            })
        });
    }
}

fn is_gone(path: &Path) -> bool {
    std::fs::remove_file(path).map_or_else(|e| e.kind() == std::io::ErrorKind::NotFound, |_| true)
}

pub fn is_in_use(path: &Path) -> bool {
    IN_USE.lock().unwrap_or_else(|e| e.into_inner()).as_ref().is_some_and(|files| files.contains_key(path))
}

pub fn work_path(dir: &Path, ext: &str) -> PathBuf {
    dir.join(format!("{}dl_{}.{}", WORK_PREFIX, uuid::Uuid::new_v4(), ext))
}

/// Delete work files left by a crash or power cut. Phazmo runs once, so all others are ours and unused.
pub fn remove_leftovers(dir: &Path) {
    let Ok(rd) = std::fs::read_dir(dir) else { return };
    for entry in rd.flatten() {
        let path = entry.path();
        let ours = entry.file_name().to_string_lossy().starts_with(WORK_PREFIX);
        if ours && entry.file_type().is_ok_and(|t| t.is_file()) && !is_in_use(&path) {
            let _ = std::fs::remove_file(path);
        }
    }
}

/// Give a finished work file its final name. An antivirus may hold a new file for a moment.
pub async fn publish(work: &Path, target: &Path) -> std::io::Result<()> {
    let mut attempt = 0;
    loop {
        match tokio::fs::rename(work, target).await {
            Err(_) if attempt < 5 && work.exists() => {
                attempt += 1;
                tokio::time::sleep(std::time::Duration::from_millis(200 * attempt)).await;
            }
            res => return res,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn leftovers_are_removed_but_files_in_use_stay() {
        let dir = tempfile::tempdir().unwrap();
        let (old, active, song) = (work_path(dir.path(), "mp3"), work_path(dir.path(), "mp3"), dir.path().join("a.mp3"));
        for p in [&old, &active, &song] {
            std::fs::write(p, b"x").unwrap();
        }
        let guard = InUse::new(&active);
        drop(InUse::new(&active)); // another user of the same file is done
        remove_leftovers(dir.path());
        assert!(!old.exists() && active.exists() && song.exists());
        drop(guard);
        remove_leftovers(dir.path());
        assert!(!active.exists() && song.exists());
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn a_temp_file_is_deleted_even_when_it_is_still_open() {
        use std::os::windows::fs::OpenOptionsExt;
        let dir = tempfile::tempdir().unwrap();
        let (free, held) = (work_path(dir.path(), "mp3"), work_path(dir.path(), "mp3"));
        std::fs::write(&free, b"x").unwrap();
        drop(TempFile::new(&free));
        assert!(!free.exists());
        let open = std::fs::OpenOptions::new().write(true).create(true).truncate(true).share_mode(0).open(&held).unwrap();
        drop(TempFile::new(&held));
        assert!(held.exists());
        drop(open);
        std::thread::sleep(std::time::Duration::from_millis(500));
        assert!(!held.exists());
    }

    #[tokio::test]
    async fn interrupted_conversion_leaves_the_old_song_alone() {
        let dir = tempfile::tempdir().unwrap();
        let (work, song) = (work_path(dir.path(), "mp3"), dir.path().join("a.mp3"));
        std::fs::write(&song, b"old").unwrap();
        assert!(publish(&work, &song).await.is_err(), "the work file was never finished");
        assert_eq!(std::fs::read(&song).unwrap(), b"old");
        std::fs::write(&work, b"new").unwrap();
        publish(&work, &song).await.unwrap();
        assert_eq!(std::fs::read(&song).unwrap(), b"new");
    }
}
