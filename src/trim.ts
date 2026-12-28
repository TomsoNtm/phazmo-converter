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
