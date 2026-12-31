//! Media keys and the media panel of Windows (System Media Transport Controls).
//!
//! The commands only queue messages. One thread keeps their order and does the slow work, such as
//! reading covers. When Windows has no media controls, everything here does nothing.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{channel, Receiver, Sender};
use std::sync::OnceLock;
use tauri::{AppHandle, Emitter, Manager};

/// Event with one of "play", "pause", "next", "previous" and "stop". Windows itself turns the
/// Play/Pause key into "play" or "pause"; the page should also accept "toggle".
pub(crate) const EVENT: &str = "smtc-control";

struct Metadata {
    title: String,
    artist: String,
    album: String,
    cover_path: Option<String>,
    duration_sec: f64,
}

enum Message {
    Metadata(Metadata),
    Playback { is_playing: bool, position_sec: Option<f64> },
    Clear,
}

static PLAYING: AtomicBool = AtomicBool::new(false);
/// As the page said last.
pub(crate) fn is_playing() -> bool {
    PLAYING.load(Ordering::Relaxed)
}

static WORKER: OnceLock<Sender<Message>> = OnceLock::new();

/// Call it once, when the main window exists.
pub fn start(app: &AppHandle) {
    #[cfg(windows)]
    let window = app.get_webview_window("main").and_then(|w| w.hwnd().ok()).map(|h| h.0 as isize);
    #[cfg(not(windows))]
    let window = app.get_webview_window("main").and(None);
    let app = app.clone();
    let (sender, messages) = channel();
    let work = move || run(messages, window, move |button| drop(app.emit(EVENT, button)));
    if std::thread::Builder::new().name("smtc".into()).spawn(work).is_ok() {
        let _ = WORKER.set(sender);
    }
}

fn send(message: Message) {
    if let Some(worker) = WORKER.get() {
        let _ = worker.send(message);
    }
}

/// Show a song in the media panel, at its beginning. `cover_path` is a song with a cover or a picture file.
#[tauri::command]
pub fn smtc_set_metadata(
    title: String,
    artist: String,
    album: Option<String>,
    cover_path: Option<String>,
    duration_sec: Option<f64>,
) -> Result<(), String> {
    let album = album.unwrap_or_default();
    send(Message::Metadata(Metadata { title, artist, album, cover_path, duration_sec: seconds(duration_sec) }));
    Ok(())
}

/// Without `position_sec` the position in the panel stays as it is.
#[tauri::command]
pub fn smtc_set_playback(is_playing: bool, position_sec: Option<f64>) -> Result<(), String> {
    PLAYING.store(is_playing, Ordering::Relaxed);
    crate::taskbar::set_playing(is_playing);
    send(Message::Playback { is_playing, position_sec });
    Ok(())
}

/// Take Phazmo out of the media panel until the next `smtc_set_metadata`.
#[tauri::command]
pub fn smtc_clear() -> Result<(), String> {
    PLAYING.store(false, Ordering::Relaxed);
    crate::taskbar::set_playing(false);
    send(Message::Clear);
    Ok(())
}

/// The length of a stream can be unknown or infinite in the page.
fn seconds(value: Option<f64>) -> f64 {
    value.filter(|s| s.is_finite()).unwrap_or(0.0).clamp(0.0, 1e7)
}

