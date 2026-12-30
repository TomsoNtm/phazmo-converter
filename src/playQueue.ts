/** What plays next in the bottom player. No DOM here. */
import type { LibraryTrack } from "./types.ts";

export type LoopMode = "off" | "all" | "one";

/** What the Up Next drawer shows. The lists are copies. */
export interface QueueSnapshot {
  current: LibraryTrack | null;
  /** Added by hand, played first. */
  upNext: LibraryTrack[];
  /** The rest of the list being played, in the order it will play. */
  upcoming: LibraryTrack[];
  contextLabel: string;
}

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
  /** May come from Up Next, so it is not always the track at `place`. */
  private current: LibraryTrack | null = null;
  private label = "";

  /** The user started `item` from `list`. */
  start(item: LibraryTrack, list: LibraryTrack[]) {
    this.tracks = list.some((t) => t.path === item.path) ? [...list] : [item];
    this.place = item.path;
    this.onUpNext = false;
    this.current = item;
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
      return (this.current = this.upNext.shift()!);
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
    return this.goTo(order[index]);
  }

  private goTo(path: string): LibraryTrack | null {
    this.onUpNext = false;
    this.place = path;
    const found = this.tracks.find((t) => t.path === path) ?? null;
    if (found) this.current = found;
    return found;
  }

  /** Where the list comes from, such as "All Tracks" or the name of an album. */
  setContextLabel(label: string) {
    this.label = label;
  }

  contextLabel(): string {
    return this.label;
  }

  private upcoming(): LibraryTrack[] {
    const order = this.order;
    const byPath = new Map(this.tracks.map((t) => [t.path, t]));
    const rest = order.slice(this.place === null ? 0 : order.indexOf(this.place) + 1);
    return rest.filter((p) => p !== this.current?.path).flatMap((p) => byPath.get(p) ?? []);
  }

  snapshot(): QueueSnapshot {
    return { current: this.current, upNext: [...this.upNext], upcoming: this.upcoming(), contextLabel: this.label };
  }

  private isInUpNext(index: number) {
    return Number.isInteger(index) && index >= 0 && index < this.upNext.length;
  }

  removeUpNext(index: number): boolean {
    if (!this.isInUpNext(index)) return false;
    this.upNext.splice(index, 1);
    return true;
  }

  /** `toIndex` is the place the track has after the move. */
  moveUpNext(fromIndex: number, toIndex: number): boolean {
    if (!this.isInUpNext(fromIndex) || !this.isInUpNext(toIndex)) return false;
    this.upNext.splice(toIndex, 0, ...this.upNext.splice(fromIndex, 1));
    return true;
  }

  clearUpNext() {
    this.upNext = [];
  }

  /** Play this one now; the rest of Up Next and the place in the list stay. */
  jumpToUpNext(index: number): LibraryTrack | null {
    if (!this.isInUpNext(index)) return null;
    this.onUpNext = true;
    return (this.current = this.upNext.splice(index, 1)[0]);
  }

  /** `index` is in `snapshot().upcoming`. The tracks before it are skipped. */
  jumpToUpcoming(index: number): LibraryTrack | null {
    const target = this.upcoming()[index];
    return target ? this.goTo(target.path) : null;
  }

  /** New tags of files that are in the list. */
  refresh(fresh: LibraryTrack[]) {
    const byPath = new Map(fresh.map((t) => [t.path, t]));
    const swap = (t: LibraryTrack) => byPath.get(t.path) ?? t;
    this.tracks = this.tracks.map(swap);
    this.upNext = this.upNext.map(swap);
    if (this.current) this.current = swap(this.current);
  }

  rename(files: { path: string; newPath: string }[]) {
    const newPaths = new Map(files.filter((f) => f.path !== f.newPath).map((f) => [f.path, f.newPath]));
    if (newPaths.size === 0) return;
    const path = (p: string) => newPaths.get(p) ?? p;
    const move = (t: LibraryTrack) => (newPaths.has(t.path) ? { ...t, path: path(t.path) } : t);
    this.tracks = this.tracks.map(move);
    this.upNext = this.upNext.map(move);
    if (this.current) this.current = move(this.current);
    this.bag = this.bag?.map(path) ?? null;
    if (this.place !== null) this.place = path(this.place);
  }

  /** Forget a deleted file. The track before it becomes the place in the list. */
  remove(path: string) {
    if (this.place === path) this.place = this.order[this.order.indexOf(path) - 1] ?? null;
    this.tracks = this.tracks.filter((t) => t.path !== path);
    this.upNext = this.upNext.filter((t) => t.path !== path);
    this.bag = this.bag?.filter((p) => p !== path) ?? null;
    if (this.current?.path === path) this.current = null;
  }
}
