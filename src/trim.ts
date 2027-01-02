import { formatMs, parseTimeString } from "./text.ts";

/** Rules shared by the deck and the Library trim window. The engine uses the same limits (ffmpeg.rs). */
export const MIN_CLIP_SEC = 0.1;
const TRIM_EPS_SEC = 0.0005;

export interface TrimEdits { trimStartSec?: number; trimEndSec?: number; fadeInSec?: number; fadeOutSec?: number }

export const isTrimmed = (start: number, end: number, total: number): boolean =>
  total > 0 && (start > TRIM_EPS_SEC || end < total - TRIM_EPS_SEC);

/** Only the points that really cut something. */
export const trimPoints = (start: number, end: number, total: number): TrimEdits => ({
  trimStartSec: start > TRIM_EPS_SEC ? start : undefined,
  trimEndSec: end < total - TRIM_EPS_SEC ? end : undefined,
});

export const clampStart = (sec: number, end: number): number => Math.max(0, Math.min(sec, end - MIN_CLIP_SEC));
export const clampEnd = (sec: number, start: number, total: number): number =>
  Math.min(total, Math.max(sec, start + MIN_CLIP_SEC));

/** Play starts from the beginning of the selection when less than this is left. */
const PLAY_AGAIN_SEC = 0.02;

/** Where a click puts the playhead. Never on the very end, because a player that is sent there reports `ended`. */
export const cursorAt = (sec: number, total: number): number => Math.max(0, Math.min(sec, total - PLAY_AGAIN_SEC));

/** Play starts at the playhead, also outside of the selection. Only from the end of the clip or of the file it starts over. */
export const playFrom = (cursor: number, start: number, end: number, total: number): number =>
  Math.abs(cursor - end) <= PLAY_AGAIN_SEC || cursor >= total - PLAY_AGAIN_SEC / 2 ? start : cursor;

/** The arrow keys stop at the edge of the part the playhead stands in. */
export const stepCursor = (cursor: number, step: number, start: number, end: number, total: number): number =>
  step < 0 ? Math.max(cursor < start ? 0 : start, cursor + step) : cursorAt(Math.min(cursor > end ? total : end, cursor + step), total);

/**
 * The selection with one edge set at `sec`. When that is on the other side of the other edge, the other one goes to its end
 * of the file. Null where no clip would be left.
 */
export function edgeAt(which: "start" | "end", sec: number, start: number, end: number, total: number): { start: number; end: number } | null {
  if (which === "start") {
    if (sec > total - MIN_CLIP_SEC) return null;
    return { start: Math.max(0, sec), end: sec > end - MIN_CLIP_SEC ? total : end };
  }
  if (sec < MIN_CLIP_SEC) return null;
  return { start: sec < start + MIN_CLIP_SEC ? 0 : start, end: sec >= total - PLAY_AGAIN_SEC ? total : sec };
}

/** How far before a new end the playhead is put, so that a playing deck runs into it. */
const BEFORE_END_SEC = 0.01;

/**
 * `edgeAt` with the playhead, for the deck and the trim window. `cursor` is where the playhead has to go so that it does not
 * stay outside of the edge that was moved; null when it can stay where it is. The whole result is null where no clip would be left.
 */
export function applyTrimEdge(
  range: { start: number; end: number }, which: "start" | "end", sec: number, duration: number, currentCursor: number,
): { start: number; end: number; cursor: number | null } | null {
  const next = edgeAt(which, sec, range.start, range.end, duration);
  if (!next) return null;
  let cursor: number | null = null;
  if (which === "start" && currentCursor < next.start) cursor = next.start;
  else if (which === "end" && currentCursor > next.end) cursor = Math.max(next.start, next.end - BEFORE_END_SEC);
  return { ...next, cursor };
}

/** Playback stops where it runs into the end of the selection, but not when the user has put it behind that end. */
export function createEndWatch() {
  let isBehind = false;
  return {
    /** The playhead was put somewhere. */
    place(sec: number, end: number) { isBehind = sec >= end; },
    /** The end was put on the playhead. */
    reset() { isBehind = false; },
    isReached(sec: number, end: number): boolean {
      if (sec < end) isBehind = false;
      return sec >= end && !isBehind;
    },
  };
}

/** The engine leaves out shorter fades. */
const MIN_FADE_SEC = 0.05;
const clipLength = (start: number, end: number) => Math.max(MIN_CLIP_SEC, end - start || 0);

