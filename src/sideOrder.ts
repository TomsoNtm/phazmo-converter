/** The order of folders and collections that the user set in the sidebar, kept in the window. No DOM here. */
import { dirKey } from "./text.ts";

const FOLDERS_KEY = "phazmo_folder_order";
const COLLECTIONS_KEY = "phazmo_collection_order";

function load(key: string): string[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
    return Array.isArray(saved) ? saved.filter((k) => typeof k === "string") : [];
  } catch {
    return [];
  }
}

/** A full storage only means that the order is not remembered. */
function save(key: string, order: string[]) {
  try {
    localStorage.setItem(key, JSON.stringify(order));
  } catch {}
}

/** Items that are not in `order` are new: they come first, as they were given. */
function inOrder<T>(items: T[], keyOf: (item: T) => string, order: string[]): T[] {
  const places = new Map(order.map((key, i) => [key, i]));
  const placeOf = (item: T) => places.get(keyOf(item)) ?? -1;
  return [...items].sort((a, b) => placeOf(a) - placeOf(b));
}

/** Puts `key` before another one, or at the end when `before` is null. The same array: nothing changes. */
export function moveKey(keys: string[], key: string, before: string | null): string[] {
  const from = keys.indexOf(key);
  if (from < 0 || before === key || (keys[from + 1] ?? null) === before) return keys;
  const others = keys.filter((k) => k !== key);
  const to = before === null ? others.length : others.indexOf(before);
  return to < 0 ? keys : [...others.slice(0, to), key, ...others.slice(to)];
}

/** The engine does not tell when a playlist of the user was made, so a new one is written down on top right away. */
export function orderFolders<T extends { id: string }>(folders: T[]): T[] {
  const saved = load(FOLDERS_KEY);
  const known = new Set(saved);
  const added = folders.map((f) => f.id).filter((id) => !known.has(id));
  if (added.length > 0) save(FOLDERS_KEY, [...added, ...saved]);
  return inOrder(folders, (f) => f.id, saved);
}

export const saveFolderOrder = (ids: string[]) => save(FOLDERS_KEY, ids);
export const forgetFolderPlace = (id: string) => save(FOLDERS_KEY, load(FOLDERS_KEY).filter((k) => k !== id));

const isIn = (root: string) => {
  const parent = dirKey(root);
  return (key: string) => key.slice(0, key.lastIndexOf("\\")) === parent;
};

/** `folders` are given newest first, and stay so until the user moves one. */
export const orderCollections = <T extends { path: string }>(folders: T[]): T[] =>
  inOrder(folders, (f) => dirKey(f.path), load(COLLECTIONS_KEY));

/** The order in another library folder is kept, the user may come back to it. */
export function saveCollectionOrder(root: string, paths: string[]) {
  const isHere = isIn(root);
  save(COLLECTIONS_KEY, [...paths.map(dirKey), ...load(COLLECTIONS_KEY).filter((key) => !isHere(key))]);
}

/** A renamed collection keeps its place. */
export function renameCollectionPlace(from: string, to: string) {
  const saved = load(COLLECTIONS_KEY);
  if (saved.includes(dirKey(from))) save(COLLECTIONS_KEY, saved.map((key) => (key === dirKey(from) ? dirKey(to) : key)));
}

/** Forgets deleted collections, so one downloaded again is new. An empty list may be a disk that did not answer. */
export function pruneCollectionOrder(root: string, paths: string[]) {
  const saved = load(COLLECTIONS_KEY);
  if (paths.length === 0 || saved.length === 0) return;
  const isHere = isIn(root);
  const present = new Set(paths.map(dirKey));
  const left = saved.filter((key) => present.has(key) || !isHere(key));
  if (left.length < saved.length) save(COLLECTIONS_KEY, left);
}
