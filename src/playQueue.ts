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
  /** Shuffle: the round after this one, once the end of the list was asked for. */
  private nextBag: string[] | null = null;
  private loop: LoopMode = "off";
  /** The place in the list. A track from Up Next does not move it. */
  private place: string | null = null;
  private onUpNext = false;
  /** Already played from Up Next in this round, so the list skips them. */
  private playedAhead = new Set<string>();
  /** May come from Up Next, so it is not always the track at `place`. */
  private current: LibraryTrack | null = null;
  private label = "";

  /** The user started `item` from `list`. */
  start(item: LibraryTrack, list: LibraryTrack[]) {
    this.tracks = list.some((t) => t.path === item.path) ? [...list] : [item];
    this.place = item.path;
    this.onUpNext = false;
    this.playedAhead.clear();
    this.current = item;
    if (this.bag) this.setShuffle(true);
  }

  setShuffle(on: boolean) {
    const rest = this.tracks.map((t) => t.path).filter((p) => p !== this.place);
    this.nextBag = null;
    if (on) this.playedAhead.clear();
    this.bag = on ? [...(this.place ? [this.place] : []), ...shuffled(rest)] : null;
  }

  /** Only for what `snapshot` shows after the last track; `move` is told the mode by its caller. */
  setLoop(loop: LoopMode) {
    this.loop = loop;
  }

  add(tracks: LibraryTrack[], first: boolean) {
    this.upNext = first ? [...tracks, ...this.upNext] : [...this.upNext, ...tracks];
  }

  private get order(): string[] {
    return this.bag ?? this.tracks.map((t) => t.path);
  }

  /** The order after the last track. Shuffle again, but do not repeat the last one at once. */
  private nextRound(): string[] {
    if (!this.bag) return this.order;
    if (!this.nextBag) {
      this.nextBag = shuffled(this.bag);
      if (this.nextBag.length > 1 && this.nextBag[0] === this.bag.at(-1)) this.nextBag.push(this.nextBag.shift()!);
    }
    return this.nextBag;
  }

  private startNextRound(): string[] {
    const order = this.nextRound();
    if (this.bag) this.bag = order;
    this.nextBag = null;
    this.playedAhead.clear();
    return order;
  }

  private playFromUpNext(index: number): LibraryTrack {
    const [track] = this.upNext.splice(index, 1);
    this.onUpNext = true;
    this.playedAhead.add(track.path);
    return (this.current = track);
  }

  /** The next (1) or previous (-1) track; null when the list has ended. */
  move(delta: 1 | -1, loop: LoopMode, fromAutoEnd = false): LibraryTrack | null {
    if (delta > 0 && this.upNext.length > 0) return this.playFromUpNext(0);
    let order = this.order;
    if (order.length === 0) return null;
    let index = this.place === null ? -1 : order.indexOf(this.place);
    // Previous after a track from Up Next goes back to where the list was left
    if (delta > 0 || !this.onUpNext || index < 0) index += delta;
    if (delta > 0) while (index < order.length && this.playedAhead.has(order[index])) index++;
    if (index >= order.length) {
      if (fromAutoEnd && loop === "off") return null;
      order = this.startNextRound();
      index = 0;
    } else if (index < 0) {
      index = order.length - 1;
    }
    return this.goTo(order[index]);
  }

  private goTo(path: string): LibraryTrack | null {
    this.onUpNext = false;
    this.playedAhead.delete(path);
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

  /** `isNextRound`: the list has ended and starts again. */
  private upcoming(): { tracks: LibraryTrack[]; isNextRound: boolean } {
    const byPath = new Map(this.tracks.map((t) => [t.path, t]));
    // Tracks added by hand stand in Up Next, not here for the second time
    const added = new Set(this.upNext.map((t) => t.path));
    const tracksOf = (paths: string[]) => paths.filter((p) => p !== this.current?.path && !added.has(p)).flatMap((p) => byPath.get(p) ?? []);
    const { order } = this;
    const rest = order.slice(this.place === null ? 0 : order.indexOf(this.place) + 1);
    const tracks = tracksOf(rest.filter((p) => !this.playedAhead.has(p)));
    const isNextRound = tracks.length === 0 && this.loop === "all";
    return { tracks: isNextRound ? tracksOf(this.nextRound()) : tracks, isNextRound };
  }

  snapshot(): QueueSnapshot {
    return { current: this.current, upNext: [...this.upNext], upcoming: this.upcoming().tracks, contextLabel: this.label };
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
    return this.playFromUpNext(index);
  }

  /** `index` is in `snapshot().upcoming`. The tracks before it are skipped. */
  jumpToUpcoming(index: number): LibraryTrack | null {
    const { tracks, isNextRound } = this.upcoming();
    const target = tracks[index];
    if (!target) return null;
    if (isNextRound) this.startNextRound();
    return this.goTo(target.path);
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
    this.nextBag = this.nextBag?.map(path) ?? null;
    this.playedAhead = new Set([...this.playedAhead].map(path));
    if (this.place !== null) this.place = path(this.place);
  }

  /** Forget a deleted file. The track before it becomes the place in the list. */
  remove(path: string) {
    if (this.place === path) this.place = this.order[this.order.indexOf(path) - 1] ?? null;
    this.tracks = this.tracks.filter((t) => t.path !== path);
    this.upNext = this.upNext.filter((t) => t.path !== path);
    this.bag = this.bag?.filter((p) => p !== path) ?? null;
    this.nextBag = null;
    this.playedAhead.delete(path);
    if (this.current?.path === path) this.current = null;
  }
}
