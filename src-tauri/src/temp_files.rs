//! Temporary files that remove themselves.

use crate::downloader::workfiles::InUse;
use std::path::{Path, PathBuf};

pub fn temp_dir() -> PathBuf {
    std::env::temp_dir().join("sounddrop_tmp")
}

/// A file that is deleted when it goes out of scope, unless it was moved to its final place before.
/// Cleanup of old files leaves it alone.
pub struct TempFile {
    path: PathBuf,
    _in_use: InUse,
}

impl TempFile {
    pub fn new(path: PathBuf) -> Self {
        Self { _in_use: InUse::new(&path), path }
    }

    /// `<prefix>_<unique>.<ext>` in the temp folder, which is made when it is missing.
    pub fn in_temp_dir(prefix: &str, ext: &str) -> std::io::Result<Self> {
        let dir = temp_dir();
        std::fs::create_dir_all(&dir)?;
        Ok(Self::new(dir.join(format!("{prefix}_{}.{ext}", uuid::Uuid::new_v4()))))
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    /// Leave the file on the disk.
    pub fn keep(mut self) {
        self.path = PathBuf::new();
    }
}

impl Drop for TempFile {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.path);
    }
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
}
