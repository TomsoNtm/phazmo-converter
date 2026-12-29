/** What plays next in the bottom player. No DOM here. */
import type { LibraryTrack } from "./types.ts";

export type LoopMode = "off" | "all" | "one";

function shuffled<T>(list: T[]): T[] {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** The list is copied when a track is started, so opening another folder does not stop an album. */
export class PlayQueue {
  /** Played before the rest of the list. */
  upNext: LibraryTrack[] = [];
  private tracks: LibraryTrack[] = [];
  /** Shuffle: every path once, in the order they play. Null while shuffle is off. */
  private bag: string[] | null = null;
  /** The place in the list. A track from Up Next does not move it. */
  private place: string | null = null;
  private onUpNext = false;

  /** The user started `item` from `list`. */
  start(item: LibraryTrack, list: LibraryTrack[]) {
    this.tracks = list.some((t) => t.path === item.path) ? [...list] : [item];
    this.place = item.path;
    this.onUpNext = false;
    if (this.bag) this.setShuffle(true);
  }

  setShuffle(on: boolean) {
    const rest = this.tracks.map((t) => t.path).filter((p) => p !== this.place);
    this.bag = on ? [...(this.place ? [this.place] : []), ...shuffled(rest)] : null;
  }

  add(tracks: LibraryTrack[], first: boolean) {
    this.upNext = first ? [...tracks, ...this.upNext] : [...this.upNext, ...tracks];
  }

  private get order(): string[] {
    return this.bag ?? this.tracks.map((t) => t.path);
  }

  /** The next (1) or previous (-1) track; null when the list has ended. */
  move(delta: 1 | -1, loop: LoopMode, fromAutoEnd = false): LibraryTrack | null {
    if (delta > 0 && this.upNext.length > 0) {
      this.onUpNext = true;
      return this.upNext.shift()!;
    }
    let order = this.order;
    if (order.length === 0) return null;
    let index = this.place === null ? -1 : order.indexOf(this.place);
    // Previous after a track from Up Next goes back to where the list was left
    if (delta > 0 || !this.onUpNext || index < 0) index += delta;
    if (index >= order.length) {
      if (fromAutoEnd && loop === "off") return null;
      if (this.bag) {
        // All were played, so shuffle again, but do not repeat the last one at once
        const last = this.place;
        this.bag = shuffled(this.bag);
        if (this.bag.length > 1 && this.bag[0] === last) this.bag.push(this.bag.shift()!);
        order = this.bag;
      }
      index = 0;
    } else if (index < 0) {
      index = order.length - 1;
    }
    this.onUpNext = false;
    this.place = order[index];
    return this.tracks.find((t) => t.path === this.place) ?? null;
  }

  /** What Next would play, without moving. Null when that is not known yet. */
  peek(): LibraryTrack | null {
    if (this.upNext.length > 0) return this.upNext[0];
    const next = this.order[this.place === null ? 0 : this.order.indexOf(this.place) + 1];
    return this.tracks.find((t) => t.path === next) ?? null;
  }

  /** New tags of files that are in the list. */
  refresh(fresh: LibraryTrack[]) {
    const byPath = new Map(fresh.map((t) => [t.path, t]));
    const swap = (t: LibraryTrack) => byPath.get(t.path) ?? t;
    this.tracks = this.tracks.map(swap);
    this.upNext = this.upNext.map(swap);
  }

  rename(files: { path: string; newPath: string }[]) {
    const newPaths = new Map(files.filter((f) => f.path !== f.newPath).map((f) => [f.path, f.newPath]));
    if (newPaths.size === 0) return;
    const path = (p: string) => newPaths.get(p) ?? p;
    const move = (t: LibraryTrack) => (newPaths.has(t.path) ? { ...t, path: path(t.path) } : t);
    this.tracks = this.tracks.map(move);
    this.upNext = this.upNext.map(move);
    this.bag = this.bag?.map(path) ?? null;
    if (this.place !== null) this.place = path(this.place);
  }

  /** Forget a deleted file. The track before it becomes the place in the list. */
  remove(path: string) {
    if (this.place === path) this.place = this.order[this.order.indexOf(path) - 1] ?? null;
    this.tracks = this.tracks.filter((t) => t.path !== path);
    this.upNext = this.upNext.filter((t) => t.path !== path);
    this.bag = this.bag?.filter((p) => p !== path) ?? null;
  }
}
