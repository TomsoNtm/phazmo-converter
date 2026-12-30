//! Pictures of folders in the Library: the one the user chose, or the cover a playlist has at its source.
//! They are small copies in the app data folder; the folders of the user are never written to.
//! Folders of the disk are listed in `folders.json`. A folder made in Phazmo names its picture in its own file.

use crate::audio_undo::path_key;
use crate::downloader::metadata::fetch_cover;
use crate::playlists::dir_key;
use crate::soundcloud::api::sanitize_filename;
use crate::storage::config::app_config_dir;
use crate::storage::json_file::{self, Loaded};
use crate::{data_url, AppState};
use image::{DynamicImage, ImageDecoder, ImageReader};
use serde::{Deserialize, Serialize};
use std::io::Cursor;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};
use tauri::State;

const MAX_SIDE: u32 = 512;
const MAX_FILE_BYTES: u64 = 40 * 1024 * 1024;
/// Transparent parts get the color that lies under covers in the window.
const BACKGROUND: image::Rgba<u8> = image::Rgba([0x1f, 0x1e, 0x25, 255]);

static LOCK: Mutex<()> = Mutex::new(());

fn lock() -> MutexGuard<'static, ()> {
    LOCK.lock().unwrap_or_else(|e| e.into_inner())
}

/// What the window shows in place of its own drawing.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Picture {
    pub file: String,
    /// By the user, so it can be taken off
    pub is_chosen: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
struct FolderPictures {
    dir: String,
    /// Stays the same when the folder gets another name
    folder_id: Option<String>,
    chosen: Option<String>,
    source: Option<String>,
}

impl FolderPictures {
    fn shown(&self) -> Option<Picture> {
        let picture = |file: &Option<String>, is_chosen| file.clone().map(|file| Picture { file, is_chosen });
        picture(&self.chosen, true).or_else(|| picture(&self.source, false))
    }
}

#[derive(Clone, Copy, PartialEq)]
enum Slot {
    Chosen,
    Source,
}

pub struct PictureStore {
    dir: PathBuf,
}

impl PictureStore {
    fn app() -> Self {
        Self::in_data_dir(&app_config_dir())
    }

    pub fn in_data_dir(data_dir: &Path) -> Self {
        Self { dir: data_dir.join("pictures") }
    }

    /// The name comes from the window or from a file that can be edited by hand.
    fn file(&self, name: &str) -> Option<PathBuf> {
        let stem = name.strip_suffix(".jpg")?;
        (!stem.is_empty() && stem.chars().all(|c| c.is_ascii_alphanumeric())).then(|| self.dir.join(name))
    }

    /// Every picture has a new name, so a name never shows an old picture.
    pub(crate) fn add(&self, image: &[u8]) -> Result<String, String> {
        let jpeg = small_jpeg(image).ok_or("This picture cannot be read. Use a JPG, PNG or WEBP file.")?;
        let name = format!("{}.jpg", uuid::Uuid::new_v4().simple());
        std::fs::create_dir_all(&self.dir)
            .and_then(|()| std::fs::write(self.dir.join(&name), jpeg))
            .map_err(|e| format!("Could not save the picture: {e}"))?;
        Ok(name)
    }

    pub(crate) fn add_file(&self, path: &Path) -> Result<String, String> {
        let meta = std::fs::metadata(path).map_err(|_| "Image file not found.")?;
        if meta.len() > MAX_FILE_BYTES {
            return Err(format!("The picture is larger than {} MB.", MAX_FILE_BYTES / 1024 / 1024));
        }
        self.add(&std::fs::read(path).map_err(|e| format!("Could not read the picture: {e}"))?)
    }

    pub(crate) fn remove(&self, name: Option<&str>) {
        if let Some(file) = name.and_then(|n| self.file(n)) {
            let _ = std::fs::remove_file(file);
        }
    }

    fn index(&self) -> PathBuf {
        self.dir.join("folders.json")
    }

    fn load(&self) -> Result<Vec<FolderPictures>, String> {
        match json_file::load_json(&self.index()) {
            Loaded::Value(all) => Ok(all),
            Loaded::Missing | Loaded::Broken(_) => Ok(Vec::new()),
            Loaded::Unread => Err("The list of pictures is used by another program. Try again.".into()),
        }
    }

    fn save(&self, all: &[FolderPictures]) -> Result<(), String> {
        json_file::save_atomic(&self.index(), &all, true)
    }

