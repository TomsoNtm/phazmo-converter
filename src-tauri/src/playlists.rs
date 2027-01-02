//! Playlists the user makes in the Library. A track is only a path, so the files stay in one folder.
//! Each playlist is `<id>.m3u8` in the app data folder, which other players can open too.
//! A playlist can also hold collections: whole folders, kept in comment lines which other players skip.

use crate::audio_undo::{now_ms, path_key};
use crate::pictures::PictureStore;
use crate::storage::config::app_config_dir;
use crate::storage::json_file::{self, Loaded};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};

const NAME: &str = "#PLAYLIST:";
const UPDATED: &str = "#PHAZMO-UPDATED:";
const COLLECTION: &str = "#PHAZMO-COLLECTION:";
const PICTURE: &str = "#PHAZMO-PICTURE:";
/// The built-in playlist. Its file is made when the first song is added.
const FAVORITES_ID: &str = "favorites";
const FAVORITES_NAME: &str = "Favorites";
const MAX_NAME_CHARS: usize = 200;

static LOCK: Mutex<()> = Mutex::new(());

fn lock() -> MutexGuard<'static, ()> {
    LOCK.lock().unwrap_or_else(|e| e.into_inner())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalPlaylist {
    pub id: String,
    pub name: String,
    pub tracks: Vec<String>,
    /// Folders, by full path
    #[serde(default)]
    pub collections: Vec<String>,
    /// Chosen by the user: a file of `PictureStore`
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub picture: Option<String>,
    pub updated_ms: u64,
}

impl LocalPlaylist {
    fn empty(id: &str, name: &str) -> Self {
        Self { id: id.into(), name: name.into(), tracks: Vec::new(), collections: Vec::new(), picture: None, updated_ms: 0 }
    }

    fn to_m3u8(&self) -> String {
        let mut text = format!("#EXTM3U\n{NAME}{}\n{UPDATED}{}\n", self.name, self.updated_ms);
        if let Some(picture) = &self.picture {
            text.push_str(&format!("{PICTURE}{picture}\n"));
        }
        for dir in &self.collections {
            text.push_str(COLLECTION);
            text.push_str(dir);
            text.push('\n');
        }
        for track in &self.tracks {
            text.push_str(track);
            text.push('\n');
        }
        text
    }

    fn from_m3u8(id: &str, text: &str) -> Self {
        let mut list = Self::empty(id, "Playlist");
        for line in text.lines() {
            if let Some(name) = line.strip_prefix(NAME) {
                list.name = name.into();
            } else if let Some(time) = line.strip_prefix(UPDATED) {
                list.updated_ms = time.trim().parse().unwrap_or(0);
            } else if let Some(picture) = line.strip_prefix(PICTURE) {
                list.picture = Some(picture.trim().into());
            } else if let Some(dir) = line.strip_prefix(COLLECTION) {
                if !dir.trim().is_empty() {
                    list.collections.push(dir.into());
                }
            } else if !line.starts_with('#') && !line.trim().is_empty() {
                list.tracks.push(line.into());
            }
        }
        list.drop_duplicate_collections(); // the file may be edited by hand
        list
    }

    fn drop_duplicates(&mut self) {
        let mut seen = HashSet::new();
        self.tracks.retain(|track| seen.insert(path_key(track)));
    }

    fn drop_duplicate_collections(&mut self) {
        let mut seen = HashSet::new();
        self.collections.retain(|dir| seen.insert(dir_key(dir)));
    }
}

/// The same folder with and without a slash at the end is one collection.
pub(crate) fn dir_key(dir: &str) -> String {
    path_key(dir).trim_end_matches('\\').to_string()
}

/// The new path of `dir` when it is the folder `from`, which is now `to`, or one inside of it.
fn moved_dir(dir: &str, from: &Path, to: &Path) -> Option<String> {
    let (key, from_key) = (dir_key(dir), dir_key(&from.to_string_lossy()));
    let is_inside = key.strip_prefix(&from_key).is_some_and(|rest| rest.is_empty() || rest.starts_with('\\'));
    let inner: PathBuf = Path::new(dir).components().skip(from.components().count()).collect();
    is_inside.then(|| if inner.as_os_str().is_empty() { to.to_path_buf() } else { to.join(inner) }.to_string_lossy().into_owned())
}

