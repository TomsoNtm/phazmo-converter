use crate::models::{AppConfig, WatchedPlaylist};
use crate::storage::json_file::{self, Loaded};
use serde::{de::DeserializeOwned, Serialize};
use serde_json::{Map, Value};
use std::path::{Path, PathBuf};
use std::time::Duration;

const UNREAD_NOTICE: &str = "Your settings could not be read, probably because another program is using the file. Nothing was overwritten. Default settings are used and changes are not saved until you restart Phazmo.";
/// Right after an update an antivirus may hold the file for seconds.
const RELOAD_WAITS_MS: [u64; 5] = [0, 250, 750, 1500, 2500];

/// `PHAZMO_DATA_DIR` keeps test runs away from the user's own config and archive.
pub fn app_config_dir() -> PathBuf {
    if let Some(dir) = std::env::var_os("PHAZMO_DATA_DIR") {
        return PathBuf::from(dir);
    }
    dirs::config_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join("SoundDrop")
}

pub fn config_path() -> PathBuf {
    app_config_dir().join("config.json")
}

pub fn load_config() -> AppConfig {
    load_from(&config_path())
}

/// True while the defaults stand in for settings that could not be read.
pub fn is_config_unread() -> bool {
    json_file::is_unread(&config_path())
}

/// The user's settings, when they could not be read at the start and now can. Blocking, up to a few seconds.
pub fn reload_if_unread() -> Option<AppConfig> {
    reload_from(&config_path(), &RELOAD_WAITS_MS)
}

fn reload_from(path: &Path, waits_ms: &[u64]) -> Option<AppConfig> {
    if !json_file::is_unread(path) {
        return None;
    }
    for ms in waits_ms {
        std::thread::sleep(Duration::from_millis(*ms));
        if matches!(json_file::load(path), Loaded::Value(_)) {
            json_file::drop_notice(UNREAD_NOTICE);
            return Some(load_from(path));
        }
    }
    None
}

fn load_from(path: &Path) -> AppConfig {
    let saved = match json_file::load_json::<Map<String, Value>>(path) {
        Loaded::Value(saved) => saved,
        Loaded::Missing => return AppConfig::default(),
        Loaded::Broken(copy) => {
            json_file::add_notice(format!("The settings file was damaged, so default settings are used. The old file is kept as {copy}."));
            return AppConfig::default();
        }
        Loaded::Unread => {
            json_file::add_notice(UNREAD_NOTICE.into());
            // The setup screen is only for new users
            return AppConfig { onboarding_completed: true, ..AppConfig::default() };
        }
    };

    let (cfg, damaged) = from_saved(saved);
    if !damaged.is_empty() {
        let names = damaged.join(", ");
        match json_file::back_up(path).filter(|_| save_to(path, &cfg).is_ok()) {
            Some(copy) => json_file::add_notice(format!("Some settings were damaged and went back to default: {names}. The old file is kept as {copy}.")),
            None => json_file::add_notice(format!("Some settings were damaged and went back to default: {names}.")),
        }
    }
    cfg
}

/// Every setting is read on its own, so a damaged one never resets the others.
/// Returns the names of damaged settings too; missing ones just get their default.
fn from_saved(mut saved: Map<String, Value>) -> (AppConfig, Vec<String>) {
    let is_new_file = saved.contains_key("onboardingCompleted");
    let playlists = saved.remove("watchedPlaylists");
    let (mut cfg, mut damaged) = merge_fields(AppConfig::default(), saved);
    if !is_new_file || damaged.iter().any(|name| name == "onboarding completed") {
        cfg.onboarding_completed = true;
    }

    match playlists {
        None => {}
        Some(Value::Array(items)) => {
            for item in items {
                let empty = WatchedPlaylist {
                    url: String::new(),
                    title: String::new(),
                    format: cfg.format.clone(),
                    quality: cfg.quality.clone(),
                    last_synced_ms: 0,
                    folder_name: None,
                };
                let Value::Object(fields) = item else {
                    damaged.push("a watched playlist".into());
                    continue;
                };
                let (mut playlist, bad) = merge_fields(empty, fields);
                if !bad.is_empty() || playlist.url.is_empty() {
                    damaged.push("a watched playlist".into());
                }
                if playlist.title.is_empty() {
                    playlist.title = playlist.url.clone();
                }
                if !playlist.url.is_empty() {
                    cfg.watched_playlists.push(playlist);
                }
            }
        }
        Some(_) => damaged.push("watched playlists".into()),
    }
    (cfg, damaged)
}

fn merge_fields<T: Serialize + DeserializeOwned + Clone>(defaults: T, saved: Map<String, Value>) -> (T, Vec<String>) {
    let Ok(Value::Object(mut fields)) = serde_json::to_value(&defaults) else {
        return (defaults, Vec::new());
    };
    let mut result = defaults;
    let mut damaged = Vec::new();
    for (name, value) in saved {
        let Some(default) = fields.get(&name).cloned() else { continue };
        fields.insert(name.clone(), value);
        match serde_json::from_value(Value::Object(fields.clone())) {
            Ok(merged) => result = merged,
            Err(_) => {
                damaged.push(words(&name));
                fields.insert(name, default);
            }
        }
    }
    (result, damaged)
}

/// "filenameTemplate" -> "filename template"
fn words(name: &str) -> String {
    name.chars().fold(String::new(), |mut out, c| {
        if c.is_uppercase() {
            out.push(' ');
        }
        out.extend(c.to_lowercase());
        out
    })
}

/// Settings that could not be read at start are not saved: the user was told, and the app must keep working.
pub fn save_config(cfg: &AppConfig) -> Result<(), String> {
    let path = config_path();
    if json_file::is_unread(&path) {
        return Ok(());
    }
    save_to(&path, cfg)
}

