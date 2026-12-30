/** Folders kept by Phazmo, with Favorites: only lists of songs and collections, the files stay where they are. */
import { invoke } from "@tauri-apps/api/core";
import { placeInWindow } from "./contextMenu";
import { $ } from "./dom";
import { friendlyError } from "./errors";
import { forgetFolderColor } from "./folderColors";
import { FOLDER_ICON, PLUS_ICON } from "./icons";
import type { LocalPlaylist } from "./types";

interface PlaylistsHost {
  showToast(msg: string, opts?: { type?: "ok" | "error" | "info"; key?: string }): void;
  confirmDialog(opts: { title: string; detail: string; confirmLabel?: string; danger?: boolean }): Promise<boolean>;
  /** A folder has other content or another name, or is new. */
  onChange(id: string): void;
  onDelete(wasOpen: boolean): void;
}
let host: PlaylistsHost;

export const FAVORITES_ID = "favorites";
/** What goes into a folder. */
interface FolderContent { paths: string[]; dirs: string[] }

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
const collectionsText = (n: number) => `${n} ${n === 1 ? "collection" : "collections"}`;
const contentText = ({ paths, dirs }: FolderContent) =>
  [paths.length > 0 ? tracksText(paths.length) : "", dirs.length > 0 ? collectionsText(dirs.length) : ""].filter(Boolean).join(" · ");
const sizeOf = (p: LocalPlaylist) => p.tracks.length + p.collections.length;

/** The engine makes Favorites with its first song; until then it is shown empty. */
export const favorites = (): LocalPlaylist =>
  playlists.find((p) => p.id === FAVORITES_ID) ?? { id: FAVORITES_ID, name: "Favorites", tracks: [], collections: [], updatedMs: 0 };
export const userFolders = (): LocalPlaylist[] => playlists.filter((p) => p.id !== FAVORITES_ID);
export const folderById = (id: string): LocalPlaylist | null => [favorites(), ...userFolders()].find((p) => p.id === id) ?? null;
export const isFavorite = (path: string) => favoriteKeys.has(path.toLowerCase());

/** The folder that the Library shows; null for files of the disk. */
export const openPlaylist = (): LocalPlaylist | null => (openId ? folderById(openId) : null);
export function setOpenPlaylist(id: string | null) {
  openId = id;
}

function keep(lists: LocalPlaylist[]) {
  playlists = lists.map((p) => ({ ...p, collections: p.collections ?? [] }));
  favoriteKeys = new Set(favorites().tracks.map((t) => t.toLowerCase()));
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

function replace(changed: LocalPlaylist) {
  changes++;
  keep(playlists.some((p) => p.id === changed.id) ? playlists.map((p) => (p.id === changed.id ? changed : p)) : [...playlists, changed]);
  host.onChange(changed.id);
}

export async function toggleFavorite(path: string) {
  try {
    replace(await invoke<LocalPlaylist>("toggle_favorite_track", { path }));
  } catch (err) {
    host.showToast(`Favorites were not changed: ${friendlyError(err).text}`, { type: "error" });
  }
}

export async function deleteFolder(folder: LocalPlaylist) {
  if (!(await host.confirmDialog({
    title: "Delete Folder?",
    detail: `"${folder.name}" will be removed from the sidebar. Its ${contentText({ paths: folder.tracks, dirs: folder.collections }) || "content"} stay on the disk.`,
    confirmLabel: "Delete Folder",
    danger: true,
  }))) return;
  try {
    await invoke("delete_local_playlist", { id: folder.id });
  } catch (err) {
    host.showToast(`The folder was not deleted: ${friendlyError(err).text}`, { type: "error" });
    return;
  }
  forgetFolderColor(folder.id);
  const wasOpen = openId === folder.id;
  if (wasOpen) openId = null;
  changes++;
  keep(playlists.filter((p) => p.id !== folder.id));
  host.onDelete(wasOpen);
}

/** `image`: a file of the user, or null to take the picture off. */
export async function setFolderPicture(folder: LocalPlaylist, image: string | null) {
  replace(await invoke<LocalPlaylist>("set_local_playlist_picture", { id: folder.id, image }));
}

type Task = { kind: "new" } | { kind: "rename"; folder: LocalPlaylist } | { kind: "add"; content: FolderContent };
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
  count.textContent = String(sizeOf(folder));
  b.append(name, count);
  b.addEventListener("click", run);
  return b;
}

function openModal(next: Task) {
  task = next;
  modalTitle.textContent = { new: "New Folder", rename: "Rename Folder", add: "Add to Folder" }[task.kind];
  modalSub.textContent = task.kind === "add" ? contentText(task.content) : "Only a list: the files stay where they are";
  nameLabel.textContent = task.kind === "add" ? "OR A NEW FOLDER" : "NAME";
  nameInput.value = task.kind === "rename" ? task.folder.name : "";
  btnSave.textContent = { new: "CREATE", rename: "RENAME", add: "CREATE & ADD" }[task.kind];
  const content = task.kind === "add" ? task.content : null;
  pickList.classList.toggle("hidden", !content);
  pickList.replaceChildren(...(content
    ? [favorites(), ...userFolders()].map((p) => pickButton(p, () => { closePlaylistWindow(); addToFolder(p.id, content); }))
    : []));
  syncSave();
  modal.classList.remove("hidden");
  nameInput.focus();
  nameInput.select();
}

const syncSave = () => { btnSave.disabled = nameInput.value.trim() === ""; };

export const askForNewFolder = () => openModal({ kind: "new" });
export const askForNewName = (folder: LocalPlaylist) => openModal({ kind: "rename", folder });
export const askForPlaylist = (paths: string[], dirs: string[] = []) => openModal({ kind: "add", content: { paths, dirs } });

