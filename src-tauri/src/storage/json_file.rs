use serde::de::DeserializeOwned;
use serde::Serialize;
use std::path::Path;

pub fn load(path: &Path) -> Option<String> {
    std::fs::read(path)
        .ok()
        .map(|bytes| String::from_utf8_lossy(&bytes).into_owned())
}

/// Parse JSON read from `path`. Damaged content is copied to `<name>.corrupt-<timestamp>.json`
/// so the defaults saved later never destroy the user's data.
pub fn parse_or_back_up<T: DeserializeOwned>(path: &Path, content: &str) -> Option<T> {
    match serde_json::from_str::<T>(content) {
        Ok(value) => Some(value),
        Err(_) => {
            let stamp = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_secs())
                .unwrap_or(0);
            let _ = std::fs::copy(path, path.with_extension(format!("corrupt-{}.json", stamp)));
            None
        }
    }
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

pub fn write_atomic(path: &Path, text: &str) -> Result<(), String> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let tmp = path.with_extension(format!("{}.tmp", uuid::Uuid::new_v4()));
    std::fs::write(&tmp, text)
        .and_then(|_| std::fs::rename(&tmp, path))
        .map_err(|e| {
            let _ = std::fs::remove_file(&tmp);
            e.to_string()
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_corrupt_file_is_backed_up_before_defaults_replace_it() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("archive.json");
        std::fs::write(&path, "{\"broken\": ").unwrap();

        let content = load(&path).unwrap();
        assert!(parse_or_back_up::<Vec<u64>>(&path, &content).is_none());
        save_atomic(&path, &vec![1u64], false).unwrap();

        assert_eq!(std::fs::read_to_string(&path).unwrap(), "[1]");
        let files: Vec<_> = std::fs::read_dir(dir.path()).unwrap().flatten().map(|e| e.path()).collect();
        assert_eq!(files.len(), 2, "no temp leftovers: {:?}", files);
        let backup = files.iter().find(|p| **p != path).unwrap();
        assert_eq!(std::fs::read_to_string(backup).unwrap(), "{\"broken\": ");
    }
}