/// A path becomes one line of the file, and never a comment.
fn is_storable(path: &str) -> bool {
    Path::new(path).is_absolute() && !path.chars().any(char::is_control)
}

/// Windows ignores the case of file names, so `FAVORITES` is the same file.
fn refuse_favorites(id: &str, action: &str) -> Result<(), String> {
    if id.eq_ignore_ascii_case(FAVORITES_ID) { Err(format!("Favorites cannot be {action}.")) } else { Ok(()) }
}

fn clean_name(name: &str) -> Result<String, String> {
    let line = name.split_whitespace().collect::<Vec<_>>().join(" ");
    let short: String = line.chars().take(MAX_NAME_CHARS).collect();
    if short.is_empty() { Err("Enter a name for the playlist.".into()) } else { Ok(short) }
}

pub struct PlaylistStore {
    dir: PathBuf,
    pictures: PictureStore,
}

impl PlaylistStore {
    fn app() -> Self {
        Self::in_data_dir(&app_config_dir())
    }

    pub fn in_data_dir(data_dir: &Path) -> Self {
        Self { dir: data_dir.join("playlists"), pictures: PictureStore::in_data_dir(data_dir) }
    }

    /// The id comes from the window and becomes a file name, so it may hold nothing but letters and digits.
    fn file(&self, id: &str) -> Result<PathBuf, String> {
        if id.is_empty() || !id.chars().all(|c| c.is_ascii_alphanumeric()) {
            return Err("This playlist does not exist.".into());
        }
        Ok(self.dir.join(format!("{id}.m3u8")))
    }

    fn load(&self, id: &str) -> Result<LocalPlaylist, String> {
        match json_file::load(&self.file(id)?) {
            Loaded::Value(text) => Ok(LocalPlaylist::from_m3u8(id, &text)),
            Loaded::Missing if id == FAVORITES_ID => Ok(LocalPlaylist::empty(id, FAVORITES_NAME)),
            Loaded::Missing => Err("This playlist does not exist.".into()),
            Loaded::Broken(_) | Loaded::Unread => Err("A playlist file is used by another program. Try again.".into()),
        }
    }

    fn save(&self, list: &LocalPlaylist) -> Result<(), String> {
        json_file::write_atomic(&self.file(&list.id)?, &list.to_m3u8()).map_err(|e| format!("Could not save the playlist: {e}"))
    }

    fn ids(&self) -> Result<Vec<String>, String> {
        let entries = match std::fs::read_dir(&self.dir) {
            Ok(entries) => entries,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
            Err(e) => return Err(format!("Could not read the playlists: {e}")),
        };
        let paths = entries.flatten().map(|e| e.path()).filter(|p| p.extension().is_some_and(|x| x == "m3u8"));
        let ids = paths.filter_map(|p| Some(p.file_stem()?.to_str()?.to_string()));
        Ok(ids.filter(|id| self.file(id).is_ok()).collect())
    }

    /// All playlists by name. One that cannot be read is left out and reported, so the others still show.
    pub(crate) fn list(&self) -> Result<Vec<LocalPlaylist>, String> {
        let _lock = lock();
        let mut all = Vec::new();
        for id in self.ids()? {
            match self.load(&id) {
                Ok(list) => all.push(list),
                Err(_) => {
                    let notice = format!("A playlist could not be read and is not shown: {id}.m3u8. The file was left as it is.");
                    // The list is read many times
                    if !json_file::notices().contains(&notice) {
                        json_file::add_notice(notice);
                    }
                }
            }
        }
        all.sort_by_cached_key(|list| (list.name.to_lowercase(), list.id.clone()));
        Ok(all)
    }