    /// Put a picture into one place of a folder, or take it off. The old one is deleted.
    fn set(&self, dir: &str, slot: Slot, picture: Option<String>) -> Result<(), String> {
        let _lock = lock();
        let old = self.load().and_then(|mut all| {
            let key = dir_key(dir);
            let at = all.iter().position(|f| dir_key(&f.dir) == key).unwrap_or_else(|| {
                all.push(FolderPictures { dir: dir.into(), ..Default::default() });
                all.len() - 1
            });
            let entry = &mut all[at];
            entry.folder_id = folder_id(Path::new(dir));
            let place = if slot == Slot::Chosen { &mut entry.chosen } else { &mut entry.source };
            let old = std::mem::replace(place, picture.clone());
            all.retain(|f| f.shown().is_some());
            self.save(&all).map(|()| old)
        });
        match old {
            Ok(old) => {
                self.remove(old.as_deref());
                Ok(())
            }
            Err(e) => {
                self.remove(picture.as_deref());
                Err(e)
            }
        }
    }

    fn has_source(&self, dir: &str) -> bool {
        let _lock = lock();
        // When the list cannot be read there is nothing to do either
        self.load().map_or(true, |all| all.iter().any(|f| dir_key(&f.dir) == dir_key(dir) && f.source.is_some()))
    }

    /// Pictures of `dirs`, which are all folders found in `parent`. A renamed folder keeps its picture,
    /// and the pictures of a folder that is gone are deleted.
    pub(crate) fn of_folders(&self, parent: &Path, dirs: &[String]) -> Vec<Option<Picture>> {
        let _lock = lock();
        let Ok(mut all) = self.load() else { return vec![None; dirs.len()] };
        let before = all.clone();
        let mut gone = Vec::new();

        let drive = drive_of(parent);
        let is_missing = |f: &FolderPictures| drive_of(Path::new(&f.dir)) == drive && matches!(Path::new(&f.dir).try_exists(), Ok(false));
        let (lost, mut kept): (Vec<_>, Vec<_>) = all.drain(..).partition(is_missing);
        if !lost.is_empty() {
            let ids: Vec<Option<String>> = dirs.iter().map(|dir| folder_id(Path::new(dir))).collect();
            let parent_key = dir_key(&parent.to_string_lossy());
            for mut entry in lost {
                let new_place = ids.iter().position(|id| id.is_some() && *id == entry.folder_id);
                if let Some(at) = new_place {
                    // Another folder had this name before
                    let (old, rest) = kept.into_iter().partition(|f| dir_key(&f.dir) == dir_key(&dirs[at]));
                    kept = rest;
                    gone.extend::<Vec<_>>(old);
                    entry.dir = dirs[at].clone();
                    kept.push(entry);
                } else if Path::new(&entry.dir).parent().is_some_and(|p| dir_key(&p.to_string_lossy()) == parent_key) {
                    gone.push(entry);
                } else {
                    kept.push(entry); // told when its own parent is listed
                }
            }
        }
        if kept != before && self.save(&kept).is_ok() {
            for f in gone {
                self.remove(f.chosen.as_deref());
                self.remove(f.source.as_deref());
            }
        }
        dirs.iter().map(|dir| kept.iter().find(|f| dir_key(&f.dir) == dir_key(dir))?.shown()).collect()
    }
}

/// `c:` or `\\server`. A folder keeps its number only on its own drive, and other drives may be asleep.
fn drive_of(path: &Path) -> String {
    let key = path_key(&path.to_string_lossy());
    let start = if key.starts_with(r"\\") { 2 } else { 0 };
    key[start..].split('\\').next().unwrap_or("").to_string()
}

/// Number of the folder on its drive.
#[cfg(windows)]
fn folder_id(dir: &Path) -> Option<String> {
    use std::os::windows::{fs::OpenOptionsExt, io::AsRawHandle};
    use windows::Win32::Foundation::HANDLE;
    use windows::Win32::Storage::FileSystem::{GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION, FILE_FLAG_BACKUP_SEMANTICS};
    let folder = std::fs::OpenOptions::new().access_mode(0).custom_flags(FILE_FLAG_BACKUP_SEMANTICS.0).open(dir).ok()?;
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    // SAFETY: the handle stays open for the whole call and `info` is valid for writing
    unsafe { GetFileInformationByHandle(HANDLE(folder.as_raw_handle()), &mut info) }.ok()?;
    let index = (u64::from(info.nFileIndexHigh) << 32) | u64::from(info.nFileIndexLow);
    (index != 0).then(|| format!("{:x}-{index:x}", info.dwVolumeSerialNumber))
}

