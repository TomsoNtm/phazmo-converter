//! Temporary files that remove themselves.

use crate::downloader::workfiles::InUse;
use std::path::{Path, PathBuf};

pub fn temp_dir() -> PathBuf {
    std::env::temp_dir().join("sounddrop_tmp")
}

/// A temp or work file that is deleted when it goes out of scope, unless it was moved to its final place before.
/// Cleanup of old files leaves it alone.
pub struct TempFile(InUse);

impl TempFile {
    pub fn new(path: impl AsRef<Path>) -> Self {
        Self(InUse::new(path.as_ref()))
    }

    /// `<prefix>_<unique>.<ext>` in the temp folder, which is made when it is missing.
    pub fn in_temp_dir(prefix: &str, ext: &str) -> std::io::Result<Self> {
        let dir = temp_dir();
        std::fs::create_dir_all(&dir)?;
        Ok(Self::new(dir.join(format!("{prefix}_{}.{ext}", uuid::Uuid::new_v4()))))
    }

    pub fn path(&self) -> &Path {
        self.0.path()
    }

    /// Leave the file on the disk.
    pub fn keep(mut self) {
        self.0 = InUse::new(Path::new(""));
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_an_unfinished_file_is_removed() {
        let dir = tempfile::tempdir().unwrap();
        let (left, moved, kept) = (dir.path().join("a"), dir.path().join("b"), dir.path().join("c"));
        for path in [&left, &moved, &kept] {
            std::fs::write(path, b"x").unwrap();
        }
        drop(TempFile::new(left.clone()));
        let work = TempFile::new(moved.clone());
        std::fs::rename(work.path(), dir.path().join("song")).unwrap();
        drop(work);
        TempFile::new(kept.clone()).keep();
        assert!(!left.exists() && dir.path().join("song").exists() && kept.exists());
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn a_temp_file_is_deleted_even_when_it_is_still_open() {
        use std::os::windows::fs::OpenOptionsExt;
        let dir = tempfile::tempdir().unwrap();
        let (free, held) = (dir.path().join("a"), dir.path().join("b"));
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
}