    pub(crate) fn create(&self, name: &str) -> Result<LocalPlaylist, String> {
        let _lock = lock();
        let id = uuid::Uuid::new_v4().simple().to_string();
        let list = LocalPlaylist { updated_ms: now_ms(), ..LocalPlaylist::empty(&id, &clean_name(name)?) };
        self.save(&list)?;
        Ok(list)
    }

    /// Change one playlist. It is written only when it is different afterwards.
    fn change(&self, id: &str, edit: impl FnOnce(&mut LocalPlaylist)) -> Result<LocalPlaylist, String> {
        let _lock = lock();
        let mut list = self.load(id)?;
        let content = |list: &LocalPlaylist| (list.name.clone(), list.tracks.clone(), list.collections.clone(), list.picture.clone());
        let before = content(&list);
        edit(&mut list);
        if before != content(&list) {
            list.updated_ms = now_ms();
            self.save(&list)?;
        }
        Ok(list)
    }

    fn rename(&self, id: &str, name: &str) -> Result<LocalPlaylist, String> {
        refuse_favorites(id, "renamed")?;
        let name = clean_name(name)?;
        self.change(id, |list| list.name = name)
    }

    fn delete(&self, id: &str) -> Result<(), String> {
        refuse_favorites(id, "deleted")?;
        let _lock = lock();
        let picture = self.load(id).ok().and_then(|list| list.picture);
        match std::fs::remove_file(self.file(id)?) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(format!("Could not delete the playlist: {e}")),
            _ => self.pictures.remove(picture.as_deref()),
        }
        Ok(())
    }

    /// `image`: a file of the user, or None to take the picture off.
    fn set_picture(&self, id: &str, image: Option<&Path>) -> Result<LocalPlaylist, String> {
        refuse_favorites(id, "given a picture")?;
        let picture = image.map(|path| self.pictures.add_file(path)).transpose()?;
        let mut old = None;
        let changed = self.change(id, |list| old = std::mem::replace(&mut list.picture, picture.clone()));
        self.pictures.remove(if changed.is_ok() { old.as_deref() } else { picture.as_deref() });
        changed
    }

    /// Add tracks at the end, in the given order. Those already in the playlist stay where they are.
    pub(crate) fn add(&self, id: &str, paths: Vec<String>) -> Result<LocalPlaylist, String> {
        if !paths.iter().all(|p| is_storable(p)) {
            return Err("Only files with a full path can be added to a playlist.".into());
        }
        self.change(id, |list| {
            list.tracks.extend(paths);
            list.drop_duplicates();
        })
    }

    /// Take tracks off the list. The files stay on the disk.
    fn remove(&self, id: &str, paths: &[String]) -> Result<LocalPlaylist, String> {
        let gone: HashSet<String> = paths.iter().map(|p| path_key(p)).collect();
        self.change(id, |list| list.tracks.retain(|track| !gone.contains(&path_key(track))))
    }

    /// Add whole folders at the end, as older versions did.
    #[cfg(test)]
    fn add_collections(&self, id: &str, dirs: Vec<String>) -> Result<LocalPlaylist, String> {
        if !dirs.iter().all(|d| is_storable(d)) {
            return Err("Only folders with a full path can be added to a playlist.".into());
        }
        self.change(id, |list| {
            list.collections.extend(dirs);
            list.drop_duplicate_collections();
        })
    }

    /// Take a folder off the list. The folder stays on the disk.
    fn remove_collection(&self, id: &str, dir: &str) -> Result<LocalPlaylist, String> {
        let gone = dir_key(dir);
        self.change(id, |list| list.collections.retain(|d| dir_key(d) != gone))
    }

    /// Add a song to Favorites, or take it off when it is already there.
    fn toggle_favorite(&self, path: String) -> Result<LocalPlaylist, String> {
        if !is_storable(&path) {
            return Err("Only files with a full path can be added to Favorites.".into());
        }
        let key = path_key(&path);
        self.change(FAVORITES_ID, |list| {
            let count = list.tracks.len();
            list.tracks.retain(|track| path_key(track) != key);
            if list.tracks.len() == count {
                list.tracks.push(path);
            }
        })
    }

    /// Put the tracks in the order of `paths`. Nothing is added or lost: a track that is not in `paths`, such as one
    /// whose file is missing now, goes to the end.
    fn reorder(&self, id: &str, paths: &[String]) -> Result<LocalPlaylist, String> {
        let mut places = HashMap::new();
        for (place, path) in paths.iter().enumerate() {
            places.entry(path_key(path)).or_insert(place);
        }
        self.change(id, |list| {
            list.drop_duplicates();
            list.tracks.sort_by_cached_key(|track| places.get(&path_key(track)).copied().unwrap_or(usize::MAX));
        })
    }

    /// A folder got a new name. Its songs are told to `files_moved`.
    pub(crate) fn folder_moved(&self, from: &Path, to: &Path) -> Result<(), String> {
        let _lock = lock();
        let mut result = Ok(());
        for id in self.ids()? {
            let changed = self.load(&id).and_then(|mut list| {
                let old = list.collections.clone();
                for dir in &mut list.collections {
                    if let Some(new) = moved_dir(dir, from, to) {
                        *dir = new;
                    }
                }
                if list.collections == old { Ok(()) } else { self.save(&list) }
            });
            result = result.and(changed);
        }
        result
    }

    /// Songs got new names: old and new path.
    pub fn files_moved(&self, moved: &[(PathBuf, PathBuf)]) -> Result<(), String> {
        if moved.is_empty() {
            return Ok(());
        }
        let new_places: HashMap<String, &PathBuf> = moved.iter().map(|(from, to)| (path_key(&from.to_string_lossy()), to)).collect();
        let new_keys: HashSet<String> = moved.iter().map(|(_, to)| path_key(&to.to_string_lossy())).collect();
        let _lock = lock();
        let mut result = Ok(());
        for id in self.ids()? {
            let changed = self.load(&id).and_then(|mut list| {
                let old = std::mem::take(&mut list.tracks);
                // A path that is now a new name of another song belonged to a file that is gone
                list.tracks = old.iter().filter_map(|track| {
                    let key = path_key(track);
                    match new_places.get(&key) {
                        Some(to) => Some(to.to_string_lossy().into_owned()),
                        None => (!new_keys.contains(&key)).then(|| track.clone()),
                    }
                }).collect();
                if list.tracks == old { Ok(()) } else { self.save(&list) }
            });
            // The other playlists still have to follow
            result = result.and(changed);
        }
        result
    }
}