fn run(messages: Receiver<Message>, window: Option<isize>, on_button: impl Fn(&'static str) + Send + Sync + 'static) {
    let mut on_button = Some(on_button);
    let mut controls = None;
    let (mut is_shown, mut playing, mut position, mut duration) = (false, false, None, 0.0);
    while let Ok(first) = messages.recv() {
        let waiting: Vec<_> = std::iter::once(first).chain(messages.try_iter()).collect();
        let newest = newest_song(&waiting);
        for (n, message) in waiting.into_iter().enumerate() {
            // Windows is asked at the first song, and only once
            if let (Message::Metadata(_), Some(window)) = (&message, window) {
                if let Some(on_button) = on_button.take() {
                    match platform::Controls::connect(window, on_button) {
                        Ok(connected) => controls = Some(connected),
                        Err(e) => crate::trace::event("smtc_unavailable", serde_json::json!({ "error": e.to_string() })),
                    }
                }
            }
            let panel = controls.as_ref().filter(|_| n >= newest);
            // Remembered also before the first song. A call that fails only leaves the panel out of date.
            match message {
                Message::Metadata(song) => {
                    (is_shown, duration) = (true, song.duration_sec);
                    let start = seconds(position.take());
                    if let Some(panel) = panel {
                        let _ = panel.show(&song);
                        let _ = panel.set_position(start, duration);
                        let _ = panel.set_playing(playing);
                    }
                }
                Message::Playback { is_playing, position_sec } => {
                    playing = is_playing;
                    if !is_shown {
                        position = position_sec; // for the song that comes next
                    } else if let Some(panel) = panel {
                        if position_sec.is_some() {
                            let _ = panel.set_position(seconds(position_sec), duration);
                        }
                        let _ = panel.set_playing(playing);
                    }
                }
                Message::Clear => {
                    (is_shown, playing, position) = (false, false, None);
                    if let Some(panel) = panel {
                        let _ = panel.clear();
                    }
                }
            }
        }
    }
}

/// Reading a cover takes a moment. Songs skipped in the meantime are only remembered, not shown: the panel
/// changes from this message on.
fn newest_song(waiting: &[Message]) -> usize {
    waiting.iter().rposition(|m| !matches!(m, Message::Playback { .. })).unwrap_or(0)
}

#[cfg(windows)]
mod platform {
    use super::Metadata;
    use crate::downloader::metadata::read_cover_thumbnail;
    use std::path::Path;
    use windows::core::{factory, Result, HSTRING};
    use windows::Foundation::{TimeSpan, TypedEventHandler};
    use windows::Media::{
        MediaPlaybackStatus, MediaPlaybackType, SystemMediaTransportControls, SystemMediaTransportControlsButton as Button,
        SystemMediaTransportControlsButtonPressedEventArgs as Pressed, SystemMediaTransportControlsTimelineProperties,
    };
    use windows::Storage::Streams::{DataWriter, InMemoryRandomAccessStream, RandomAccessStreamReference};
    use windows::Win32::Foundation::HWND;
    use windows::Win32::System::Com::{CoInitializeEx, COINIT_MULTITHREADED};
    use windows::Win32::System::WinRT::ISystemMediaTransportControlsInterop;

    const COVER_SIDE: u32 = 512;

    pub struct Controls(SystemMediaTransportControls);

    impl Controls {
        /// The calling thread must be the one that uses the controls.
        pub fn connect(window: isize, on_button: impl Fn(&'static str) + Send + Sync + 'static) -> Result<Self> {
            let controls: SystemMediaTransportControls = unsafe {
                let _ = CoInitializeEx(None, COINIT_MULTITHREADED); // the calls below report any problem
                factory::<SystemMediaTransportControls, ISystemMediaTransportControlsInterop>()?.GetForWindow(HWND(window as _))?
            };
            controls.SetIsPlayEnabled(true)?;
            controls.SetIsPauseEnabled(true)?;
            controls.SetIsStopEnabled(true)?;
            controls.SetIsNextEnabled(true)?;
            controls.SetIsPreviousEnabled(true)?;
            controls.ButtonPressed(&TypedEventHandler::<_, Pressed>::new(move |_, pressed| {
                if let Some(name) = pressed.as_ref().and_then(|p| p.Button().ok()).and_then(button_name) {
                    on_button(name);
                }
                Ok(())
            }))?;
            Ok(Self(controls))
        }

        pub fn show(&self, song: &Metadata) -> Result<()> {
            let panel = self.0.DisplayUpdater()?;
            panel.ClearAll()?;
            panel.SetType(MediaPlaybackType::Music)?;
            let text = panel.MusicProperties()?;
            text.SetTitle(&HSTRING::from(&song.title))?;
            text.SetArtist(&HSTRING::from(&song.artist))?;
            text.SetAlbumTitle(&HSTRING::from(&song.album))?;
            // The song is shown without a cover when that fails
            if let Some(cover) = song.cover_path.as_deref().and_then(cover_jpeg).and_then(|jpeg| in_memory(&jpeg).ok()) {
                let _ = panel.SetThumbnail(&cover);
            }
            self.0.SetIsEnabled(true)?;
            panel.Update()
        }

        pub fn set_playing(&self, playing: bool) -> Result<()> {
            self.0.SetPlaybackStatus(if playing { MediaPlaybackStatus::Playing } else { MediaPlaybackStatus::Paused })
        }

        pub fn set_position(&self, position: f64, duration: f64) -> Result<()> {
            let time = |seconds: f64| TimeSpan { Duration: (seconds * 1e7) as i64 };
            let timeline = SystemMediaTransportControlsTimelineProperties::new()?;
            timeline.SetStartTime(time(0.0))?;
            timeline.SetMinSeekTime(time(0.0))?;
            timeline.SetEndTime(time(duration))?;
            timeline.SetMaxSeekTime(time(duration))?;
            timeline.SetPosition(time(position.min(duration)))?;
            self.0.UpdateTimelineProperties(&timeline)
        }

        pub fn clear(&self) -> Result<()> {
            let panel = self.0.DisplayUpdater()?;
            panel.ClearAll()?;
            panel.Update()?;
            self.0.SetPlaybackStatus(MediaPlaybackStatus::Closed)?;
            self.0.SetIsEnabled(false)
        }
    }

    pub(super) fn button_name(button: Button) -> Option<&'static str> {
        Some(match button {
            Button::Play => "play",
            Button::Pause => "pause",
            Button::Stop => "stop",
            Button::Next => "next",
            Button::Previous => "previous",
            _ => return None,
        })
    }

    fn cover_jpeg(path: &str) -> Option<Vec<u8>> {
        let path = Path::new(path);
        let read = || {
            if !crate::IMAGE_EXTS.contains(&crate::path_ext_lower(path).as_str()) {
                return read_cover_thumbnail(path, COVER_SIDE, 85);
            }
            let mut jpeg = Vec::new();
            let picture = image::open(path).ok()?.thumbnail(COVER_SIDE, COVER_SIDE).to_rgb8();
            image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpeg, 85).encode_image(&picture).ok()?;
            Some(jpeg)
        };
        // A damaged file must not end the thread
        std::panic::catch_unwind(read).ok().flatten()
    }

    fn in_memory(data: &[u8]) -> Result<RandomAccessStreamReference> {
        let stream = InMemoryRandomAccessStream::new()?;
        let writer = DataWriter::CreateDataWriter(&stream)?;
        writer.WriteBytes(data)?;
        writer.StoreAsync()?.join()?;
        writer.DetachStream()?;
        stream.Seek(0)?;
        RandomAccessStreamReference::CreateFromStream(&stream)
    }
}