export async function addToFolder(id: string, { paths, dirs }: FolderContent) {
  const before = folderById(id);
  if (!before) return;
  try {
    let changed = before;
    if (dirs.length > 0) changed = await invoke<LocalPlaylist>("add_collections_to_local_playlist", { id, dirs });
    if (paths.length > 0) changed = await invoke<LocalPlaylist>("add_tracks_to_local_playlist", { id, paths });
    const added = { paths: changed.tracks.slice(before.tracks.length), dirs: changed.collections.slice(before.collections.length) };
    replace(changed);
    const isNew = added.paths.length + added.dirs.length > 0;
    host.showToast(isNew ? `Added ${contentText(added)} to "${changed.name}"` : `Already in "${changed.name}"`, { type: isNew ? "ok" : "info", key: "playlist" });
  } catch (err) {
    host.showToast(`Not added to the folder: ${friendlyError(err).text}`, { type: "error" });
  }
}

/** Takes tracks off the list of a folder. The files are not touched. */
async function removeTracks(folder: LocalPlaylist, paths: string[]) {
  try {
    // The answer of the disk may write a path in other letters than the list does
    const listed = folder.tracks.filter((t) => paths.some((p) => samePath(p, t)));
    replace(await invoke<LocalPlaylist>("remove_tracks_from_local_playlist", { id: folder.id, paths: listed }));
    host.showToast(`Removed ${tracksText(listed.length)} from "${folder.name}". The files stay on the disk`, { type: "ok", key: "playlist" });
  } catch (err) {
    host.showToast(`Not removed from the folder: ${friendlyError(err).text}`, { type: "error" });
  }
}

export async function removeFromOpenPlaylist(paths: string[]) {
  const folder = openPlaylist();
  if (folder) await removeTracks(folder, paths);
}

export async function removeCollection(id: string, dir: string) {
  try {
    const changed = await invoke<LocalPlaylist>("remove_collection_from_local_playlist", { id, dir });
    replace(changed);
    host.showToast(`Removed from "${changed.name}". The files stay on the disk`, { type: "ok", key: "playlist" });
  } catch (err) {
    host.showToast(`Not removed from the folder: ${friendlyError(err).text}`, { type: "error" });
  }
}

/** Renamed files keep their place in every folder. */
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

async function createFolder(name: string, content: FolderContent | null) {
  const made = await invoke<LocalPlaylist>("create_local_playlist", { name });
  replace(made);
  if (content) await addToFolder(made.id, content);
  else host.showToast(`Folder "${made.name}" is ready. Drag tracks and collections onto it`, { type: "ok", key: "playlist" });
}

async function save() {
  const name = nameInput.value.trim();
  if (!name) return;
  const now = task;
  btnSave.disabled = true;
  try {
    if (now.kind === "rename") replace(await invoke<LocalPlaylist>("rename_local_playlist", { id: now.folder.id, name }));
    else await createFolder(name, now.kind === "add" ? now.content : null);
    closePlaylistWindow();
  } catch (err) {
    host.showToast(`The folder was not saved: ${friendlyError(err).text}`, { type: "error" });
  } finally {
    syncSave();
  }
}

export const isFolderPopoverOpen = () => !popover.classList.contains("hidden");
export function closeFolderPopover() {
  popover.classList.add("hidden");
  popover.replaceChildren();
}

/** The + of a row: a click on a folder adds the tracks, or takes them out when all are there. */
export function openFolderPopover(anchor: Element, paths: string[]) {
  const { left, bottom } = anchor.getBoundingClientRect();
  const list = document.createElement("div");
  list.className = "folder-popover-list";
  const keys = paths.map((path) => path.toLowerCase());
  const hasAll = (p: LocalPlaylist) => {
    const listed = new Set(p.tracks.map((t) => t.toLowerCase()));
    return keys.every((key) => listed.has(key));
  };
  const fill = () => {
    list.replaceChildren(...userFolders().map((folder) => {
      const isIn = hasAll(folder);
      const b = document.createElement("button");
      b.type = "button";
      b.className = `dm-select-opt folder-pick${isIn ? " is-selected" : ""}`;
      b.setAttribute("aria-pressed", String(isIn));
      b.innerHTML = `${FOLDER_ICON}<span class="folder-pick-name"></span><span class="dm-select-check">✓</span>`;
      b.querySelector(".folder-pick-name")!.textContent = folder.name;
      b.addEventListener("click", async () => {
        b.disabled = true;
        await (isIn ? removeTracks(folder, paths) : addToFolder(folder.id, { paths, dirs: [] }));
        fill();
      });
      return b;
    }));
  };
  fill();

  const create = document.createElement("button");
  create.type = "button";
  create.className = "dm-select-opt folder-pick";
  create.innerHTML = `${PLUS_ICON}<span class="folder-pick-name">New Folder</span>`;
  create.addEventListener("click", () => {
    const input = document.createElement("input");
    input.className = "studio-in";
    input.type = "text";
    input.maxLength = 80;
    input.placeholder = "Folder name, then Enter";
    input.spellcheck = false;
    input.addEventListener("keydown", async (e) => {
      if (e.key !== "Enter" || !input.value.trim()) return;
      e.preventDefault();
      input.disabled = true;
      try {
        await createFolder(input.value.trim(), { paths, dirs: [] });
        input.replaceWith(create);
        fill();
      } catch (err) {
        input.disabled = false;
        host.showToast(`The folder was not saved: ${friendlyError(err).text}`, { type: "error" });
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
