/**
 * Centrifuge: the CD of the empty deck spins up, throws its characters over the whole left panel and they settle as
 * the new deck. Clear pulls the deck back into the CD, and another deck swirls into the next one.
 */
import "./deckTransition.css";
import { activeAccent } from "./accentTheme";
import { COLORS, DISC_CHARS, DISC_POINTS, discAngle, discCell, discRing, drawDisc, kickDisc, MONO, projectDisc, returnDisc, showDisc, takeDisc, turnDisc } from "./asciiArt";
import type { CoverMorph } from "./asciiCoverMorph";
import { fitCanvas } from "./canvas";
import { $, setText } from "./dom";

const DURATION_MS = 950;
/** The CD spins this fast while it throws its characters away. */
const LAUNCH_SPEED = 11;
/** The cover sharpens a bit slower than alone, in the tempo of this transition. */
const COVER_PACE = 1.25;
/** The glow behind the new header comes when the characters settle there, as a part of the time. */
const GLOW_AT = 0.7;
/** The big disc in flight: how flat it lies, and the distance of its grooves. */
const FLAT = 0.84;
const GROOVE = 31;

const [TEAL, AMBER, CREAM, GREY] = [0, 1, 2, 3];
const palette = () => [...COLORS.map((rgb) => `rgb(${rgb.join()})`), "#9696a0"];
const TAU = Math.PI * 2;

/** What fades in and out as one piece. */
const ITEMS = [
  ".idle-title", ".idle-sub", ".btn-browse-local", ".recent-head", ".recent-item",
  ".preview-art-wrap", ".preview-title", ".preview-artist", ".preview-stats-row",
  ".trim-bar", ".waveform-wrap", ".dj-row", ".trim-foot", ".meta-editor-bar", ".meta-field",
  ".playlist-counts", ".playlist-filter", ".playlist-actions", ".track-item-wrap", ".tracklist > .lib-empty",
].join();
/** Drawn with a dotted frame, and filled with dense characters. */
const FRAMED = ".btn-browse-local, .recent-item, .waveform-wrap, .track-item-wrap, .studio-in";
const FILLED = ".preview-art-wrap, .track-thumb, .play-btn, input[type=checkbox]:checked";

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const smooth = (v: number) => { const k = clamp01(v); return k * k * (3 - 2 * k); };
const mix = (a: number, b: number, k: number) => a + (b - a) * k;
/** The same pseudo-random number 0..1 for the same input, so a character stays the same between frames. */
const hash = (a: number, b = 0, c = 0) => {
  let h = Math.imul(a + 11, 374761393) ^ Math.imul(b + 7, 668265263) ^ Math.imul(c + 3, 1274126177);
  h = Math.imul(h ^ (h >>> 13), 1103515245);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};

// Every length and place here is in screen pixels from the corner of the panel
interface Item { el: HTMLElement; /** Its own opacity. */ base: number; /** 0..1 of it. */ shown: number; at: number }
interface Cell { index: number; x: number; y: number; char: number; color: number; alpha: number; item?: Item; /** Part of the time when it leaves or lands. */ at: number }
interface View { items: Item[]; cells: Cell[] }
interface Disc { x: number; y: number; w: number; h: number; cx: number; cy: number }
/** One end of a flight: a character of a view or a point of the CD. */
type Place = { cell: Cell } | { point: number };
interface Flight { from: Place; to: Place; start: number; end: number; isMain: boolean; seed: number }
interface Panel { w: number; h: number; dpr: number }
interface Run {
  panel: Panel; disc: Disc; from: View; to: View; flights: Flight[];
  /** When a point of the CD lets go and when it lands: it is in place before the first and after the second one. */
  leave: Float32Array; land: Float32Array;
  isLaunch: boolean; coverAt: number; clockMs: number; lastMs: number; oldReadout: string;
}

const visibleRect = (el: Element) => {
  const rect = el.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0 ? rect : null;
};

