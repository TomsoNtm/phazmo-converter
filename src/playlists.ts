/** Playlists of the user, with Favorites: only lists of songs, the files stay where they are. In the code they are also called folders. */
import { invoke } from "@tauri-apps/api/core";
import { placeInWindow } from "./contextMenu";
import { $ } from "./dom";
import { friendlyError } from "./errors";
import { folderColor, folderIconSvg, forgetFolderColor, getFolderIcon } from "./folderColors";
import { PLUS_ICON } from "./icons";
import { forgetFolderPlace, orderFolders, saveFolderOrder } from "./sideOrder";
import { dirKey } from "./text";
import type { LibraryFolder, LocalPlaylist } from "./types";

interface PlaylistsHost {
  showToast(msg: string, opts?: { type?: "ok" | "error" | "info"; key?: string; actionLabel?: string; onAction?: () => void; durationMs?: number }): void;
  confirmDialog(opts: { title: string; detail: string; confirmLabel?: string; danger?: boolean }): Promise<boolean>;
  /** Songs in a playlist, with those of folders that an older version kept in it */
  countOf(list: LocalPlaylist): number;
  /** Audio files in and below a folder of the disk; none when it cannot be read. */
  pathsInDir(dir: string): Promise<string[]>;
  /** A playlist has other content or another name, or is new. */
  onChange(id: string): void;
  onDelete(wasOpen: boolean): void;
  /** The open playlist has the same tracks in another order, which may not be on the disk yet. */
  onReorder(): void;
}
let host: PlaylistsHost;

export const FAVORITES_ID = "favorites";

let playlists: LocalPlaylist[] = [];
let openId: string | null = null;
let favoriteKeys = new Set<string>();

const modal = $<HTMLDivElement>("playlist-modal");
const modalTitle = $<HTMLDivElement>("pls-title");
const modalSub = $<HTMLDivElement>("pls-sub");
const pickList = $<HTMLDivElement>("pls-list");
const nameLabel = $<HTMLLabelElement>("pls-name-label");
const nameInput = $<HTMLInputElement>("pls-name");
const btnSave = $<HTMLButtonElement>("btn-pls-save");
const popover = $<HTMLDivElement>("folder-popover");

const samePath = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const tracksText = (n: number) => `${n} ${n === 1 ? "track" : "tracks"}`;
const isInDir = (path: string, dir: string) => dirKey(path).startsWith(`${dirKey(dir)}\\`);
const isInCollections = (list: LocalPlaylist, path: string) => list.collections.some((dir) => isInDir(path, dir));

/** The engine makes Favorites with its first song; until then it is shown empty. */
export const favorites = (): LocalPlaylist =>
  playlists.find((p) => p.id === FAVORITES_ID) ?? { id: FAVORITES_ID, name: "Favorites", tracks: [], collections: [], updatedMs: 0 };
export const userFolders = (): LocalPlaylist[] => playlists.filter((p) => p.id !== FAVORITES_ID);
export const folderById = (id: string): LocalPlaylist | null => [favorites(), ...userFolders()].find((p) => p.id === id) ?? null;
export const isFavorite = (path: string) => favoriteKeys.has(path.toLowerCase()) || isInCollections(favorites(), path);

/** The playlist that the Library shows; null for files of the disk. */
export const openPlaylist = (): LocalPlaylist | null => (openId ? folderById(openId) : null);
export function setOpenPlaylist(id: string | null) {
  openId = id;
}

function keep(lists: LocalPlaylist[]) {
  const all = lists.map((p) => ({ ...p, collections: p.collections ?? [] }));
  playlists = [...all.filter((p) => p.id === FAVORITES_ID), ...orderFolders(all.filter((p) => p.id !== FAVORITES_ID))];
  favoriteKeys = new Set(favorites().tracks.map((t) => t.toLowerCase()));
}

/** `ids` of all playlists of the user, in their new order. */
export function reorderFolders(ids: string[]) {
  saveFolderOrder(ids);
  keep(playlists);
}