fn save_to(path: &Path, cfg: &AppConfig) -> Result<(), String> {
    json_file::save_atomic(path, cfg, true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{AudioFormat, AudioQuality};
    use serde_json::json;

    fn users_config() -> Value {
        json!({
            "outputDir": "D:\\Muzyka", "format": "flac", "quality": "320", "embedArtwork": false,
            "embedMetadata": true, "smartArtistSplit": true, "skipDuplicates": true,
            "createPlaylistSubfolder": false, "concurrency": 5, "oauthToken": "", "cachedClientId": null,
            "onboardingCompleted": true, "filenameTemplate": "{artist} - {title}",
            "watchedPlaylists": [
                { "url": "https://a", "title": "A", "format": "mp3", "quality": "best", "lastSyncedMs": 5 },
                { "url": "https://b", "title": "B", "format": "mp3", "quality": "best", "lastSyncedMs": 6 },
            ],
        })
    }

    fn load_value(dir: &Path, value: &Value) -> AppConfig {
        let path = dir.join("config.json");
        std::fs::write(&path, value.to_string()).unwrap();
        load_from(&path)
    }

    fn files(dir: &Path) -> usize {
        std::fs::read_dir(dir).unwrap().count()
    }

    #[test]
    fn test_missing_field_keeps_every_other_setting() {
        let dir = tempfile::tempdir().unwrap();
        for name in ["outputDir", "format", "concurrency", "cachedClientId", "filenameTemplate"] {
            let mut value = users_config();
            value.as_object_mut().unwrap().remove(name);
            let cfg = load_value(dir.path(), &value);
            assert_eq!(cfg.watched_playlists.len(), 2, "without {name}");
            assert!(!cfg.embed_artwork && cfg.onboarding_completed);
            assert_eq!(cfg.quality, AudioQuality::Kbps320);
        }
        assert_eq!(files(dir.path()), 1, "nothing was damaged, so nothing is copied");
    }

    #[test]
    fn test_null_and_unknown_values_reset_only_themselves() {
        let dir = tempfile::tempdir().unwrap();
        let mut value = users_config();
        value["format"] = json!("alac");
        value["concurrency"] = Value::Null;
        value["skipDuplicates"] = json!("yes");
        value["watchedPlaylists"][0]["format"] = json!("alac");
        value["watchedPlaylists"][1].as_object_mut().unwrap().remove("lastSyncedMs");
        let cfg = load_value(dir.path(), &value);

        assert_eq!((cfg.format, cfg.concurrency, cfg.skip_duplicates), (AudioFormat::M4a, 3, true));
        assert_eq!((cfg.output_dir.as_str(), cfg.filename_template.as_str()), ("D:\\Muzyka", "{artist} - {title}"));
        let urls: Vec<_> = cfg.watched_playlists.iter().map(|w| w.url.as_str()).collect();
        assert_eq!(urls, ["https://a", "https://b"]);

        // The damaged version is kept, and the repaired one no longer needs a repair
        assert_eq!(files(dir.path()), 2);
        load_from(&dir.path().join("config.json"));
        assert_eq!(files(dir.path()), 2);
    }

    #[test]
    fn test_unreadable_playlist_list_does_not_reset_settings() {
        let mut value = users_config();
        value["watchedPlaylists"] = json!([7, { "title": "no link" }, { "url": "https://c" }]);
        let (cfg, damaged) = from_saved(value.as_object().unwrap().clone());
        assert_eq!(damaged.len(), 2);
        assert_eq!(cfg.watched_playlists.len(), 1);
        assert_eq!(cfg.watched_playlists[0].format, AudioFormat::Flac);
    }

    #[test]
    fn test_broken_json_is_kept_and_new_user_gets_defaults() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("config.json");
        assert!(!load_from(&path).onboarding_completed);
        std::fs::write(&path, "{\"outputDir\": \"D:").unwrap();
        load_from(&path);
        assert!(!path.exists());
        assert_eq!(files(dir.path()), 1);
    }

    #[cfg(windows)]
    #[test]
    fn test_locked_config_survives_saving() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("config.json");
        let text = users_config().to_string();
        std::fs::write(&path, &text).unwrap();

        let lock = json_file::lock_for_test(&path);
        let cfg = load_from(&path);
        assert!(cfg.onboarding_completed, "the setup screen is not shown again");
        assert!(reload_from(&path, &[0]).is_none());
        drop(lock);
        assert!(save_to(&path, &cfg).is_err());
        assert_eq!(std::fs::read_to_string(&path).unwrap(), text);

        // Free again: the user's settings come back without a restart
        let cfg = reload_from(&path, &[0]).unwrap();
        assert_eq!((cfg.output_dir.as_str(), cfg.watched_playlists.len()), ("D:\\Muzyka", 2));
        assert!(reload_from(&path, &[0]).is_none() && save_to(&path, &cfg).is_ok());
    }

    #[test]
    fn test_watched_playlist_folder_is_optional_and_kept() {
        let dir = tempfile::tempdir().unwrap();
        let mut value = users_config();
        value["watchedPlaylists"][1]["folderName"] = json!("Hardbass");
        value["watchedPlaylists"][0]["title"] = json!("A: 🔥");
        let cfg = load_value(dir.path(), &value);
        assert_eq!(files(dir.path()), 1, "an older file is not damaged");
        let folders: Vec<_> = cfg.watched_playlists.iter().map(|w| w.folder()).collect();
        assert_eq!(folders, ["A_ 🔥", "Hardbass"]);
        assert!(!cfg.write_playlist_m3u8);

        let path = dir.path().join("config.json");
        save_to(&path, &cfg).unwrap();
        assert_eq!(load_from(&path).watched_playlists[1].folder_name.as_deref(), Some("Hardbass"));
    }
}