/** A picture of an element for the way out: no ids, no hidden parts, and of a long list only the rows on the screen. */
function copyLook(el: Element, bounds: DOMRect): Element {
  if (el instanceof HTMLImageElement || el instanceof HTMLCanvasElement) return copyPicture(el);
  const copy = el.cloneNode(false) as HTMLElement;
  copy.removeAttribute("id");
  const isList = el.classList.contains("tracklist");
  let hasRow = false;
  for (const child of el.childNodes) {
    if (!(child instanceof Element)) {
      copy.append(child.cloneNode());
      continue;
    }
    if (child.classList.contains("hidden")) continue;
    if (!isList) {
      copy.append(copyLook(child, bounds));
      continue;
    }
    const row = child.getBoundingClientRect();
    if (row.bottom <= bounds.top) continue;
    if (row.top >= bounds.bottom) break;
    const rowCopy = copyLook(child, bounds) as HTMLElement;
    if (!hasRow) rowCopy.style.marginTop = `${row.top - el.getBoundingClientRect().top}px`;
    hasRow = true;
    copy.append(rowCopy);
  }
  if (isList) copy.style.paddingRight = `${(el as HTMLElement).offsetWidth - el.clientWidth + parseFloat(getComputedStyle(el).paddingRight)}px`;
  if (el.classList.contains("waveform-wrap")) copy.style.height = `${(el as HTMLElement).offsetHeight}px`; // Its height hangs on the id
  return copy;
}

/** A copied <img> could load again, and a copied canvas is empty. */
function copyPicture(source: HTMLImageElement | HTMLCanvasElement): HTMLCanvasElement {
  const copy = document.createElement("canvas");
  copy.className = source.className;
  const rect = visibleRect(source);
  const [w, h] = source instanceof HTMLImageElement ? [source.naturalWidth, source.naturalHeight] : [source.width, source.height];
  if (!rect || !w || !h) return copy;
  const dpr = window.devicePixelRatio || 1;
  copy.width = Math.round(rect.width * dpr);
  copy.height = Math.round(rect.height * dpr);
  const scale = Math.min(w / rect.width, h / rect.height); // object-fit: cover
  const [cutW, cutH] = [rect.width * scale, rect.height * scale];
  copy.getContext("2d")?.drawImage(source, (w - cutW) / 2, (h - cutH) / 2, cutW, cutH, 0, 0, copy.width, copy.height);
  return copy;
}

function fade(item: Item, shown: number) {
  const next = Math.round(clamp01(shown) * 100) / 100;
  if (item.shown === next) return;
  item.shown = next;
  item.el.style.setProperty("opacity", String(next * item.base), "important");
}