#[cfg(not(windows))]
mod platform {
    use super::Metadata;

    /// Never made, because only Windows has these controls.
    pub enum Controls {}

    impl Controls {
        pub fn connect(_: isize, _: impl Fn(&'static str) + Send + Sync + 'static) -> Result<Self, String> {
            Err("Only on Windows.".into())
        }

        pub fn show(&self, _: &Metadata) -> Result<(), String> {
            match *self {}
        }

        pub fn set_playing(&self, _: bool) -> Result<(), String> {
            match *self {}
        }

        pub fn set_position(&self, _: f64, _: f64) -> Result<(), String> {
            match *self {}
        }

        pub fn clear(&self) -> Result<(), String> {
            match *self {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn song(title: &str, cover_path: Option<String>) -> Message {
        Message::Metadata(Metadata { title: title.into(), artist: "Artist".into(), album: "Album".into(), cover_path, duration_sec: 200.0 })
    }

    #[test]
    fn commands_do_nothing_without_a_window() {
        smtc_set_metadata("Song".into(), "Artist".into(), None, Some("missing.mp3".into()), Some(f64::NAN)).unwrap();
        smtc_set_playback(true, Some(-1.0)).unwrap();
        smtc_clear().unwrap();

        let (sender, messages) = channel();
        let playback = Message::Playback { is_playing: true, position_sec: None };
        for message in [playback, song("Song", None), Message::Clear] {
            sender.send(message).unwrap();
        }
        drop(sender);
        run(messages, None, |_| panic!("no button was pressed")); // comes back without a panic
    }

    #[test]
    fn skipped_songs_are_not_shown() {
        let playback = || Message::Playback { is_playing: true, position_sec: Some(1.0) };
        assert_eq!(newest_song(&[playback(), playback()]), 0);
        assert_eq!(newest_song(&[song("A", None), playback(), song("B", None), playback()]), 2);
        assert_eq!(newest_song(&[song("A", None), Message::Clear]), 1);
    }

    #[test]
    fn strange_lengths_become_numbers() {
        assert_eq!([None, Some(f64::NAN), Some(f64::INFINITY), Some(-2.0), Some(1.5)].map(seconds), [0.0, 0.0, 0.0, 0.0, 1.5]);
    }

    #[cfg(windows)]
    #[test]
    fn a_wrong_window_is_an_error() {
        assert!(platform::Controls::connect(0, |_| ()).is_err());
    }

    #[cfg(windows)]
    #[test]
    fn buttons_have_the_names_the_page_knows() {
        use windows::Media::SystemMediaTransportControlsButton as Button;
        let names = [Button::Play, Button::Pause, Button::Stop, Button::Next, Button::Previous].map(platform::button_name);
        assert_eq!(names, ["play", "pause", "stop", "next", "previous"].map(Some));
        assert_eq!(platform::button_name(Button::Record), None);
    }

    /// Needs a desktop session: `cargo test smtc -- --ignored`. The panel shows the test song for a moment.
    #[cfg(windows)]
    #[test]
    #[ignore]
    fn windows_shows_the_song_and_sends_buttons() {
        use std::time::{Duration, Instant};
        use windows::core::w;
        use windows::Media::Control::{
            GlobalSystemMediaTransportControlsSession as Session, GlobalSystemMediaTransportControlsSessionManager as Manager,
            GlobalSystemMediaTransportControlsSessionPlaybackStatus as Status,
        };
        use windows::Win32::UI::WindowsAndMessaging::{
            CreateWindowExW, DispatchMessageW, PeekMessageW, MSG, PM_REMOVE, WINDOW_EX_STYLE, WS_OVERLAPPEDWINDOW,
        };

        const TITLE: &str = "Phazmo SMTC test";
        let window = unsafe {
            CreateWindowExW(WINDOW_EX_STYLE(0), w!("STATIC"), w!("t"), WS_OVERLAPPEDWINDOW, 0, 0, 9, 9, None, None, None, None)
        }
        .unwrap();
        let dir = tempfile::tempdir().unwrap();
        let cover = dir.path().join("cover.png");
        image::RgbImage::from_pixel(64, 64, image::Rgb([200, 0, 90])).save(&cover).unwrap();

        let (sender, messages) = channel();
        let (pressed, buttons) = channel();
        let hwnd = window.0 as isize;
        let worker = std::thread::spawn(move || run(messages, Some(hwnd), move |button| pressed.send(button).unwrap()));
        sender.send(Message::Playback { is_playing: true, position_sec: Some(42.0) }).unwrap();
        sender.send(song(TITLE, Some(cover.to_string_lossy().into_owned()))).unwrap();

        fn wait<T>(what: &str, mut check: impl FnMut() -> Option<T>) -> T {
            let started = Instant::now();
            loop {
                let mut msg = MSG::default();
                while unsafe { PeekMessageW(&mut msg, None, 0, 0, PM_REMOVE) }.as_bool() {
                    unsafe { DispatchMessageW(&msg) };
                }
                if let Some(found) = check() {
                    return found;
                }
                assert!(started.elapsed() < Duration::from_secs(10), "{what}");
                std::thread::sleep(Duration::from_millis(50));
            }
        }
        let manager = Manager::RequestAsync().unwrap().join().unwrap();
        let find = || -> Option<Session> {
            manager.GetSessions().ok()?.into_iter().find(|s| {
                let info = s.TryGetMediaPropertiesAsync().and_then(|p| p.join());
                info.is_ok_and(|p| p.Title().unwrap_or_default() == TITLE && p.Thumbnail().is_ok())
            })
        };
        let session = wait("the song is in the panel", find);
        let status = || session.GetPlaybackInfo().unwrap().PlaybackStatus().unwrap();
        wait("it plays", || (status() == Status::Playing).then_some(()));
        let timeline = session.GetTimelineProperties().unwrap();
        assert_eq!((timeline.Position().unwrap().Duration, timeline.EndTime().unwrap().Duration), (420_000_000, 2_000_000_000));

        session.TryTogglePlayPauseAsync().unwrap();
        assert_eq!(wait("pause", || buttons.try_recv().ok()), "pause");
        sender.send(Message::Playback { is_playing: false, position_sec: None }).unwrap();
        wait("it is paused", || (status() == Status::Paused).then_some(()));
        session.TryTogglePlayPauseAsync().unwrap();
        assert_eq!(wait("play", || buttons.try_recv().ok()), "play");
        session.TrySkipNextAsync().unwrap();
        assert_eq!(wait("next", || buttons.try_recv().ok()), "next");
        session.TrySkipPreviousAsync().unwrap();
        assert_eq!(wait("previous", || buttons.try_recv().ok()), "previous");

        sender.send(Message::Clear).unwrap();
        wait("the panel is empty", || find().is_none().then_some(()));
        drop(sender);
        worker.join().unwrap();
    }
}