/** Counts what the user has changed, so that an older answer of the disk does not take it back. */
let changes = 0;

/** Without an answer the lists stay as they were. */
export async function loadPlaylists() {
  let before: number;
  let all: LocalPlaylist[] | null;
  do {
    before = changes;
    all = await invoke<LocalPlaylist[] | null>("list_local_playlists").then((lists) => lists ?? []).catch(() => null);
  } while (before !== changes);
  if (all) keep(all);
  if (!openPlaylist()) openId = null;
}

function put(changed: LocalPlaylist) {
  changes++;
  keep(playlists.some((p) => p.id === changed.id) ? playlists.map((p) => (p.id === changed.id ? changed : p)) : [...playlists, changed]);
}

function replace(changed: LocalPlaylist) {
  put(changed);
  host.onChange(changed.id);
}

/** Older playlists may hold whole folders of the disk. Before a change their tracks go on the list, as the Library shows them.
 * A folder without an answer, for example on a drive that is not connected, stays as it is. */
async function flatten(list: LocalPlaylist): Promise<LocalPlaylist> {
  let flat = list;
  for (const dir of list.collections) {
    const paths = await host.pathsInDir(dir);
    if (paths.length === 0) continue;
    await invoke("add_tracks_to_local_playlist", { id: list.id, paths });
    flat = await invoke<LocalPlaylist>("remove_collection_from_local_playlist", { id: list.id, dir });
  }
  return flat;
}

export async function toggleFavorite(path: string) {
  const isWanted = !isFavorite(path);
  try {
    const flat = await flatten(favorites());
    const isListed = flat.tracks.some((t) => samePath(t, path));
    replace(isListed === isWanted ? flat : await invoke<LocalPlaylist>("toggle_favorite_track", { path }));
  } catch (err) {
    host.showToast(`Favorites were not changed: ${friendlyError(err).text}`, { type: "error" });
  }
}

export async function deleteFolder(folder: LocalPlaylist) {
  const count = host.countOf(folder);
  if (!(await host.confirmDialog({
    title: "Delete Playlist?",
    detail: `"${folder.name}" will be removed from the sidebar. ${count > 0 ? `Its ${tracksText(count)} ${count === 1 ? "stays" : "stay"} on the disk.` : "It is empty."}`,
    confirmLabel: "Delete Playlist",
    danger: true,
  }))) return;
  try {
    await invoke("delete_local_playlist", { id: folder.id });
  } catch (err) {
    host.showToast(`The playlist was not deleted: ${friendlyError(err).text}`, { type: "error" });
    return;
  }
  forgetFolderColor(folder.id);
  const wasOpen = openId === folder.id;
  if (wasOpen) openId = null;
  changes++;
  forgetFolderPlace(folder.id);
  keep(playlists.filter((p) => p.id !== folder.id));
  host.onDelete(wasOpen);
}

/** `image`: a file of the user, or null to take the picture off. */
export async function setFolderPicture(folder: LocalPlaylist, image: string | null) {
  replace(await invoke<LocalPlaylist>("set_local_playlist_picture", { id: folder.id, image }));
}

type Task = { kind: "new" } | { kind: "rename"; folder: LocalPlaylist } | { kind: "add"; paths: string[] }
  | { kind: "collection"; folder: LibraryFolder; rename: (name: string) => Promise<void> };
let task: Task = { kind: "new" };

export const isPlaylistWindowOpen = () => !modal.classList.contains("hidden");
export const closePlaylistWindow = () => modal.classList.add("hidden");

function pickButton(folder: LocalPlaylist, run: () => void): HTMLButtonElement {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "playlist-chip";
  const name = document.createElement("span");
  name.className = "playlist-chip-name";
  name.textContent = folder.name;
  const count = document.createElement("span");
  count.className = "playlist-chip-count";
  count.textContent = String(host.countOf(folder));
  b.append(name, count);
  b.addEventListener("click", run);
  return b;
}