/** `swap` draws the new deck; it runs at once, only the picture catches up with it, or nothing moves with `isInstant`. */
export function initDeckTransition(cover: CoverMorph, waveform: () => number[]): (swap: () => void, isInstant?: boolean) => void {
  const left = $<HTMLElement>("deck-left");
  const idleStage = $<HTMLDivElement>("idle-stage");
  const section = $<HTMLDivElement>("preview-section");
  const discSlot = $<HTMLCanvasElement>("ascii-cd-3d");
  const art = $<HTMLElement>("preview-art-wrap");
  const readout = $<HTMLSpanElement>("deck-range-readout");

  const layer = document.createElement("div");
  layer.className = "deck-fx hidden";
  layer.inert = true;
  const canvas = document.createElement("canvas");
  canvas.className = "deck-fx-canvas";
  const readoutBox = document.createElement("div");
  readoutBox.className = "panel-head deck-fx-readout";
  const readoutCopy = document.createElement("span");
  readoutCopy.className = "mono-dim";
  readoutBox.append(readoutCopy);
  // The CD has its own canvas and its usual drawing, so the change to the real one cannot be seen
  const discCopy = document.createElement("canvas");
  discCopy.className = "deck-fx-disc";
  layer.append(readoutBox, discCopy, canvas);
  left.after(layer);

  let run: Run | null = null;
  let seq = 0;
  /** Loose characters of the last picture, where a transition that interrupts this one starts. */
  let drawn: Cell[] = [];

  // Every character in every colour is drawn once, later it is only copied
  const atlas = document.createElement("canvas");
  let glyphW = 0, glyphH = 0, atlasAccent = "";
  const prepareAtlas = (dpr: number) => {
    const { cellW, cellH } = discCell(dpr);
    const accent = activeAccent().primary;
    if (glyphW === Math.ceil(cellW * 1.3) && atlasAccent === accent) return;
    atlasAccent = accent;
    const colors = palette();
    glyphW = Math.ceil(cellW * 1.3);
    glyphH = Math.ceil(cellH * 1.3);
    atlas.width = glyphW * DISC_CHARS.length;
    atlas.height = glyphH * colors.length;
    const ctx = atlas.getContext("2d")!;
    Object.assign(ctx, { font: `600 ${Math.round(cellH * 0.9)}px ${MONO}`, textAlign: "center", textBaseline: "middle" });
    colors.forEach((color, row) => {
      ctx.fillStyle = color;
      [...DISC_CHARS].forEach((char, i) => ctx.fillText(char, (i + 0.5) * glyphW, (row + 0.5) * glyphH));
    });
  };
  const put = (ctx: CanvasRenderingContext2D, x: number, y: number, char: number, color: number, alpha: number) => {
    if (alpha < 0.02) return;
    ctx.globalAlpha = Math.min(1, alpha);
    ctx.drawImage(atlas, char * glyphW, color * glyphH, glyphW, glyphH, Math.round(x - glyphW / 2), Math.round(y - glyphH / 2), glyphW, glyphH);
  };

  const shownView = () => [idleStage, section].find((el) => visibleRect(el)) ?? null;

  /** Puts the layer over the panel. */
  const place = (): Panel => {
    layer.classList.remove("hidden");
    Object.assign(layer.style, { left: `${left.offsetLeft}px`, top: `${left.offsetTop}px`, width: `${left.offsetWidth}px`, height: `${left.offsetHeight}px` });
    const dpr = window.devicePixelRatio || 1;
    prepareAtlas(dpr);
    return { w: left.offsetWidth * dpr, h: left.offsetHeight * dpr, dpr };
  };

  const measureDisc = (dpr: number): Disc => {
    const base = layer.getBoundingClientRect();
    const slot = discSlot.getBoundingClientRect();
    const x = Math.round((slot.left - base.left) * dpr), y = Math.round((slot.top - base.top) * dpr);
    Object.assign(discCopy.style, { left: `${slot.left - base.left}px`, top: `${slot.top - base.top}px`, width: `${slot.width}px`, height: `${slot.height}px` });
    const w = Math.round(slot.width * dpr), h = Math.round(slot.height * dpr);
    return { x, y, w, h, cx: x + w / 2, cy: y + h / 2 };
  };

  /** The parts of a view and the characters that stand for them, on the same grid as the CD. */
  const readView = (root: Element, { w, h, dpr }: Panel, disc: Disc): View => {
    const base = layer.getBoundingClientRect();
    const { cellW, cellH } = discCell(dpr);
    const gridX = disc.x % cellW - cellW, gridY = disc.y % cellH - cellH;
    const cols = Math.ceil((w - gridX) / cellW) + 1;
    const cells = new Map<number, Cell>();
    const items: Item[] = [];
    const bars = waveform();
    const local = (el: Element | Range) => {
      const rect = el.getBoundingClientRect();
      return { x: (rect.left - base.left) * dpr, y: (rect.top - base.top) * dpr, w: rect.width * dpr, h: rect.height * dpr };
    };
    const area = local(root);
    const list = root.querySelector(".tracklist");
    const listBottom = list && visibleRect(list) ? local(list).y + local(list).h : Infinity;
    const bottom = Math.min(h - 8 * dpr, area.y + area.h, listBottom);

    for (const el of root.querySelectorAll<HTMLElement>(ITEMS)) {
      const box = local(el);
      if (!box.w || !box.h || box.y + box.h <= 0) continue;
      if (box.y >= bottom) {
        if (el.classList.contains("track-item-wrap")) break; // The rest of the list lies below, and nothing follows it
        continue;
      }
      const listTop = list?.contains(el) ? local(list).y : 0;
      if (box.y + box.h <= listTop) continue;
      const item: Item = { el, base: Number(getComputedStyle(el).opacity), shown: 1, at: 0 };
      items.push(item);
      const add = (x: number, y: number, char: number, color: number, alpha: number) => {
        const col = Math.round((x - gridX) / cellW), row = Math.round((y - gridY) / cellH), index = row * cols + col;
        if (y > bottom || y < listTop || col < 0 || row < 0 || col >= cols || cells.has(index)) return;
        cells.set(index, { index, x: gridX + col * cellW, y: gridY + row * cellH, char, color, alpha, item, at: 0 });
      };
      const addText = (text: string, x: number, y: number, width: number, style: CSSStyleDeclaration) => {
        if (style.visibility === "hidden" || style.opacity === "0") return;
        const [r, g, b] = (style.color.match(/[\d.]+/g) ?? []).map(Number);
        const color = `${r}, ${g}, ${b}` === activeAccent().rgb ? AMBER : r > 190 && b > 170 ? CREAM : r > 200 ? AMBER : g > r + 20 ? TEAL : GREY;
        const count = Math.max(1, Math.round(width / cellW));
        for (let i = 0; i < count; i++) {
          if (/\s/.test(text[Math.floor(i / count * text.length)])) continue;
          add(x + (i + 0.5) * cellW, y, 4 + Math.floor(hash(i, text.length) * 5), color, color === GREY ? 0.6 : 0.95);
        }
      };

      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      const range = document.createRange();
      while (walker.nextNode()) {
        const text = walker.currentNode.textContent ?? "";
        if (!text.trim()) continue;
        range.selectNodeContents(walker.currentNode);
        const rect = local(range);
        if (!rect.w) continue;
        const parent = walker.currentNode.parentElement!;
        const frame = local(parent); // A long title ends with dots there
        addText(text, rect.x, rect.y + rect.h / 2, Math.min(rect.w, frame.x + frame.w - rect.x), getComputedStyle(parent));
      }
      const parts = <T extends Element>(selector: string) => [...(el.matches(selector) ? [el] : []), ...el.querySelectorAll(selector)] as unknown as T[];
      for (const input of parts<HTMLInputElement>("input.studio-in")) {
        const rect = local(input);
        const text = input.value || input.placeholder;
        const padding = 10 * dpr;
        if (rect.w && text) addText(text, rect.x + padding, rect.y + rect.h / 2, Math.min(rect.w - 2 * padding, text.length * 6.4 * dpr), getComputedStyle(input));
      }
      for (const part of parts(FILLED)) {
        const rect = local(part);
        for (let y = rect.y + cellH / 2; y < rect.y + rect.h; y += cellH) {
          for (let x = rect.x + cellW / 2; x < rect.x + rect.w; x += cellW) {
            const v = hash(Math.round(x), Math.round(y));
            add(x, y, 5 + Math.floor(v * 5), v > 0.75 ? CREAM : AMBER, 0.9);
          }
        }
      }
      if (el.classList.contains("waveform-wrap")) {
        for (let x = cellW; x < box.w - cellW; x += cellW) {
          const t = x / box.w;
          // The sound of a new track is not here yet
          const loud = bars.length ? bars[Math.floor(t * bars.length)] / 100 : 0.3 + 0.5 * Math.abs(Math.sin(t * 9.4) * Math.sin(t * 31)) + 0.2 * hash(Math.round(x));
          const half = clamp01(loud) * box.h * 0.4;
          for (let y = 0; y <= half; y += cellH) {
            for (const side of [-1, 1]) add(box.x + x, box.y + box.h / 2 + y * side, y > half - cellH ? 5 : 7, TEAL, 0.95);
          }
        }
      }
      for (const part of parts(FRAMED)) {
        const rect = local(part);
        if (!rect.w) continue;
        for (let x = 2 * dpr; x < rect.w; x += cellW) {
          add(rect.x + x, rect.y, 3, TEAL, 0.38);
          add(rect.x + x, rect.y + rect.h, 3, TEAL, 0.38);
        }
        for (let y = cellH; y < rect.h; y += cellH) {
          add(rect.x, rect.y + y, 2, TEAL, 0.45);
          add(rect.x + rect.w, rect.y + y, 2, TEAL, 0.45);
        }
      }
    }
    return { items, cells: [...cells.values()] };
  };

  const progress = (r: Run) => clamp01(r.clockMs / DURATION_MS);
  const isPointInPlace = (r: Run, point: number, p: number) => p < r.leave[point] || p >= r.land[point];

  /** Leaves a copy of the deck in the layer, together with what an interrupted transition has in the air. */
  const takeOldView = (root: HTMLElement, panel: Panel) => {
    const old = run;
    const p = old ? progress(old) : 0;
    const disc = old?.disc ?? (root === idleStage ? measureDisc(panel.dpr) : null)
      ?? { x: 0, y: 0, w: 0, h: 0, cx: panel.w / 2, cy: panel.h * 0.42 };
    const isInPlace = Uint8Array.from({ length: DISC_POINTS }, (_, point) => Number(old ? isPointInPlace(old, point, p) : root === idleStage));
    const view: View = { items: [], cells: old ? drawn : [] };
    if (old) {
      for (const item of old.from.items) {
        if (item.shown > 0.02) view.items.push({ ...item, base: item.base * item.shown, shown: 1 });
      }
    }
    if (!old || old.to.items.some((item) => item.shown > 0.02)) {
      const rect = root.getBoundingClientRect(), base = layer.getBoundingClientRect();
      const ghost = copyLook(root, left.getBoundingClientRect()) as HTMLElement;
      ghost.classList.add("deck-fx-ghost");
      Object.assign(ghost.style, { left: `${rect.left - base.left}px`, top: `${rect.top - base.top}px`, width: `${rect.width}px`, height: `${rect.height}px` });
      layer.append(ghost);
      const fresh = readView(ghost, panel, disc);
      const taken = new Set(view.cells.map((cell) => cell.index));
      view.items.push(...fresh.items);
      // Parts that are still more characters than picture have theirs in `drawn`
      view.cells = [...view.cells, ...fresh.cells.filter((cell) => cell.item!.base > 0.5 && !taken.has(cell.index))];
    }
    return { view, disc, isInPlace };
  };

  /** Pairs every character that leaves with a place where one lands. */
  const plan = ({ w, h }: Panel, disc: Disc, from: View, to: View, isInPlace: Uint8Array, toDisc: boolean) => {
    const far = Math.hypot(w, h) * 0.62;
    const leave = new Float32Array(DISC_POINTS).fill(-1);
    const land = new Float32Array(DISC_POINTS).fill(2);
    const points: number[] = [];
    if (disc.w) {
      const { light, nearest } = projectDisc(disc.w, disc.h, window.devicePixelRatio || 1);
      light.forEach((lum, cell) => { if (lum > 0) points.push(nearest[cell]); });
    }
    const sources: { place: Place; at: number }[] = from.cells.map((cell) => {
      cell.at = 0.03 + (toDisc ? 0.25 * Math.hypot(cell.x - disc.cx, cell.y - disc.cy) / far + 0.07 * hash(cell.index) : 0.2 * hash(cell.index));
      return { place: { cell }, at: cell.at };
    });
    // The rim lets go first, like on a disc that spins too fast
    isInPlace.forEach((is, point) => { if (is) leave[point] = 0.05 + 0.24 * (1 - discRing(point)) + 0.07 * hash(point, 3); });
    for (const point of points) if (isInPlace[point]) sources.push({ place: { point }, at: leave[point] });

    const targets: { place: Place; order: number }[] = to.cells.map((cell) => ({
      place: { cell },
      order: toDisc ? 0.72 + 0.28 * cell.y / h + 0.05 * hash(cell.index, 4) : 0.72 * cell.y / h + 0.28 * hash(cell.index, 4),
    }));
    if (toDisc) {
      land.forEach((_, point) => { land[point] = 0.44 + 0.36 * discRing(point); });
      for (const point of points) targets.push({ place: { point }, order: 0.68 * discRing(point) + 0.06 * hash(point, 6) });
    }
    sources.sort((a, b) => a.at - b.at);
    targets.sort((a, b) => a.order - b.order);

    const flights: Flight[] = [];
    const count = sources.length && targets.length ? Math.max(sources.length, targets.length) : 0;
    let lastTarget = -1;
    for (let i = 0; i < count; i++) {
      const source = sources[Math.floor(i * sources.length / count)];
      const target = Math.floor(i * targets.length / count);
      const { place } = targets[target];
      const end = Math.min(0.9, source.at + 0.44 + 0.1 * hash(i, 8));
      const isMain = target !== lastTarget;
      lastTarget = target;
      if (isMain && "point" in place) land[place.point] = end;
      else if (isMain && "cell" in place) place.cell.at = end;
      flights.push({ from: source.place, to: place, start: source.at, end, isMain, seed: i });
    }
    // A part changes into its characters, or back, when most of them are there
    for (const [view, spare] of [[from, 0.05], [to, 0.7]] as const) {
      const sums = new Map<Item, { sum: number; n: number }>();
      for (const { item, at } of view.cells) {
        if (!item) continue;
        const s = sums.get(item) ?? { sum: 0, n: 0 };
        sums.set(item, { sum: s.sum + at, n: s.n + 1 });
      }
      for (const item of view.items) {
        const s = sums.get(item);
        const mean = s ? s.sum / s.n : spare;
        item.at = view === from ? mean - (s ? 0.03 : 0) : Math.min(0.88, mean);
      }
    }
    return { flights, leave, land };
  };

  const draw = (r: Run, now: number) => {
    const screen = fitCanvas(canvas, layer);
    if (!screen) return;
    const { ctx, w, h } = screen;
    const { disc, from, to, leave, land } = r;
    const { dpr } = r.panel;
    const p = progress(r);
    const tick = Math.floor(now / 38);
    const spinAngle = discAngle();
    drawn = [];
    ctx.globalAlpha = 1;
    ctx.clearRect(0, 0, w, h);
    const putLoose = (cell: Cell, char: number, color: number, alpha: number) => {
      put(ctx, cell.x, cell.y, char, color, alpha);
      if (alpha >= 0.02) drawn.push({ ...cell, char, color, alpha, item: undefined });
    };

    for (const item of from.items) fade(item, 1 - smooth((p - item.at + 0.05) / 0.09));
    for (const item of to.items) fade(item, smooth((p - item.at) / 0.12));
    section.style.setProperty("--header-glow", smooth((p - GLOW_AT) / (1 - GLOW_AT)).toFixed(2));
    for (const cell of from.cells) {
      if (p < cell.at) putLoose(cell, cell.char, p > cell.at - 0.03 ? CREAM : cell.color, cell.alpha * (cell.item ? 1 - cell.item.shown : 1));
    }
    for (const cell of to.cells) {
      const age = p - cell.at;
      if (age < 0) continue;
      const alpha = 1 - (cell.item?.shown ?? 0);
      putLoose(cell, age < 0.03 ? 8 : cell.char, age < 0.05 ? CREAM : cell.color, age < 0.05 ? Math.max(alpha, 0.5) : alpha * cell.alpha);
    }

    const points = disc.w ? drawDisc(discCopy, (point) => (p >= land[point] && p - land[point] < 0.04 ? "flash" : isPointInPlace(r, point, p))) : null;
    const placeX = (place: Place) => ("cell" in place ? place.cell.x : disc.x + points!.x[place.point]) - disc.cx;
    const placeY = (place: Place) => (("cell" in place ? place.cell.y : disc.y + points!.y[place.point]) - disc.cy) / FLAT;

    // In flight the characters line up in grooves and catch the same turning light, so the whole panel becomes one big CD
    const pull = leave.some((at) => at >= 0) || land.some((at) => at <= 1) ? 0 : 0.5;
    const groove = GROOVE * dpr;
    r.flights.forEach((flight) => {
      const q = (p - flight.start) / (flight.end - flight.start);
      if (q <= 0 || q >= 1) return;
      const x0 = placeX(flight.from), y0 = placeY(flight.from), x1 = placeX(flight.to), y1 = placeY(flight.to);
      const r0 = Math.hypot(x0, y0), r1 = Math.hypot(x1, y1), a0 = Math.atan2(y0, x0);
      // Everything circles the way the CD spins, only a short way back is allowed
      const turn = ((Math.atan2(y1, x1) - a0 + 0.9) % TAU + TAU) % TAU - 0.9;
      const strength = flight.isMain ? 1 : 1 - q * q;
      const wobble = (hash(flight.seed, 5) - 0.5) * 9 * dpr;
      const glint = hash(flight.seed, 2) * 0.25;
      for (let trail = 2; trail >= 0; trail--) {
        const k = q - trail * 0.035;
        if (k <= 0) continue;
        const s = smooth(k), arc = Math.sin(Math.PI * k), hold = Math.pow(arc, 0.55);
        const free = mix(r0, r1, s) * (1 - pull * arc) + 14 * dpr * hold;
        const radius = mix(free, Math.max(1, Math.round(free / groove)) * groove + wobble, hold);
        const angle = a0 + turn * mix(k, s, 0.75);
        const light = Math.pow(0.5 + 0.5 * Math.cos(2 * (angle - spinAngle)), 2.2) * 0.85 + glint;
        const color = light > 0.72 ? CREAM : light > 0.36 ? AMBER : TEAL;
        const x = disc.cx + radius * Math.cos(angle), y = disc.cy + radius * Math.sin(angle) * FLAT;
        if (trail) {
          put(ctx, x, y, 3 - trail, color, (0.5 - trail * 0.15) * strength);
          continue;
        }
        putLoose({ index: -1 - flight.seed, x, y, char: 0, color, alpha: 0, at: 0 }, 3 + Math.floor(clamp01(light) * 5.9 + hash(flight.seed, tick)), color, (0.5 + light * 0.5) * strength);
      }
    });

    // The text on the panel itself stays as the app wrote it
    const goal = readout.textContent ?? "";
    const known = clamp01((p - 0.25) / 0.6);
    setText(readoutCopy, known <= 0 ? r.oldReadout : [...goal].map((char, i) =>
      char === " " || i < known * goal.length ? char : DISC_CHARS[3 + Math.floor(hash(i, Math.floor(now / 45)) * 7)]).join(""));
    if (p >= r.coverAt) {
      r.coverAt = Infinity;
      cover.release(true, COVER_PACE);
    }
  };

  /** Everything that a transition changed on the page goes back, at any moment of it. */
  const clearStage = () => {
    run?.to.items.forEach(({ el }) => el.style.removeProperty("opacity"));
    section.style.removeProperty("--header-glow");
    run = null;
  };
  const finish = () => {
    seq++;
    clearStage();
    returnDisc(); // Draws the CD first, so it is never seen with an old picture
    layer.querySelectorAll(".deck-fx-ghost").forEach((ghost) => ghost.remove());
    layer.classList.add("hidden");
    discCopy.width = discCopy.height = 0;
    left.classList.remove("is-morphing");
    canvas.width = canvas.height = 0;
    drawn = [];
    cover.release();
  };

  const start = (now: number) => {
    const mySeq = ++seq;
    const frame = (ms: number) => {
      if (mySeq !== seq || !run) return;
      const { panel } = run;
      const dpr = window.devicePixelRatio || 1;
      // Another tab, or a window of another size: the places are not true any more
      if (left.offsetWidth * dpr !== panel.w || left.offsetHeight * dpr !== panel.h || dpr !== panel.dpr) return finish();
      run.clockMs += Math.min(50, Math.max(0, ms - run.lastMs)); // A long task on the page must not eat the picture
      run.lastMs = Math.max(run.lastMs, ms);
      if (run.clockMs >= DURATION_MS) return finish();
      turnDisc(ms, run.isLaunch ? LAUNCH_SPEED : undefined);
      draw(run, ms);
      requestAnimationFrame(frame);
    };
    turnDisc(now);
    draw(run!, now); // Before the first paint, so the new deck does not blink
    requestAnimationFrame(frame);
  };

  // Windows' "no animations" setting is not asked on purpose, like for the CD of the empty deck
  return (swap, isInstant = false) => {
    const oldRoot = document.hidden || isInstant ? null : shownView();
    if (!oldRoot) {
      if (run) finish();
      swap();
      if (visibleRect(discSlot)) showDisc();
      return;
    }
    const oldGhosts = [...layer.querySelectorAll(".deck-fx-ghost")];
    const panel = place();
    const { view: from, disc: oldDisc, isInPlace } = takeOldView(oldRoot, panel);
    const oldReadout = run ? readoutCopy.textContent ?? "" : readout.textContent ?? "";
    oldGhosts.filter((ghost) => !from.items.some(({ el }) => ghost.contains(el))).forEach((ghost) => ghost.remove());
    clearStage();
    cover.hold();
    takeDisc();
    try {
      swap();
    } catch (err) {
      finish(); // Never leave the layer over a deck
      throw err;
    }

    const newRoot = shownView();
    if (!newRoot) return finish();
    const toDisc = newRoot === idleStage;
    const disc = toDisc ? measureDisc(panel.dpr) : oldDisc;
    if (toDisc) {
      cover.release(); // Nothing to wait for
      if (!isInPlace.some(Boolean)) kickDisc();
    }
    turnDisc(performance.now());
    const to = readView(newRoot, panel, disc);
    const flights = plan(panel, disc, from, to, isInPlace, toDisc);
    const artItem = to.items.find(({ el }) => el === art);
    discCopy.classList.toggle("hidden", !disc.w);
    left.classList.add("is-morphing");
    const base = layer.getBoundingClientRect(), head = readout.getBoundingClientRect();
    Object.assign(readoutBox.style, { top: `${head.top - base.top}px`, right: `${base.right - head.right}px` });
    const now = performance.now();
    run = { panel, disc, from, to, ...flights, isLaunch: !toDisc, coverAt: artItem ? artItem.at - 0.02 : 2, clockMs: 0, lastMs: now, oldReadout };
    start(now);
  };
}
