import { formatMs, parseTimeString } from "./text";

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

/** Length of the fades as they are heard and saved: each takes at most half of the clip. */
export function fadeLengths(start: number, end: number, fadeIn: number, fadeOut: number): { fadeIn: number; fadeOut: number } {
  const longest = Math.max(MIN_CLIP_SEC, end - start) * 0.5;
  const real = (sec: number) => (sec > MIN_FADE_SEC ? Math.min(sec, longest) : 0);
  return { fadeIn: real(fadeIn), fadeOut: real(fadeOut) };
}
/** The engine leaves out shorter fades. */
const MIN_FADE_SEC = 0.05;

/** Loudness factor of the fades at `sec`, from 0 to 1. */
export function fadeGain(sec: number, start: number, end: number, fadeInSec: number, fadeOutSec: number): number {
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