#[cfg(not(windows))]
fn folder_id(_dir: &Path) -> Option<String> {
    None
}

/// Upright, without transparency and not larger than the window needs.
fn small_jpeg(bytes: &[u8]) -> Option<Vec<u8>> {
    let mut decoder = ImageReader::new(Cursor::new(bytes)).with_guessed_format().ok()?.into_decoder().ok()?;
    let orientation = decoder.orientation().ok();
    let mut img = DynamicImage::from_decoder(decoder).ok()?;
    if img.width().max(img.height()) > MAX_SIDE {
        img = img.thumbnail(MAX_SIDE, MAX_SIDE);
    }
    if let Some(orientation) = orientation {
        img.apply_orientation(orientation);
    }
    if img.color().has_alpha() {
        let mut below = image::RgbaImage::from_pixel(img.width(), img.height(), BACKGROUND);
        image::imageops::overlay(&mut below, &img.to_rgba8(), 0, 0);
        img = below.into();
    }
    let mut out = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, 88).encode_image(&img.to_rgb8()).ok()?;
    Some(out)
}

async fn blocking<T: Send + 'static>(work: impl FnOnce(PictureStore) -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tokio::task::spawn_blocking(move || work(PictureStore::app())).await.map_err(|e| e.to_string())?
}

/// Keep the cover that a playlist has at its source. Without it the Library draws a picture as before.
pub async fn save_source_cover(http: reqwest::Client, dir: PathBuf, url: String) {
    let Some(bytes) = fetch_cover(&http, &url).await else { return };
    let dir = dir.to_string_lossy().into_owned();
    let _ = blocking(move |store| store.set(&dir, Slot::Source, Some(store.add(&bytes)?))).await;
}

/// The cover of a playlist downloaded earlier, when its link is opened again.
#[tauri::command]
pub async fn save_playlist_cover(state: State<'_, AppState>, output_dir: String, title: String, url: String) -> Result<(), String> {
    let name = sanitize_filename(title.trim());
    let dir = Path::new(&output_dir).join(&name);
    let folder = dir.clone();
    let is_wanted = blocking(move |store| Ok(!name.is_empty() && folder.is_dir() && !store.has_source(&folder.to_string_lossy()))).await?;
    if is_wanted {
        save_source_cover(state.sc.http.clone(), dir, url).await;
    }
    Ok(())
}

#[tauri::command]
pub async fn get_library_picture(file: String) -> Result<Option<String>, String> {
    blocking(move |store| Ok(store.file(&file).and_then(|f| std::fs::read(f).ok()).map(|jpeg| data_url("image/jpeg", &jpeg)))).await
}

