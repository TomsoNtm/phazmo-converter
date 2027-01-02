/** Back and Forward through the places of the app, and the limits of the library folder. No DOM here. */

export interface NavPlace {
  tab: "home" | "library" | "settings";
  /** Empty for home/settings; folder path or "" for All Tracks in library. */
  dir: string;
  /** Virtual folder / playlist id (including "favorites"), or null. */
  playlistId: string | null;
  /** True when viewing All Tracks (recursive across library root). */
  allTracks: boolean;
  /** Where the list of the place was scrolled to when it was left. */
  scrollTop?: number;
}

export const NAV_HISTORY_LIMIT = 100;

/** Drive letter or network share: names are compared without case there. */
const isWindowsPath = (path: string) => /^(?:[a-z]:|[\\/]{2})/i.test(path);

/** The count of leading separators, then the names with the place where each one ends in `path`. */
function splitPath(path: string) {
  const lead = /^[\\/]*/.exec(path)![0].length;
  const names = [...path.matchAll(/[^\\/]+/g)].map((m) => ({ text: m[0], end: m.index + m[0].length }));
  return { lead, names };
}

/** Equal for two spellings of one folder: other separators, a trailing one, other case on Windows. */
function pathKey(path: string): string {
  const { lead, names } = splitPath(path);
  const key = "/".repeat(lead) + names.map((n) => n.text).join("/");
  return isWindowsPath(path) ? key.toLowerCase() : key;
}

/** How many folders `dir` lies below `root`: 0 for the root itself, -1 outside of it. */
function depthBelow(dir: string, root: string): number {
  // An empty root is no library folder, not one that holds everything
  if (!dir || !root) return -1;
  const here = splitPath(dir);
  const top = splitPath(root);
  if (here.lead !== top.lead || here.names.length < top.names.length) return -1;
  // ".." could lead out of the root again
  if (here.names.some((n) => n.text === "." || n.text === "..")) return -1;
  const fold = isWindowsPath(root) ? (s: string) => s.toLowerCase() : (s: string) => s;
  const isSame = top.names.every((n, i) => fold(n.text) === fold(here.names[i].text));
  return isSame ? here.names.length - top.names.length : -1;
}

/** True for the root itself and for every folder below it. */
export const isInsideRoot = (dir: string, root: string): boolean => depthBelow(dir, root) >= 0;

/** Folders between `root` and `dir`, as `Techno / 2024`; empty for the root itself and outside of it. */
export const folderBelow = (dir: string, root: string): string => {
  const depth = depthBelow(dir, root);
  return depth > 0 ? splitPath(dir).names.slice(-depth).map((n) => n.text).join(" / ") : "";
};

/** The folder above `dir`; null when `dir` is the root or outside of it, so Back stays in the library. */
export function parentInsideRoot(dir: string, root: string): string | null {
  if (depthBelow(dir, root) <= 0) return null;
  const { lead, names } = splitPath(dir);
  const parent = names.length > 1 ? dir.slice(0, names[names.length - 2].end) : dir.slice(0, lead);
  // "C:" alone means the current folder of the drive, not its root
  return /^[a-z]:$/i.test(parent) ? `${parent}${dir[parent.length]}` : parent;
}

/** The path of a folder or a file after the folder `from` has become `to`; the same path when it is not in there. */
export function movedPath(path: string, from: string, to: string): string {
  const depth = depthBelow(path, from);
  if (depth < 0) return path;
  const names = splitPath(path).names.slice(splitPath(path).names.length - depth).map((n) => n.text);
  return [to.replace(/[\\/]+$/, ""), ...names].join("\\");
}

const samePlace = (a: NavPlace, b: NavPlace) =>
  a.tab === b.tab && a.playlistId === b.playlistId && a.allTracks === b.allTracks && pathKey(a.dir) === pathKey(b.dir);

type PlaceCheck = (place: NavPlace) => boolean;

export class NavHistory {
  private places: NavPlace[] = [];
  private index = -1;

  /** The user went to `place`. What was ahead is dropped. */
  record(place: NavPlace) {
    const now = this.places[this.index];
    if (now && samePlace(now, place)) return;
    this.places.length = this.index + 1;
    this.places.push({ ...place });
    if (this.places.length > NAV_HISTORY_LIMIT) this.places.shift();
    this.index = this.places.length - 1;
  }

  /** Skips places that are gone, and those that would show the current one again. */
  private find(delta: -1 | 1, isValid?: PlaceCheck): number {
    for (let i = this.index + delta; i >= 0 && i < this.places.length; i += delta) {
      const place = this.places[i];
      if (!samePlace(place, this.places[this.index]) && (isValid?.(place) ?? true)) return i;
    }
    return -1;
  }

  /** Go back (-1) or forward (1); null, and no move, when there is nowhere to go. */
  step(delta: -1 | 1, isValid?: PlaceCheck): NavPlace | null {
    const found = this.find(delta, isValid);
    if (found < 0) return null;
    this.index = found;
    return this.current();
  }

  canBack(isValid?: PlaceCheck): boolean {
    return this.find(-1, isValid) >= 0;
  }

  canForward(isValid?: PlaceCheck): boolean {
    return this.find(1, isValid) >= 0;
  }

  current(): NavPlace | null {
    const place = this.places[this.index];
    return place ? { ...place } : null;
  }

  /** Call before leaving the current place, so that Back and Forward return to the same spot. */
  saveScroll(scrollTop: number) {
    const place = this.places[this.index];
    if (place && Number.isFinite(scrollTop)) place.scrollTop = Math.max(0, scrollTop);
  }

  /** Where the current place was left; 0 for one that was not scrolled. */
  scrollTop(): number {
    return this.places[this.index]?.scrollTop ?? 0;
  }

  /** A folder has another name now: Back and Forward still lead to it. */
  renameDir(from: string, to: string) {
    this.places = this.places.map((place) => ({ ...place, dir: movedPath(place.dir, from, to) }));
  }

  reset() {
    this.places = [];
    this.index = -1;
  }
}
