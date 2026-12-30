//! Windows notifications under the name and icon of Phazmo.

use std::path::Path;
use windows::core::{w, Result, HSTRING};
use windows::Data::Xml::Dom::XmlDocument;
use windows::Win32::System::Registry::{RegSetKeyValueW, HKEY_CURRENT_USER, REG_SZ};
use windows::UI::Notifications::{ToastNotification, ToastNotificationManager, ToastNotifier};

const APP_ID: &str = "com.phazmo.desktop";
const ICON_PNG: &[u8] = include_bytes!("../icons/128x128.png");
const IN_BACKGROUND: &str = r#"<toast><visual><binding template="ToastGeneric"><text>Running in the background</text><text>Minimized to the system tray. Right-click the tray icon to quit.</text></binding></visual></toast>"#;

/// Tell the user that the window went to the tray. Nothing happens when Windows shows no notifications.
pub fn show_running_in_background() {
    std::thread::spawn(|| {
        let icon = dirs::data_local_dir().unwrap_or_else(std::env::temp_dir).join("Phazmo").join("phazmo-toast-icon.png");
        if !icon.exists() {
            let _ = icon.parent().map(std::fs::create_dir_all);
            let _ = std::fs::write(&icon, ICON_PNG);
        }
        let show = || notifier(APP_ID, &icon)?.Show(&notification(IN_BACKGROUND)?);
        if let Err(e) = show() {
            crate::trace::event("toast_failed", serde_json::json!({ "error": e.to_string() }));
        }
    });
}

fn notification(xml: &str) -> Result<ToastNotification> {
    let content = XmlDocument::new()?;
    content.LoadXml(&HSTRING::from(xml))?;
    ToastNotification::CreateToastNotification(&content)
}

/// Windows takes the name and icon of a program without a Start menu shortcut from the registry.
fn notifier(app_id: &str, icon: &Path) -> Result<ToastNotifier> {
    let key = HSTRING::from(format!(r"Software\Classes\AppUserModelId\{app_id}"));
    let icon = HSTRING::from(icon);
    for (name, value) in [(w!("DisplayName"), &HSTRING::from("Phazmo")), (w!("IconUri"), &icon), (w!("IconBackgroundColor"), &HSTRING::from("0"))] {
        // The size counts the zero at the end
        let size = (value.len() as u32 + 1) * 2;
        unsafe { RegSetKeyValueW(HKEY_CURRENT_USER, &key, name, REG_SZ.0, Some(value.as_ptr() as _), size) }.ok()?;
    }
    ToastNotificationManager::CreateToastNotifierWithId(&HSTRING::from(app_id))
}

#[cfg(test)]
mod tests {
    use super::*;
    use windows::Win32::System::Registry::RegDeleteTreeW;

    /// Sends the notification without a popup and takes it back: `cargo test toast -- --ignored`.
    /// Uses a registry key of its own, deleted at the end.
    #[test]
    #[ignore]
    fn windows_accepts_the_notification() {
        const TEST_ID: &str = "com.phazmo.desktop.test";
        let id = HSTRING::from(TEST_ID);
        let send = || -> Result<u32> {
            let toast = notification(IN_BACKGROUND)?;
            toast.SetSuppressPopup(true)?;
            notifier(TEST_ID, Path::new(r"C:\icon.png"))?.Show(&toast)?;
            let history = ToastNotificationManager::History()?;
            // Windows takes it in the background
            let mut arrived = 0;
            for _ in 0..50 {
                arrived = history.GetHistoryWithId(&id).and_then(|all| all.Size()).unwrap_or(0);
                if arrived > 0 {
                    break;
                }
                std::thread::sleep(std::time::Duration::from_millis(100));
            }
            history.ClearWithId(&id)?;
            Ok(arrived)
        };
        let arrived = send();
        let _ = unsafe { RegDeleteTreeW(HKEY_CURRENT_USER, &HSTRING::from(format!(r"Software\Classes\AppUserModelId\{TEST_ID}"))) };
        assert_eq!(arrived.unwrap(), 1);
    }
}
