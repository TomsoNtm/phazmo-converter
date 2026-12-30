//! Previous, Play/Pause and Next under the preview that Windows shows above the taskbar button.
//!
//! The page gets them as the same event as the media keys (`smtc.rs`). When Windows has no such buttons,
//! everything here does nothing.

use tauri::AppHandle;

/// Call it once, on the main thread, when the main window exists.
pub fn start(app: &AppHandle) {
    #[cfg(windows)]
    {
        use tauri::{Emitter, Manager};
        let Some(window) = app.get_webview_window("main").and_then(|w| w.hwnd().ok()) else { return };
        let app = app.clone();
        platform::start(window.0 as isize, move |button| drop(app.emit(crate::smtc::EVENT, button)));
    }
    #[cfg(not(windows))]
    let _ = app;
}

/// Changes the middle button to Pause or Play. Works from every thread.
pub fn set_playing(playing: bool) {
    #[cfg(windows)]
    platform::set_playing(playing);
    #[cfg(not(windows))]
    let _ = playing;
}

#[cfg(windows)]
mod platform {
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::OnceLock;
    use windows::core::{w, Result};
    use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
    use windows::Win32::System::Com::{CoCreateInstance, CLSCTX_INPROC_SERVER};
    use windows::Win32::System::Registry::{RegGetValueW, HKEY_CURRENT_USER, RRF_RT_REG_DWORD};
    use windows::Win32::UI::Shell::{
        DefSubclassProc, ITaskbarList3, RemoveWindowSubclass, SetWindowSubclass, TaskbarList, THBF_ENABLED, THBN_CLICKED,
        THB_FLAGS, THB_ICON, THB_TOOLTIP, THUMBBUTTON,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        CreateIcon, DestroyIcon, GetSystemMetrics, PostMessageW, RegisterWindowMessageW, HICON, SM_CXSMICON, WM_COMMAND, WM_NCDESTROY,
    };

    const SUBCLASS_ID: usize = 0x5048;
    const FIRST_BUTTON: u32 = 0x5048;

    static PLAYING: AtomicBool = AtomicBool::new(false);
    /// The window and the message that makes it draw the buttons again.
    static WINDOW: OnceLock<(isize, u32)> = OnceLock::new();

    #[derive(Clone, Copy)]
    pub(super) enum Shape {
        Previous,
        Play,
        Pause,
        Next,
    }

    struct Bar {
        list: ITaskbarList3,
        /// Sent by Windows for every new taskbar button: at the start, after the tray and after a restart of Explorer
        created: u32,
        refresh: u32,
        on_button: Box<dyn Fn(&'static str)>,
    }

    pub fn start(window: isize, on_button: impl Fn(&'static str) + 'static) {
        let hwnd = HWND(window as _);
        unsafe {
            let list: Result<ITaskbarList3> = CoCreateInstance(&TaskbarList, None, CLSCTX_INPROC_SERVER);
            let Some(list) = list.ok().filter(|list| list.HrInit().is_ok()) else { return };
            let (created, refresh) = (RegisterWindowMessageW(w!("TaskbarButtonCreated")), RegisterWindowMessageW(w!("PhazmoTaskbarRefresh")));
            if created == 0 || refresh == 0 {
                return;
            }
            let bar = Box::into_raw(Box::new(Bar { list, created, refresh, on_button: Box::new(on_button) }));
            if !SetWindowSubclass(hwnd, Some(window_proc), SUBCLASS_ID, bar as usize).as_bool() {
                drop(Box::from_raw(bar));
                return;
            }
            let _ = WINDOW.set((window, refresh));
            // The taskbar button may be there already. If not, its message comes later.
            (*bar).show(hwnd, true);
        }
    }

    pub fn set_playing(playing: bool) {
        if PLAYING.swap(playing, Ordering::Relaxed) != playing {
            if let Some((window, refresh)) = WINDOW.get() {
                let _ = unsafe { PostMessageW(Some(HWND(*window as _)), *refresh, WPARAM(0), LPARAM(0)) };
            }
        }
    }

    unsafe extern "system" fn window_proc(hwnd: HWND, msg: u32, wparam: WPARAM, lparam: LPARAM, _id: usize, data: usize) -> LRESULT {
        let bar = data as *mut Bar;
        if msg == WM_NCDESTROY {
            let _ = RemoveWindowSubclass(hwnd, Some(window_proc), SUBCLASS_ID);
            drop(Box::from_raw(bar));
            return DefSubclassProc(hwnd, msg, wparam, lparam);
        }
        let bar = &*bar;
        if msg == WM_COMMAND {
            if let Some(name) = button_name(wparam.0) {
                (bar.on_button)(name);
                return LRESULT(0);
            }
        } else if msg == bar.created || msg == bar.refresh {
            bar.show(hwnd, msg == bar.created);
        }
        DefSubclassProc(hwnd, msg, wparam, lparam)
    }

    /// The button behind a `WM_COMMAND`: its number in the low word, the kind of message in the high one.
    pub(super) fn button_name(wparam: usize) -> Option<&'static str> {
        if (wparam >> 16) & 0xffff != THBN_CLICKED as usize {
            return None;
        }
        // The page knows best whether it plays right now, so the middle button is a "toggle"
        let names = ["previous", "toggle", "next"];
        ((wparam & 0xffff) as u32).checked_sub(FIRST_BUTTON).and_then(|n| names.get(n as usize)).copied()
    }

