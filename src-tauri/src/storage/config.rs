use crate::models::AppConfig;
use crate::storage::json_file;
use std::path::PathBuf;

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
    let path = config_path();
    if let Some(content) = json_file::load(&path) {
        if let Some(mut cfg) = json_file::parse_or_back_up::<AppConfig>(&path, &content) {
            if !content.contains("onboardingCompleted") {
                cfg.onboarding_completed = true;
            }
            return cfg;
        }
    }
    AppConfig::default()
}

pub fn save_config(cfg: &AppConfig) -> Result<(), String> {
    json_file::save_atomic(&config_path(), cfg, true)
}