/** Length of the fades as they are heard and saved: together they fit in the clip, and Fade In comes first. */
export function fadeLengths(start: number, end: number, fadeIn: number, fadeOut: number): { fadeIn: number; fadeOut: number } {
  const real = (sec: number, longest: number) => {
    const length = Math.min(sec, longest);
    return length > MIN_FADE_SEC ? length : 0;
  };
  const clip = clipLength(start, end);
  const first = real(fadeIn, clip);
  return { fadeIn: first, fadeOut: real(fadeOut, clip - first) };
}

/** Longest fade beside the other one, in the tenths of a second that the selects show. */
export const longestFade = (start: number, end: number, otherFade: number): number =>
  Math.max(0, Math.floor((clipLength(start, end) - (otherFade || 0)) * 10 + 1e-6) / 10);

const FADE_HANDLE_OFFSET_PX = 12;
const FADE_HANDLE_EDGE_PX = 7;
const FADE_HANDLE_GAP_PX = 14;
/** Where the two diamonds stand: beside the ends of their fades, always inside of the waveform and never on each other,
 * so that a fade over the whole clip can still be pulled back. */
export function fadeHandlePlaces(inPx: number, outPx: number, width: number): [number, number] {
  const last = width - FADE_HANDLE_EDGE_PX;
  const inside = (x: number) => Math.max(FADE_HANDLE_EDGE_PX, Math.min(last, x));
  const [a, b] = [inside(inPx + FADE_HANDLE_OFFSET_PX), inside(outPx - FADE_HANDLE_OFFSET_PX)];
  if (Math.abs(a - b) >= FADE_HANDLE_GAP_PX) return [a, b];
  let low = Math.min(a, b);
  if (low + FADE_HANDLE_GAP_PX > last) low = Math.max(a, b) - FADE_HANDLE_GAP_PX;
  return a <= b ? [low, low + FADE_HANDLE_GAP_PX] : [low + FADE_HANDLE_GAP_PX, low];
}

/** Loudness factor of the fades at `sec`, from 0 to 1. Outside of the selection nothing fades. */
export function fadeGain(sec: number, start: number, end: number, fadeInSec: number, fadeOutSec: number): number {
  if (sec < start || sec > end) return 1;
  const { fadeIn, fadeOut } = fadeLengths(start, end, fadeInSec, fadeOutSec);
  const up = fadeIn ? (sec - start) / fadeIn : 1;
  const down = fadeOut ? (end - sec) / fadeOut : 1;
  return Math.max(0, Math.min(1, up, down));
}

/** Shows a fade of any length in a select that lists only the common ones. */
export function setFadeValue(select: HTMLSelectElement, sec: number) {
  const value = String(Math.max(0, Math.round(sec * 10) / 10));
  if (![...select.options].some((o) => o.value === value)) {
    select.querySelector("option[data-custom]")?.remove();
    const option = new Option(`${value}s`, value);
    option.dataset.custom = "";
    const next = [...select.options].find((o) => Number(o.value) > Number(value));
    select.insertBefore(option, next ?? null);
  }
  select.value = value;
}

/** Alt+Left / Alt+Right move the last used handle; with Shift ten times further. */
export function nudgeSeconds(e: KeyboardEvent): number | null {
  if (!e.altKey || e.ctrlKey || e.metaKey || (e.key !== "ArrowLeft" && e.key !== "ArrowRight")) return null;
  return (e.key === "ArrowLeft" ? -1 : 1) * (e.shiftKey ? 0.1 : 0.01);
}

/** Turns a time label into an input. Leaving it without a change keeps the exact point. */
export function bindTimeEdit(el: HTMLElement, opts: { get: () => number | null; set: (sec: number) => void; redraw: () => void }) {
  el.addEventListener("click", () => {
    const current = opts.get();
    if (current === null || el.querySelector("input")) return;
    const shown = formatMs(current);
    const inp = document.createElement("input");
    inp.type = "text";
    inp.autocomplete = "off";
    inp.spellcheck = false;
    inp.className = "time-inline-input";
    inp.value = shown;
    inp.style.width = `${Math.max(9, shown.length + 1)}ch`;
    el.textContent = "";
    el.appendChild(inp);
    inp.focus();
    inp.select();
    inp.addEventListener("keydown", (ev) => {
      // Escape belongs to the field here, not to the window around it
      if (ev.key === "Enter" || ev.key === "Escape") ev.stopPropagation();
      if (ev.key === "Enter") { ev.preventDefault(); inp.blur(); }
      if (ev.key === "Escape") { inp.value = shown; inp.blur(); }
    });
    inp.addEventListener("blur", () => {
      const typed = inp.value.trim();
      inp.remove();
      const parsed = typed === shown ? null : parseTimeString(typed);
      if (parsed !== null) opts.set(parsed);
      opts.redraw();
    }, { once: true });
  });
}