function openModal(next: Task) {
  task = next;
  modalTitle.textContent = { new: "New Playlist", rename: "Rename Playlist", add: "Add to Playlist", collection: "Rename Collection" }[task.kind];
  modalSub.textContent = task.kind === "add" ? tracksText(task.paths.length) : task.kind === "collection" ? "Renames the folder on the disk" : "Only a list: the files stay where they are";
  nameLabel.textContent = task.kind === "add" ? "OR A NEW PLAYLIST" : "NAME";
  nameInput.value = task.kind === "rename" || task.kind === "collection" ? task.folder.name : "";
  btnSave.textContent = { new: "CREATE", rename: "RENAME", add: "CREATE & ADD", collection: "RENAME" }[task.kind];
  const paths = task.kind === "add" ? task.paths : null;
  pickList.classList.toggle("hidden", !paths);
  pickList.replaceChildren(...(paths
    ? [favorites(), ...userFolders()].map((p) => pickButton(p, () => { closePlaylistWindow(); addToFolder(p.id, paths); }))
    : []));
  syncSave();
  modal.classList.remove("hidden");
  nameInput.focus();
  nameInput.select();
}

const syncSave = () => { btnSave.disabled = nameInput.value.trim() === ""; };

export const askForNewFolder = () => openModal({ kind: "new" });
export const askForNewName = (folder: LocalPlaylist) => openModal({ kind: "rename", folder });
/** `rename` does the work; when it fails the window stays open with the error. */
export const askForCollectionName = (folder: LibraryFolder, rename: (name: string) => Promise<void>) => openModal({ kind: "collection", folder, rename });
export const askForPlaylist = (paths: string[]) => openModal({ kind: "add", paths });

/** Adds tracks at the end; those that are on the list already stay where they are. */
export async function addToFolder(id: string, paths: string[]) {
  const list = folderById(id);
  if (!list) return;
  try {
    const before = await flatten(list);
    const changed = await invoke<LocalPlaylist>("add_tracks_to_local_playlist", { id, paths });
    const added = changed.tracks.length - before.tracks.length;
    replace(changed);
    host.showToast(added > 0 ? `Added ${tracksText(added)} to "${changed.name}"` : `Already in "${changed.name}"`, { type: added > 0 ? "ok" : "info", key: "playlist" });
  } catch (err) {
    host.showToast(`Not added to the playlist: ${friendlyError(err).text}`, { type: "error" });
  }
}

const UNDO_MS = 10_000;

/** Puts removed tracks back in their old places; what was added since then stays at the end. */
async function putBack(id: string, removed: string[], order: string[]) {
  try {
    await invoke("add_tracks_to_local_playlist", { id, paths: removed });
    replace(await invoke<LocalPlaylist>("reorder_local_playlist", { id, tracks: order }));
  } catch (err) {
    host.showToast(`Not put back: ${friendlyError(err).text}`, { type: "error", key: "playlist" });
  }
}

/** Takes tracks off a playlist. The files are not touched. */
async function removeTracks(folder: LocalPlaylist, paths: string[]) {
  try {
    const flat = await flatten(folder);
    // The answer of the disk may write a path in other letters than the list does
    const listed = flat.tracks.filter((t) => paths.some((p) => samePath(p, t)));
    replace(listed.length === 0 ? flat : await invoke<LocalPlaylist>("remove_tracks_from_local_playlist", { id: folder.id, paths: listed }));
    if (listed.length === 0) host.showToast(`Nothing to remove from "${folder.name}"`, { type: "info", key: "playlist" });
    else {
      host.showToast(`Removed ${tracksText(listed.length)} from "${folder.name}". The files stay on the disk`, {
        type: "ok", key: "playlist", actionLabel: "Undo", onAction: () => { putBack(folder.id, listed, flat.tracks); }, durationMs: UNDO_MS,
      });
    }
  } catch (err) {
    host.showToast(`Not removed from the playlist: ${friendlyError(err).text}`, { type: "error" });
  }
}