async fn blocking<T: Send + 'static>(work: impl FnOnce(PlaylistStore) -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tokio::task::spawn_blocking(move || work(PlaylistStore::app())).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn list_local_playlists() -> Result<Vec<LocalPlaylist>, String> {
    blocking(|store| store.list()).await
}

#[tauri::command]
pub async fn create_local_playlist(name: String) -> Result<LocalPlaylist, String> {
    blocking(move |store| store.create(&name)).await
}

#[tauri::command]
pub async fn rename_local_playlist(id: String, name: String) -> Result<LocalPlaylist, String> {
    blocking(move |store| store.rename(&id, &name)).await
}

#[tauri::command]
pub async fn set_local_playlist_picture(id: String, image: Option<String>) -> Result<LocalPlaylist, String> {
    blocking(move |store| store.set_picture(&id, image.as_deref().map(Path::new))).await
}

#[tauri::command]
pub async fn delete_local_playlist(id: String) -> Result<(), String> {
    blocking(move |store| store.delete(&id)).await
}

#[tauri::command]
pub async fn add_tracks_to_local_playlist(id: String, paths: Vec<String>) -> Result<LocalPlaylist, String> {
    blocking(move |store| store.add(&id, paths)).await
}

#[tauri::command]
pub async fn remove_tracks_from_local_playlist(id: String, paths: Vec<String>) -> Result<LocalPlaylist, String> {
    blocking(move |store| store.remove(&id, &paths)).await
}