/// `image`: a file of the user, or None to take the chosen picture off.
#[tauri::command]
pub async fn set_folder_picture(dir: String, image: Option<String>) -> Result<(), String> {
    blocking(move |store| {
        let picture = image.map(|path| store.add_file(Path::new(&path))).transpose()?;
        store.set(&dir, Slot::Chosen, picture)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Setup {
        temp: tempfile::TempDir,
        store: PictureStore,
    }

    fn setup() -> Setup {
        let temp = tempfile::tempdir().unwrap();
        let store = PictureStore::in_data_dir(&temp.path().join("data"));
        Setup { store, temp }
    }

    impl Setup {
        fn music(&self) -> PathBuf {
            self.temp.path().join("Music")
        }
        fn folder(&self, name: &str) -> String {
            let dir = self.music().join(name);
            std::fs::create_dir_all(&dir).unwrap();
            dir.to_string_lossy().into_owned()
        }
        fn give(&self, dir: &str, slot: Slot) -> String {
            let name = self.store.add(&png(20, 20, [200, 10, 10, 255])).unwrap();
            self.store.set(dir, slot, Some(name.clone())).unwrap();
            name
        }
        /// As the Library lists its folders
        fn shown(&self) -> Vec<(String, Option<Picture>)> {
            let mut dirs: Vec<String> =
                std::fs::read_dir(self.music()).unwrap().map(|e| e.unwrap().path().to_string_lossy().into_owned()).collect();
            dirs.sort();
            let pictures = self.store.of_folders(&self.music(), &dirs);
            let name = |dir: String| Path::new(&dir).file_name().unwrap().to_string_lossy().into_owned();
            dirs.into_iter().map(name).zip(pictures).collect()
        }
        fn files(&self) -> usize {
            std::fs::read_dir(&self.store.dir).unwrap().filter(|e| e.as_ref().unwrap().path().extension().is_some_and(|x| x == "jpg")).count()
        }
    }

    fn png(w: u32, h: u32, color: [u8; 4]) -> Vec<u8> {
        let mut out = Cursor::new(Vec::new());
        image::RgbaImage::from_pixel(w, h, image::Rgba(color)).write_to(&mut out, image::ImageFormat::Png).unwrap();
        out.into_inner()
    }

    #[test]
    fn the_chosen_picture_comes_before_the_cover_of_the_source() {
        let s = setup();
        let dir = s.folder("Mix");
        assert_eq!(s.shown(), [("Mix".into(), None)]);

        let source = s.give(&dir, Slot::Source);
        let from_source = Some(Picture { file: source, is_chosen: false });
        assert_eq!(s.shown()[0].1, from_source);

        let first = s.give(&dir, Slot::Chosen);
        assert_eq!(s.shown()[0].1, Some(Picture { file: first, is_chosen: true }));
        let second = s.give(&format!("{dir}\\"), Slot::Chosen);
        assert_eq!(s.shown()[0].1, Some(Picture { file: second.clone(), is_chosen: true }));
        assert_eq!(s.files(), 2); // the replaced one is deleted

        // A new download brings a new cover, but not over the picture of the user
        let newer = s.give(&dir, Slot::Source);
        assert_eq!(s.shown()[0].1, Some(Picture { file: second, is_chosen: true }));

        s.store.set(&dir, Slot::Chosen, None).unwrap();
        assert_eq!(s.shown()[0].1, Some(Picture { file: newer, is_chosen: false }));
        assert_eq!(s.files(), 1);
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 0); // nothing in the folder of the user
    }

    #[cfg(windows)]
    #[test]
    fn a_renamed_folder_keeps_its_picture_and_a_removed_one_does_not() {
        let s = setup();
        let (a, b) = (s.folder("A"), s.folder("B"));
        let (_, of_b) = (s.give(&a, Slot::Chosen), s.give(&b, Slot::Chosen));
        std::fs::rename(&b, s.music().join("C")).unwrap();
        let picture = Some(Picture { file: of_b, is_chosen: true });
        assert_eq!(s.shown()[1], ("C".into(), picture.clone()));

        // The name of a removed folder goes to another one
        std::fs::remove_dir(&a).unwrap();
        std::fs::rename(s.music().join("C"), &a).unwrap();
        assert_eq!(s.shown(), [("A".into(), picture)]);
        assert_eq!(s.files(), 1);

        std::fs::remove_dir(&a).unwrap();
        assert!(s.shown().is_empty());
        assert_eq!(s.files(), 0);
        s.folder("A");
        assert_eq!(s.shown(), [("A".into(), None)]);
    }

    #[test]
    fn another_place_does_not_delete_pictures() {
        let s = setup();
        let picture = s.give(&s.folder("A"), Slot::Chosen);
        std::fs::rename(s.music(), s.temp.path().join("Moved")).unwrap();
        s.store.of_folders(&s.temp.path().join("Moved/other"), &[]);
        assert!(s.store.file(&picture).unwrap().exists());
    }

    #[test]
    fn pictures_are_small_copies() {
        let s = setup();
        let original = s.temp.path().join("photo.png");
        std::fs::write(&original, png(2000, 1000, [0, 0, 0, 0])).unwrap();
        let name = s.store.add_file(&original).unwrap();
        std::fs::remove_file(&original).unwrap();
        let copy = image::open(s.store.file(&name).unwrap()).unwrap().to_rgb8();
        assert_eq!(copy.dimensions(), (512, 256));
        assert!(copy.get_pixel(5, 5).0.iter().zip([0x1f, 0x1e, 0x25]).all(|(a, b)| a.abs_diff(b) < 6)); // not black

        assert!(s.store.add(b"no picture").is_err());
        assert!(s.store.file("../config.jpg").is_none() && s.store.file("folders.json").is_none() && s.store.file(".jpg").is_none());
    }
}