    impl Bar {
        /// Any failure only leaves the preview without up-to-date buttons.
        fn show(&self, hwnd: HWND, is_new: bool) {
            let middle = if PLAYING.load(Ordering::Relaxed) { (Shape::Pause, "Pause") } else { (Shape::Play, "Play") };
            let color = if is_taskbar_light() { 0x20 } else { 0xff };
            let mut buttons = [THUMBBUTTON::default(); 3];
            for (n, (shape, tip)) in [(Shape::Previous, "Previous"), middle, (Shape::Next, "Next")].into_iter().enumerate() {
                let button = &mut buttons[n];
                button.dwMask = THB_ICON | THB_TOOLTIP | THB_FLAGS;
                button.dwFlags = THBF_ENABLED;
                button.iId = FIRST_BUTTON + n as u32;
                button.hIcon = make_icon(shape, color).unwrap_or_default();
                for (to, from) in button.szTip.iter_mut().zip(tip.encode_utf16()) {
                    *to = from;
                }
            }
            unsafe {
                // Buttons can be added only once to each taskbar button, after that they are changed.
                // Changing buttons that were never added reports no error, so that cannot be tried first.
                if !is_new || self.list.ThumbBarAddButtons(hwnd, &buttons).is_err() {
                    let _ = self.list.ThumbBarUpdateButtons(hwnd, &buttons);
                }
                // The taskbar has its own copies
                for button in buttons.iter().filter(|b| !b.hIcon.is_invalid()) {
                    let _ = DestroyIcon(button.hIcon);
                }
            }
        }
    }

    /// White symbols cannot be seen on the light taskbar of Windows 11.
    fn is_taskbar_light() -> bool {
        let key = w!(r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize");
        let (mut value, mut size) = (0u32, 4u32);
        let data = Some(&mut value as *mut u32 as *mut _);
        let read = unsafe { RegGetValueW(HKEY_CURRENT_USER, key, w!("SystemUsesLightTheme"), RRF_RT_REG_DWORD, None, data, Some(&mut size)) };
        read.is_ok() && value == 1
    }

    fn make_icon(shape: Shape, color: u8) -> Result<HICON> {
        // 16 px, or more on a scaled screen
        let side = unsafe { GetSystemMetrics(SM_CXSMICON) }.clamp(16, 64);
        let pixels = draw(shape, side as usize, color);
        let mask = vec![0u8; (side as usize).div_ceil(16) * 2 * side as usize]; // the pixels have their own transparency
        unsafe { CreateIcon(None, side, side, 1, 32, mask.as_ptr(), pixels.as_ptr()) }
    }

    /// One symbol as BGRA with smooth edges.
    pub(super) fn draw(shape: Shape, side: usize, color: u8) -> Vec<u8> {
        const SAMPLES: usize = 8;
        let mut pixels = Vec::with_capacity(side * side * 4);
        for y in 0..side {
            for x in 0..side {
                let at = |pixel: usize, sample: usize| (pixel as f32 + (sample as f32 + 0.5) / SAMPLES as f32) * 16.0 / side as f32;
                let inside = (0..SAMPLES * SAMPLES).filter(|n| is_inside(shape, at(x, n % SAMPLES), at(y, n / SAMPLES))).count();
                pixels.extend([color, color, color, (inside * 255 / (SAMPLES * SAMPLES)) as u8]);
            }
        }
        pixels
    }

    /// The symbols are drawn on a square of 16 by 16.
    fn is_inside(shape: Shape, x: f32, y: f32) -> bool {
        let bar = |left: f32, right: f32| (left..right).contains(&x) && (3.0..13.0).contains(&y);
        let triangle = |left: f32, right: f32| (left..right).contains(&x) && (y - 8.0).abs() <= 5.0 * (right - x) / (right - left);
        match shape {
            Shape::Play => triangle(4.0, 13.0),
            Shape::Pause => bar(4.0, 7.0) || bar(9.0, 12.0),
            Shape::Next => triangle(3.0, 11.0) || bar(11.0, 13.0),
            Shape::Previous => is_inside(Shape::Next, 16.0 - x, y),
        }
    }
}

#[cfg(all(test, windows))]
mod tests {
    use super::platform::{button_name, draw, Shape};

    #[test]
    fn only_clicks_on_the_buttons_are_taken() {
        let click = |id: usize| button_name((0x1800 << 16) | id);
        assert_eq!([0x5048, 0x5049, 0x504a].map(click), [Some("previous"), Some("toggle"), Some("next")]);
        assert_eq!([0, 0x5047, 0x504b].map(click), [None; 3]);
        assert_eq!(button_name(0x5049), None, "a menu command");
    }

    #[test]
    fn symbols_are_drawn() {
        let alpha = |shape, x: usize, y: usize| draw(shape, 16, 0xff)[(y * 16 + x) * 4 + 3];
        assert_eq!([5, 7, 10].map(|x| alpha(Shape::Pause, x, 8)), [255, 0, 255]);
        assert_eq!((alpha(Shape::Play, 4, 8), alpha(Shape::Play, 12, 3), alpha(Shape::Play, 0, 0)), (255, 0, 0));
        assert_eq!((alpha(Shape::Next, 12, 3), alpha(Shape::Previous, 3, 3)), (255, 255));
        assert_eq!(draw(Shape::Next, 24, 0xff).len(), 24 * 24 * 4);
    }
}