/** The heart of many tracks at once. */
export const setFavorites = (paths: string[], isLiked: boolean) => (isLiked ? addToFolder(FAVORITES_ID, paths) : removeTracks(favorites(), paths));

export async function removeFromOpenPlaylist(paths: string[]) {
  const folder = openPlaylist();
  if (folder) await removeTracks(folder, paths);
}

/** A new list with the track of `fromIndex` at `toIndex`, which is its place afterwards. The same order for an index outside of the list. */
export function moveTrackInOrder(tracks: string[], fromIndex: number, toIndex: number): string[] {
  const moved = [...tracks];
  const isPlace = (i: number) => Number.isInteger(i) && i >= 0 && i < tracks.length;
  if (isPlace(fromIndex) && isPlace(toIndex)) moved.splice(toIndex, 0, ...moved.splice(fromIndex, 1));
  return moved;
}

/** Puts tracks of the open playlist in front of the track `before`, or at the end without it. The list shows it at once, the disk follows. */
export async function moveInOpenPlaylist(paths: string[], before: string | null) {
  const list = openPlaylist();
  if (!list) return;
  try {
    const flat = await flatten(list);
    let tracks = flat.tracks;
    const placeOf = (path: string) => tracks.findIndex((t) => samePath(t, path));
    for (const path of paths) {
      const from = placeOf(path);
      const next = before === null ? tracks.length : placeOf(before);
      // Without the track itself everything after it moves up by one
      if (from >= 0 && next >= 0) tracks = moveTrackInOrder(tracks, from, next > from ? next - 1 : next);
    }
    put({ ...flat, tracks });
    host.onReorder();
    put(await invoke<LocalPlaylist>("reorder_local_playlist", { id: list.id, tracks }));
  } catch (err) {
    host.showToast(`The new order was not saved: ${friendlyError(err).text}`, { type: "error" });
    await loadPlaylists();
  }
  host.onReorder();
}

/** Before files go from one folder to another: a playlist that holds their whole folder, made by an older version, would lose them.
 * It gets its tracks one by one first, and those follow the files. */
export async function keepInPlaylists(paths: string[], targetDir: string) {
  const leaves = (dir: string) => dirKey(targetDir) !== dirKey(dir) && !isInDir(targetDir, dir) && paths.some((path) => isInDir(path, dir));
  for (const list of playlists.filter((p) => p.collections.some(leaves))) put(await flatten(list));
}

/** Renamed files keep their place in every playlist. */
export async function renameInPlaylists(files: { path: string; newPath: string }[]) {
  const moved = new Map(files.filter((f) => f.path !== f.newPath).map((f) => [f.path.toLowerCase(), f.newPath]));
  if (moved.size === 0) return;
  // The engine may have done it already
  await loadPlaylists();
  for (const p of playlists) {
    const tracks = p.tracks.map((t) => moved.get(t.toLowerCase()) ?? t);
    if (tracks.every((t, i) => t === p.tracks[i])) continue;
    const id = p.id;
    try {
      // Tracks can only be added at the end, so the list is filled again in its order
      await invoke("remove_tracks_from_local_playlist", { id, paths: p.tracks });
      replace(await invoke<LocalPlaylist>("add_tracks_to_local_playlist", { id, paths: tracks }).catch(() => invoke<LocalPlaylist>("add_tracks_to_local_playlist", { id, paths: p.tracks })));
    } catch (err) {
      host.showToast(`"${p.name}" was not updated after the rename: ${friendlyError(err).text}`, { type: "error" });
    }
  }
}

async function createFolder(name: string, paths: string[] | null) {
  const made = await invoke<LocalPlaylist>("create_local_playlist", { name });
  replace(made);
  if (paths) await addToFolder(made.id, paths);
  else host.showToast(`Playlist "${made.name}" is ready. Drag tracks and collections onto it`, { type: "ok", key: "playlist" });
}

