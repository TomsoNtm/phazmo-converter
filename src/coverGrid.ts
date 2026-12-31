/** Sizes of the cover grid of the Library, the memory of covers that have loaded, and the gate that keeps the others from loading during a fast scroll. No DOM here. */

export const GRID_GAP_X = 14;
export const GRID_GAP_Y = 16;
/** Rows of cards that stand ready over and under the screen. */
export const GRID_SPARE_ROWS = 2;

export interface GridSize {
  columns: number;
  /** Side of a cover, which is the width of a card */
  tile: number;
  card: number;
  /** From the top of one row to the top of the next */
  step: number;
}

/** As many covers in a row as fit; `minTile` is the size chosen by the user, `meta` the height of the names under a cover. */
export function gridSize(width: number, minTile: number, meta: number): GridSize {
  const columns = Math.max(1, Math.floor((width + GRID_GAP_X) / (minTile + GRID_GAP_X)));
  const tile = width > 0 ? Math.floor((width - GRID_GAP_X * (columns - 1)) / columns) : minTile;
  const card = tile + Math.ceil(meta);
  return { columns, tile, card, step: card + GRID_GAP_Y };
}

/** Covers of 128 px are sharp on tiles up to this size, in pixels of the screen. The others come with 256. */
const SMALL_COVER_PX = 136;
export const isSmallCover = (tile: number, dpr: number) => Math.ceil(tile * dpr) <= SMALL_COVER_PX;

/** Whole pixels, so that the names stay sharp; the last column ends at the right edge. */
export const cardLeft = (column: number, width: number, { columns, tile }: GridSize): number =>
  columns > 1 ? Math.round((column * (width - tile)) / (columns - 1)) : 0;

/** Cards that are enough for every position of the list in a view of this height. */
export const cardsNeeded = (viewHeight: number, { columns, step }: GridSize): number =>
  (Math.ceil(viewHeight / step) + 1 + 2 * GRID_SPARE_ROWS) * columns;

const MAX_SEEN_THUMBS = 5000;
/** Addresses of covers that have loaded before, the oldest first. The browser still has them, so they need no waiting and no fade. */
const seenThumbs = new Set<string>();
export const hasSeenThumb = (url: string) => seenThumbs.has(url);
export function rememberSeenThumb(url: string) {
  seenThumbs.delete(url);
  seenThumbs.add(url);
  if (seenThumbs.size > MAX_SEEN_THUMBS) seenThumbs.delete(seenThumbs.values().next().value!);
}

/** Above the speed of a mouse wheel: only a throw of the scrollbar gets here. */
export const FAST_SCROLL_PX_S = 6000;
const SETTLE_MS = 50;
/** After a pause the time since the last move says nothing about the speed. */
const MAX_FRAME_MS = 100;

type Picture = Pick<HTMLImageElement, "src" | "isConnected">;

/** While the list flies by, new covers wait: only those still on the screen when it slows down are loaded. */
export class CoverGate {
  private waiting = new Map<Picture, string>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private lastPx = 0;
  private lastMs = -Infinity;

  /** Tells the position of the list, once for each drawn frame of a scroll. */
  moved(px: number, nowMs: number) {
    const ms = Math.max(1, Math.min(MAX_FRAME_MS, nowMs - this.lastMs));
    const speed = (Math.abs(px - this.lastPx) / ms) * 1000;
    this.lastPx = px;
    this.lastMs = nowMs;
    if (speed <= FAST_SCROLL_PX_S) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.open(), SETTLE_MS);
  }

  load(img: Picture, url: string) {
    if (this.timer === undefined || hasSeenThumb(url)) img.src = url;
    else this.waiting.set(img, url);
  }

  /** The picture is going to show something else. */
  cancel(img: Picture) {
    this.waiting.delete(img);
  }

  private open() {
    this.timer = undefined;
    const waiting = [...this.waiting];
    this.waiting.clear();
    for (const [img, url] of waiting) if (img.isConnected) img.src = url;
  }
}