/// The order that the user made by hand.
#[tauri::command]
pub async fn reorder_local_playlist(id: String, tracks: Vec<String>) -> Result<LocalPlaylist, String> {
    blocking(move |store| store.reorder(&id, &tracks)).await
}

#[tauri::command]
pub async fn remove_collection_from_local_playlist(id: String, dir: String) -> Result<LocalPlaylist, String> {
    blocking(move |store| store.remove_collection(&id, &dir)).await
}

#[tauri::command]
pub async fn toggle_favorite_track(path: String) -> Result<LocalPlaylist, String> {
    blocking(move |store| store.toggle_favorite(path)).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn setup() -> (tempfile::TempDir, PlaylistStore) {
        let dir = tempfile::tempdir().unwrap();
        let store = PlaylistStore::in_data_dir(dir.path());
        (dir, store)
    }

    /// Full paths of files in a folder that does not have to exist.
    fn songs<const N: usize>(dir: &tempfile::TempDir, names: [&str; N]) -> [String; N] {
        names.map(|name| dir.path().join("Music").join(name).to_string_lossy().into_owned())
    }

    #[test]
    fn playlists_are_made_renamed_and_deleted() {
        let (dir, store) = setup();
        assert!(store.list().unwrap().is_empty());
        let techno = store.create(" Techno\n #1 ").unwrap();
        store.create("ambient ż").unwrap();
        let names = || store.list().unwrap().into_iter().map(|l| l.name).collect::<Vec<_>>();
        assert_eq!(names(), ["ambient ż", "Techno #1"]);
        assert_eq!(store.rename(&techno.id, "A set").unwrap().name, "A set");
        assert_eq!(names(), ["A set", "ambient ż"]);
        assert!(store.create("  ").is_err() && store.rename(&techno.id, "").is_err());
        store.delete(&techno.id).unwrap();
        assert_eq!(names(), ["ambient ż"]);
        assert!(store.rename(&techno.id, "x").is_err());

        // An id never leads out of the folder
        std::fs::write(dir.path().join("mine.m3u8"), "x").unwrap();
        for id in ["../mine", r"..\mine", "", "C:mine"] {
            assert!(store.delete(id).is_err() && store.add(id, Vec::new()).is_err(), "{id}");
        }
        assert!(dir.path().join("mine.m3u8").exists());
    }

    #[test]
    fn tracks_are_added_once_and_removing_keeps_the_file() {
        let (dir, store) = setup();
        let [a, b, c] = songs(&dir, ["#a ż.mp3", "b.mp3", "c.mp3"]);
        std::fs::create_dir(dir.path().join("Music")).unwrap();
        std::fs::write(&a, b"x").unwrap();
        let id = store.create("Mix").unwrap().id;
        assert_eq!(store.add(&id, vec![b.clone(), a.clone(), b.clone()]).unwrap().tracks, [b.clone(), a.clone()]);
        let list = store.add(&id, vec![a.clone(), c.clone()]).unwrap();
        assert_eq!(list.tracks, [b.clone(), a.clone(), c.clone()]);
        #[cfg(windows)]
        assert_eq!(store.add(&id, vec![b.replace('\\', "/").to_uppercase()]).unwrap().tracks.len(), 3);

        let saved = store.list().unwrap().remove(0);
        assert_eq!((&saved.name, &saved.tracks, saved.updated_ms), (&list.name, &list.tracks, list.updated_ms));
        for bad in ["b.mp3".to_string(), "#EXTINF".into(), format!("{a}\nC:\\x.mp3")] {
            assert!(store.add(&id, vec![bad]).is_err());
        }

        assert_eq!(store.remove(&id, &[a.clone(), c]).unwrap().tracks, [b]);
        assert!(Path::new(&a).exists());
        let files = std::fs::read_dir(dir.path().join("playlists")).unwrap().count();
        assert_eq!(files, 1, "no temp leftovers");
    }

    #[test]
    fn playlists_follow_renamed_files() {
        let (dir, store) = setup();
        let [a, b, c, d, gone] = songs(&dir, ["a.mp3", "b.mp3", "c.mp3", "d.mp3", "gone.mp3"]);
        let (one, two) = (store.create("One").unwrap().id, store.create("Two").unwrap());
        store.add(&one, vec![a.clone(), gone.clone(), b.clone(), c.clone()]).unwrap();
        let path = |p: &String| PathBuf::from(p);
        // `a` takes the name `b` had, and `c` that of a file which is no longer there
        store.files_moved(&[(path(&a), path(&b)), (path(&b), path(&d)), (path(&c), path(&gone))]).unwrap();
        let lists = store.list().unwrap();
        assert_eq!(lists[0].tracks, [b, d, gone]);
        assert_eq!((lists[1].tracks.len(), lists[1].updated_ms), (0, two.updated_ms));
    }

    #[test]
    fn a_new_order_is_saved_and_loses_nothing() {
        let (dir, store) = setup();
        let [a, b, c, d, other] = songs(&dir, ["a.mp3", "b.mp3", "c.mp3", "d.mp3", "other.mp3"]);
        let id = store.create("Mix").unwrap().id;
        store.add(&id, vec![a.clone(), b.clone(), c.clone(), d.clone()]).unwrap();
        store.add_collections(&id, vec![other.clone()]).unwrap();
        // Twice the same track, one that is not in the playlist, and two that are left out
        let list = store.reorder(&id, &[d.clone(), other.clone(), b.clone(), d.clone()]).unwrap();
        assert_eq!(list.tracks, [d.clone(), b.clone(), a.clone(), c.clone()]);
        let saved = store.load(&id).unwrap();
        assert_eq!((saved.name.as_str(), &saved.tracks, &saved.collections), ("Mix", &list.tracks, &vec![other]));

        assert_eq!(store.reorder(&id, &[a.to_uppercase()]).unwrap().tracks, [a, d, b, c], "the path stays as it was written");
        assert!(store.reorder("missing", &[]).is_err());
    }

    #[test]
    fn collections_follow_a_renamed_folder() {
        let (dir, store) = setup();
        let [garage, inner, similar] = songs(&dir, ["Garage", "Garage/UK", "Garage 2"]);
        let id = store.create("Mix").unwrap().id;
        store.add_collections(&id, vec![format!("{garage}{}", std::path::MAIN_SEPARATOR), inner, similar.clone()]).unwrap();
        let to = dir.path().join("Music").join("Żar");
        store.folder_moved(Path::new(&garage), &to).unwrap();
        let text = |path: PathBuf| path.to_string_lossy().into_owned();
        assert_eq!(store.load(&id).unwrap().collections, [text(to.clone()), text(to.join("UK")), similar]);
    }

    #[test]
    fn collections_are_saved_once_and_survive_other_changes() {
        let (dir, store) = setup();
        let [a, b, techno, house] = songs(&dir, ["a.mp3", "b.mp3", "Techno ż", "House"]);
        let made = store.create("Sets").unwrap();
        let slash = format!("{techno}{}", std::path::MAIN_SEPARATOR);
        let list = store.add_collections(&made.id, vec![techno.clone(), house.clone(), slash.clone()]).unwrap();
        assert_eq!(list.collections, [techno.clone(), house.clone()]);
        let file = store.file(&made.id).unwrap();
        assert!(std::fs::read_to_string(&file).unwrap().contains(&format!("\n#PHAZMO-COLLECTION:{techno}\n")));

        // Every change of the rest of the playlist keeps them
        store.add(&made.id, vec![a.clone()]).unwrap();
        store.rename(&made.id, "Sets 2").unwrap();
        store.files_moved(&[(PathBuf::from(&a), PathBuf::from(&b))]).unwrap();
        let saved = store.list().unwrap().remove(0);
        assert_eq!((saved.name.as_str(), saved.tracks), ("Sets 2", vec![b]));
        assert_eq!(saved.collections, [techno.clone(), house.clone()]);

        store.remove_collection(&made.id, &slash).unwrap();
        assert_eq!(store.list().unwrap()[0].collections, [house]);
        for bad in ["Techno".to_string(), format!("{techno}\nx")] {
            assert!(store.add_collections(&made.id, vec![bad]).is_err());
        }
    }

    #[test]
    fn favorites_are_made_by_the_first_song_and_stay() {
        let (dir, store) = setup();
        let [a, b] = songs(&dir, ["a.mp3", "b.mp3"]);
        assert!(store.list().unwrap().is_empty());
        let list = store.toggle_favorite(a.clone()).unwrap();
        assert_eq!((list.id.as_str(), list.name.as_str(), &list.tracks), ("favorites", "Favorites", &vec![a.clone()]));
        assert!(dir.path().join("playlists/favorites.m3u8").exists());
        assert_eq!(store.toggle_favorite(b.clone()).unwrap().tracks, [a.clone(), b.clone()]);
        assert_eq!(store.toggle_favorite(a).unwrap().tracks, [b.clone()]);
        assert!(store.toggle_favorite("a.mp3".into()).is_err());

        for id in ["favorites", "Favorites"] {
            assert_eq!(store.delete(id).unwrap_err(), "Favorites cannot be deleted.");
            assert_eq!(store.rename(id, "x").unwrap_err(), "Favorites cannot be renamed.");
        }
        assert!(store.toggle_favorite(b).unwrap().tracks.is_empty());
        assert_eq!(store.list().unwrap()[0].name, "Favorites", "it stays when it is empty");
    }

    #[test]
    fn a_picture_stays_with_a_renamed_playlist_and_goes_with_a_deleted_one() {
        let (dir, store) = setup();
        let image = dir.path().join("mine.png");
        image::RgbImage::from_pixel(8, 8, image::Rgb([200, 0, 90])).save(&image).unwrap();
        let files = || std::fs::read_dir(dir.path().join("pictures")).unwrap().count();
        let id = store.create("Mix").unwrap().id;

        let first = store.set_picture(&id, Some(&image)).unwrap().picture.unwrap();
        let second = store.set_picture(&id, Some(&image)).unwrap().picture;
        assert_ne!(second.as_deref(), Some(first.as_str()));
        assert_eq!(files(), 1);
        store.rename(&id, "Other").unwrap();
        assert_eq!(store.list().unwrap()[0].picture, second);
        assert!(store.set_picture(&id, Some(Path::new("missing.png"))).is_err());
        assert_eq!(store.load(&id).unwrap().picture, second);

        assert_eq!(store.set_picture(&id, None).unwrap().picture, None);
        assert_eq!(files(), 0);
        store.set_picture(&id, Some(&image)).unwrap();
        store.delete(&id).unwrap();
        assert_eq!(files(), 0);
        assert!(store.set_picture(FAVORITES_ID, Some(&image)).is_err());
    }

    #[test]
    fn an_unreadable_playlist_does_not_hide_the_others() {
        let (dir, store) = setup();
        let [a] = songs(&dir, ["a.mp3"]);
        store.toggle_favorite(a).unwrap();
        // A folder under the name of a playlist can be listed but not read
        let id = uuid::Uuid::new_v4().simple().to_string();
        std::fs::create_dir(dir.path().join(format!("playlists/{id}.m3u8"))).unwrap();
        for _ in 0..2 {
            assert_eq!(store.list().unwrap().iter().map(|l| l.name.as_str()).collect::<Vec<_>>(), ["Favorites"]);
        }
        assert_eq!(json_file::notices().iter().filter(|n| n.contains(&id)).count(), 1);
    }

    #[test]
    fn the_window_gets_camel_case_fields() {
        let list = LocalPlaylist { id: "1".into(), name: "n".into(), tracks: vec!["t".into()], collections: vec!["c".into()], picture: None, updated_ms: 5 };
        let json = serde_json::to_value(list).unwrap();
        assert_eq!(json, serde_json::json!({ "id": "1", "name": "n", "tracks": ["t"], "collections": ["c"], "updatedMs": 5 }));
    }
}