async function save() {
  const name = nameInput.value.trim();
  if (!name) return;
  const now = task;
  btnSave.disabled = true;
  try {
    if (now.kind === "rename") replace(await invoke<LocalPlaylist>("rename_local_playlist", { id: now.folder.id, name }));
    else if (now.kind === "collection") await now.rename(name);
    else await createFolder(name, now.kind === "add" ? now.paths : null);
    closePlaylistWindow();
  } catch (err) {
    host.showToast(`The ${now.kind === "collection" ? "collection was not renamed" : "playlist was not saved"}: ${friendlyError(err).text}`, { type: "error" });
  } finally {
    syncSave();
  }
}

export const isFolderPopoverOpen = () => !popover.classList.contains("hidden");
export function closeFolderPopover() {
  popover.classList.add("hidden");
  popover.replaceChildren();
}

/** The + of a row: a click on a playlist adds the tracks, or takes them out when all are there. */
export function openFolderPopover(anchor: Element, paths: string[]) {
  const { left, bottom } = anchor.getBoundingClientRect();
  const list = document.createElement("div");
  list.className = "folder-popover-list";
  const hasAll = (p: LocalPlaylist) => {
    const listed = new Set(p.tracks.map((t) => t.toLowerCase()));
    return paths.every((path) => listed.has(path.toLowerCase()) || isInCollections(p, path));
  };
  const fill = () => {
    list.replaceChildren(...userFolders().map((folder) => {
      const isIn = hasAll(folder);
      const b = document.createElement("button");
      b.type = "button";
      b.className = `dm-select-opt folder-pick${isIn ? " is-selected" : ""}`;
      b.setAttribute("aria-pressed", String(isIn));
      b.innerHTML = `${folderIconSvg(getFolderIcon(folder.id))}<span class="folder-pick-name"></span><span class="dm-select-check">✓</span>`;
      b.querySelector("svg")!.style.color = folderColor(folder.id);
      b.querySelector(".folder-pick-name")!.textContent = folder.name;
      b.addEventListener("click", async () => {
        b.disabled = true;
        await (isIn ? removeTracks(folder, paths) : addToFolder(folder.id, paths));
        fill();
      });
      return b;
    }));
  };
  fill();

  const create = document.createElement("button");
  create.type = "button";
  create.className = "dm-select-opt folder-pick";
  create.innerHTML = `${PLUS_ICON}<span class="folder-pick-name">New Playlist</span>`;
  create.addEventListener("click", () => {
    const input = document.createElement("input");
    input.className = "studio-in";
    input.type = "text";
    input.maxLength = 80;
    input.placeholder = "Playlist name, then Enter";
    input.spellcheck = false;
    input.addEventListener("keydown", async (e) => {
      if (e.key !== "Enter" || !input.value.trim()) return;
      e.preventDefault();
      input.disabled = true;
      try {
        await createFolder(input.value.trim(), paths);
        input.replaceWith(create);
        fill();
      } catch (err) {
        input.disabled = false;
        host.showToast(`The playlist was not saved: ${friendlyError(err).text}`, { type: "error" });
      }
    });
    create.replaceWith(input);
    input.focus();
  });
  const sep = document.createElement("div");
  sep.className = "lib-ctx-sep";
  popover.replaceChildren(list, ...(userFolders().length > 0 ? [sep] : []), create);
  popover.classList.remove("hidden");
  placeInWindow(popover, left, bottom + 4);
}

export function bindPlaylists(playlistsHost: PlaylistsHost) {
  host = playlistsHost;
  nameInput.addEventListener("input", syncSave);
  nameInput.addEventListener("keydown", (e) => { if (e.key === "Enter" && !btnSave.disabled) { e.preventDefault(); save(); } });
  btnSave.addEventListener("click", save);
  for (const id of ["btn-pls-close", "btn-pls-cancel"]) $<HTMLButtonElement>(id).addEventListener("click", closePlaylistWindow);
  modal.addEventListener("click", (e) => { if (e.target === modal) closePlaylistWindow(); });
  document.addEventListener("pointerdown", (e) => { if (!popover.contains(e.target as Node)) closeFolderPopover(); });
  window.addEventListener("resize", closeFolderPopover);
}
