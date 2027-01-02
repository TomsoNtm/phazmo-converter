/** Parts of the waveform picture shared by the deck and the Library trim window. */
import type { SharpCanvas } from "./canvas";
import type { HotCue, SpectralWave } from "./types";
import { formatMs, formatSec } from "./text.ts";
import { activeAccent, DEFAULT_ACCENT } from "./accentTheme.ts";

interface WaveRange { start: number; end: number; now: number }
/** The part of the recording that is on the screen, in seconds. */
export interface WaveView { start: number; end: number; total: number }

const HIGH_COLOR = "#5f8787";
/** An accent closer to the color of the highs than this would swallow them. Distance in RGB. */
const HIGH_CLASH = 70;

/** Low and middle follow the accent of the app. */
export function bandColors(): { low: string; mid: string; high: string } {
  const { primary, tint, rgb } = activeAccent();
  const [r, g, b] = rgb.split(", ").map(Number);
  const isClash = Math.hypot(r - 0x5f, g - 0x87, b - 0x87) < HIGH_CLASH;
  return { low: primary, mid: tint, high: isClash ? DEFAULT_ACCENT : HIGH_COLOR };
}
const RMS_COLOR = "rgba(255, 250, 245, 0.25)";
export const CUE_COLORS = ["#34d399", "#38bdf8", "#f472b6", "#fbbf24"] as const;

/** Level of the bins between two places given in bins (they may have a fraction). The loudest one wins, so no
 * peak gets lost when many bins share a bar; when a bar is narrower than a bin, neighbours are blended. */
export function levelBetween(values: ArrayLike<number>, from: number, to: number): number {
  const last = values.length - 1;
  if (last < 0) return 0;
  if (to - from <= 1) {
    const at = Math.max(0, Math.min(last, (from + to) / 2 - 0.5));
    const i = Math.floor(at);
    return values[i] + (values[Math.min(last, i + 1)] - values[i]) * (at - i);
  }
  let level = 0;
  for (let i = Math.max(0, Math.floor(from)); i <= Math.min(last, Math.ceil(to) - 1); i++) level = Math.max(level, values[i]);
  return level;
}

/** The answer of the engine, or null when it cannot be drawn. */
export function checkSpectral(wave: SpectralWave | null | undefined): SpectralWave | null {
  const count = wave?.peak?.length ?? 0;
  if (!wave || count < 2) return null;
  return [wave.low, wave.mid, wave.high, wave.rms].every((band) => band?.length === count) ? wave : null;
}

interface WaveSource {
  /** Bars from 0 to 100 */
  bars: number[];
  spectral: SpectralWave | null;
  /** Finer bins for a part of the recording; the bars inside of it are drawn from them. */
  detail?: SpectralWave | null;
}

interface SilhouetteBar {
  /** Height from 0 to 1 */
  level: number;
  /** Shares of the three bands, together 1; null without spectral data */
  bands: { low: number; mid: number; high: number } | null;
}

const SILHOUETTE_MIN = 0.12;
const SILHOUETTE_MAX = 0.9;

/** The whole track as `count` bars. Averages, because the peaks of a loud song are all equally high. Empty without data. */
export function silhouette({ bars, spectral }: WaveSource, count: number): SilhouetteBar[] {
  const source = spectral ? spectral.rms : bars;
  if (source.length === 0) return [];
  const mean = (values: number[], i: number) => {
    const from = Math.min(values.length - 1, Math.floor((i / count) * values.length));
    const part = values.slice(from, Math.max(from + 1, Math.floor(((i + 1) / count) * values.length)));
    return part.reduce((sum, v) => sum + Math.max(0, v), 0) / part.length;
  };
  const levels = Array.from({ length: count }, (_, i) => mean(source, i));
  const loudest = Math.max(...levels);
  return levels.map((value, i) => {
    // The power makes quiet parts stand out from loud ones
    const level = SILHOUETTE_MIN + (loudest > 0 ? (value / loudest) ** 1.5 : 0) * (SILHOUETTE_MAX - SILHOUETTE_MIN);
    if (!spectral) return { level, bands: null };
    const [low, mid, high] = [spectral.low, spectral.mid, spectral.high].map((band) => mean(band, i));
    const sum = low + mid + high;
    return { level, bands: sum > 0 ? { low: low / sum, mid: mid / sum, high: high / sum } : null };
  });
}

/** Places of `count` bars on whole pixels, so their edges stay sharp. */
export function barSlots(w: number, dpr: number, count: number): { x: number; width: number }[] {
  const gap = Math.max(2, Math.round(2 * dpr));
  const edge = (i: number) => Math.round((i * (w + gap)) / count);
  return Array.from({ length: count }, (_, i) => ({ x: edge(i), width: Math.max(1, edge(i + 1) - gap - edge(i)) }));
}

/** The bars of `silhouette`, in the same places as those of the equalizer. */
export function drawSilhouette({ ctx, w, h, dpr }: SharpCanvas, bars: SilhouetteBar[]) {
  ctx.clearRect(0, 0, w, h);
  const colors = bandColors();
  const slots = barSlots(w, dpr, bars.length);
  bars.forEach(({ level, bands }, i) => {
    let y = h;
    for (const name of ["low", "mid", "high"] as const) {
      const part = level * h * (bands ? bands[name] : name === "high" ? 1 : 0);
      ctx.fillStyle = colors[name];
      ctx.fillRect(slots[i].x, y - part, slots[i].width, part);
      y -= part;
    }
  });
}

/** Places of the bars on the waveform, in pixels of the canvas. */
function waveBars(w: number, dpr: number, isSpectral: boolean) {
  const gap = Math.max(1, Math.round((isSpectral ? 0.8 : 1.6) * dpr));
  // Thin bars for three bands; the old picture keeps its 128 wide ones
  const count = isSpectral ? Math.max(64, Math.floor(w / (Math.max(1, Math.round(2 * dpr)) + gap))) : 128;
  return { gap, count, barW: Math.max(1, (w - gap * (count - 1)) / count) };
}

/** Where the played bars end: the pixel between the last played one and the next. */
export function playedEdge({ w, dpr }: SharpCanvas, isSpectral: boolean, now: number, view: WaveView): number {
  const { gap, count, barW } = waveBars(w, dpr, isSpectral);
  const played = Math.max(0, Math.min(count, Math.floor(((now - view.start) / Math.max(0.01, view.end - view.start)) * count + 0.5)));
  return played === count ? w : Math.max(0, Math.round(played * (barW + gap) - gap / 2));
}

/** Draws the visible part. `reveal` scales bar `i` of `count` during the opening animation. */
export function drawWave(canvas: SharpCanvas, src: WaveSource, view: WaveView, range: WaveRange, reveal?: (i: number, count: number) => number) {
  const { ctx, w, h, dpr } = canvas;
  const total = Math.max(0.01, view.total);
  const span = Math.max(0.01, view.end - view.start);
  const { spectral, detail } = src;
  // The length by the player may differ by the padding of the file, which is a lot of pixels up close
  const wholeSec = spectral && Math.abs(spectral.durationSec - total) < 1 ? spectral.durationSec : total;
  const { gap, count, barW } = waveBars(w, dpr, spectral !== null);
  const colors = bandColors();
  // Runs for every bar of every frame, so nothing in the loop makes an object
  let from = 0, to = 0;
  /** Where the bins of the bar being drawn start, and how long all of them are */
  let binsFrom = 0, binsSec = wholeSec;
  const level = (values: number[]) =>
    levelBetween(values, ((from - binsFrom) / binsSec) * values.length, ((to - binsFrom) / binsSec) * values.length);
  const bar = (x: number, level: number, color: string, min = 0) => {
    const barH = Math.max(min, level * h * 0.8);
    if (barH <= 0) return;
    ctx.fillStyle = color;
    ctx.fillRect(x, (h - barH) / 2, barW, barH);
  };
  for (let i = 0; i < count; i++) {
    from = view.start + (i / count) * span;
    to = view.start + ((i + 1) / count) * span;
    const sec = (from + to) / 2;
    const isOutside = sec < range.start || sec > range.end;
    const isPlayed = sec <= range.now;
    const scale = reveal ? reveal(i, count) : 1;
    const x = i * (barW + gap);
    if (!spectral) {
      const color = isOutside ? "rgba(255, 255, 255, 0.10)" : isPlayed ? colors.low : colors.high;
      bar(x, (Math.max(4, level(src.bars)) / 100) * scale, color, 2 * dpr);
      continue;
    }
    const isFine = detail && from >= detail.startSec && to <= detail.startSec + detail.durationSec;
    const wave = isFine ? detail : spectral;
    binsFrom = isFine ? detail.startSec : 0;
    binsSec = isFine ? detail.durationSec : wholeSec;
    const peak = Math.min(1, Math.max(0.02, level(wave.peak)));
    const low = Math.max(0, level(wave.low)), mid = Math.max(0, level(wave.mid)), high = Math.max(0, level(wave.high));
    const loudest = Math.max(1e-6, low, mid, high);
    const size = (peak * scale) / loudest;
    const lowMin = low === loudest ? 2 * dpr : 0, midMin = mid === loudest ? 2 * dpr : 0, highMin = high === loudest ? 2 * dpr : 0;
    ctx.globalAlpha = isOutside ? 0.16 : isPlayed ? 1 : 0.6;
    // The strongest band gives the outline, the others stand in front of it
    if (high > low && high > mid) bar(x, high * size, colors.high, highMin);
    if (low >= mid) {
      bar(x, low * size, colors.low, lowMin);
      if (high > mid && high <= low) bar(x, high * size, colors.high, highMin);
      bar(x, mid * size, colors.mid, midMin);
    } else {
      bar(x, mid * size, colors.mid, midMin);
      if (high > low && high <= mid) bar(x, high * size, colors.high, highMin);
      bar(x, low * size, colors.low, lowMin);
    }
    if (high <= low && high <= mid) bar(x, high * size, colors.high, highMin);
    bar(x, Math.min(peak, Math.max(0, level(wave.rms))) * scale * 0.7, RMS_COLOR);
  }
  ctx.globalAlpha = 1;
}

export function drawPlayhead({ ctx, h, dpr }: SharpCanvas, x: number) {
  ctx.fillStyle = "#f2f1f5";
  ctx.fillRect(Math.round(x), 0, Math.max(1.5, 1.5 * dpr), h);
}

/** Translucent curve over the part that fades in or out. */
export function drawFade({ ctx, h, dpr }: SharpCanvas, x0: number, x1: number, isIn: boolean) {
  const curve = new Path2D();
  curve.moveTo(x0, isIn ? h : 0);
  curve.quadraticCurveTo(x0 + (x1 - x0) * (isIn ? 0.35 : 0.65), h * 0.25, x1, isIn ? 0 : h);
  const area = new Path2D(curve);
  area.lineTo(isIn ? x0 : x1, 0);
  ctx.fillStyle = "rgba(13, 12, 16, 0.52)";
  ctx.fill(area);
  ctx.strokeStyle = `rgba(${activeAccent().rgb}, 0.85)`;
  ctx.lineWidth = Math.max(1.5, 1.5 * dpr);
  ctx.stroke(curve);
}

const BEATS_PER_BAR = 4;

/** The closest view shows this much, whatever the length of the track. */
const CLOSEST_VIEW_SEC = 0.5;
export const maxZoomFor = (totalSec: number): number => Math.max(64, Math.min(4096, Math.ceil((totalSec || 0) / CLOSEST_VIEW_SEC)));
/** One notch of the wheel changes the zoom by this factor, so every notch feels the same at any zoom. */
const ZOOM_NOTCH = 1.45;
/** Share of the way that the zoom animation goes in one frame of a 60 Hz screen. */
const ZOOM_EASE = 0.24;
export const clampZoom = (zoom: number, totalSec: number): number => Math.max(1, Math.min(maxZoomFor(totalSec), zoom || 1));
/** Keeps a view inside of the recording. */
export function clampCenter(center: number, zoom: number, total: number): number {
  const half = total / zoom / 2;
  return Math.max(half, Math.min(total - half, center));
}

/** What is on the screen at this zoom. */
export function waveView(total: number, zoom: number, center: number): WaveView {
  if (total <= 0 || zoom <= 1.001) return { start: 0, end: total > 0 ? total : 1, total };
  const half = total / zoom / 2;
  const middle = clampCenter(center, zoom, total);
  return { start: Math.max(0, middle - half), end: Math.min(total, middle + half), total };
}

/** A notch of the wheel over the waveform: the new zoom, and the middle of the view that keeps the time under the
 * pointer (`ratio` from 0 at the left edge to 1) in its place. */
export function wheelZoom(view: WaveView, zoom: number, ratio: number, isIn: boolean): { zoom: number; center: number } {
  const next = clampZoom(isIn ? zoom * ZOOM_NOTCH : zoom / ZOOM_NOTCH, view.total);
  const span = view.total / next;
  const under = view.start + ratio * (view.end - view.start);
  return { zoom: next, center: clampCenter(under + (0.5 - ratio) * span, next, view.total) };
}

/** A step of the zoom animation, `frames` long in frames of 60 Hz: any screen gets to the same place in the same time. The zoom changes by an even factor, and the middle moves by the same share as the
 * width of the view: that keeps the time under the pointer in its place on the way too. */
export function stepZoom(zoom: number, center: number, targetZoom: number, targetCenter: number, frames = 1): { zoom: number; center: number } {
  const ease = 1 - (1 - ZOOM_EASE) ** frames;
  const next = zoom * (targetZoom / zoom) ** ease;
  const [from, to] = [1 / zoom, 1 / targetZoom];
  const share = Math.abs(to / from - 1) < 1e-6 ? ease : (1 / next - from) / (to - from);
  return { zoom: next, center: center + (targetCenter - center) * share };
}

/** Whether the zoom animation can jump to its end. Measured against what is on the screen, so that the last jump
 * stays under a few pixels at any zoom. */
export function isZoomSettled(zoom: number, targetZoom: number, center: number, targetCenter: number, total: number): boolean {
  return Math.abs(targetZoom - zoom) <= targetZoom * 0.002 && Math.abs(targetCenter - center) <= (total / targetZoom) * 0.002;
}

/** The thumb of the bar under a zoomed waveform stays wide enough to grab at any zoom. */
const MIN_THUMB_PCT = 4;
/** Place of that thumb in percent: at the ends of the bar for the ends of the recording. */
export function zoomThumb({ start, end, total }: WaveView): { left: number; width: number } {
  const hidden = total - (end - start);
  if (!(hidden > 0)) return { left: 0, width: 100 };
  const width = Math.min(100, Math.max(MIN_THUMB_PCT, ((end - start) / total) * 100));
  return { left: Math.max(0, Math.min(100 - width, (start / hidden) * (100 - width))), width };
}

/** The middle of the view for a thumb that was moved to `left`. */
export function centerFromThumb(left: number, view: WaveView): number {
  const span = view.end - view.start;
  const room = 100 - zoomThumb(view).width;
  const share = room > 0 ? Math.max(0, Math.min(1, left / room)) : 0;
  return share * Math.max(0, view.total - span) + span / 2;
}

/** A finer part of the waveform, with the times it was asked for: the file may end a little earlier. */
export interface WaveSlice { wave: SpectralWave; start: number; end: number }
/** Bins wider than this many pixels look like blocks. */
const WIDEST_BIN_PX = 2;
const SLICE_BINS = 2000;

/** Whether the bins of the whole recording are too wide for a view of `widthPx` CSS pixels, and the part to load when
 * `have` does not show it well either: the view with half of its width on both sides, so a small move needs nothing new. */
export function sliceFor(whole: SpectralWave, have: WaveSlice | null, view: WaveView, widthPx: number): { isNeeded: boolean; wanted: { start: number; end: number; bins: number } | null } {
  const span = view.end - view.start;
  const isFine = ({ peak, durationSec }: SpectralWave) => (peak.length / Math.max(0.01, durationSec)) * span >= widthPx / WIDEST_BIN_PX;
  if (span <= 0 || widthPx <= 0 || isFine(whole)) return { isNeeded: false, wanted: null };
  if (have && have.start <= view.start && have.end >= view.end && isFine(have.wave)) return { isNeeded: true, wanted: null };
  const [start, end] = [Math.max(0, view.start - span / 2), Math.min(view.total, view.end + span / 2)];
  return { isNeeded: true, wanted: { start, end, bins: Math.max(SLICE_BINS, Math.ceil(widthPx * 1.5)) } };
}

const TICK_STEPS_SEC = [0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600];
const TICK_ROOM_PX = 62;
/** Times with a fraction are short (without an hour), so they may stand closer. */
const FINE_TICK_ROOM_PX = 48;
/** Seconds between two times under the waveform: as many as fit, always on round values. */
export function timeTickStep(spanSec: number, widthPx: number, hasHours = false): number {
  const fits = (step: number) => (step / Math.max(0.01, spanSec)) * widthPx >= (step < 1 && !hasHours ? FINE_TICK_ROOM_PX : TICK_ROOM_PX);
  return TICK_STEPS_SEC.find(fits) ?? Math.ceil(((TICK_ROOM_PX / Math.max(1, widthPx)) * spanSec) / 3600) * 3600;
}

/** The times of a view, `widthPx` CSS pixels wide, with their texts: 0:05, or 0:05.9 and 0:05.95 up close. */
export function timeTicks(view: WaveView, widthPx: number): { sec: number; label: string }[] {
  const step = timeTickStep(Math.max(0.01, view.end - view.start), widthPx, view.end >= 3600);
  // Counted in whole steps: adding up fractions would drift and lose the tick at the edge
  const first = Math.ceil(view.start / step - 1e-6);
  const last = Math.floor(Math.min(view.end, view.total) / step + 1e-6);
  return Array.from({ length: Math.max(0, last - first + 1) }, (_, i) => {
    const sec = Math.round((first + i) * step * 1000) / 1000;
    return { sec, label: step >= 1 ? formatSec(sec) : formatMs(sec).slice(0, step < 0.1 ? -1 : -2) };
  });
}

/** Times at the lower edge: 0:00, 1:00… closer together in a zoomed view. `liftPx` keeps them over the zoom bar. */
export function drawTimeAxis({ ctx, w, h, dpr }: SharpCanvas, view: WaveView, liftPx = 0) {
  const span = Math.max(0.01, view.end - view.start);
  const bottom = h - Math.round(liftPx * dpr);
  const px = Math.max(1, Math.round(dpr));
  ctx.font = `600 ${Math.round(9 * dpr)}px "Cascadia Mono", Consolas, monospace`;
  ctx.textBaseline = "alphabetic";
  ctx.lineJoin = "round";
  ctx.lineWidth = 3 * dpr;
  let freeFrom = -Infinity;
  for (const { sec, label } of timeTicks(view, w / dpr)) {
    const x = Math.round(((sec - view.start) / span) * w);
    ctx.fillStyle = "rgba(244, 244, 246, 0.30)";
    ctx.fillRect(x, bottom - Math.round(5 * dpr), px, Math.round(5 * dpr));
    const width = ctx.measureText(label).width;
    // A time that would be cut at the right edge or cover the one before is left out, the tick stays
    if (x + width + 6 * dpr > w || x + 4 * dpr < freeFrom) continue;
    freeFrom = x + width + 8 * dpr;
    ctx.textAlign = "left";
    ctx.strokeStyle = "rgba(10, 10, 13, 0.85)";
    ctx.strokeText(label, x + 4 * dpr, bottom - 3 * dpr);
    ctx.fillStyle = "rgba(201, 201, 206, 0.72)";
    ctx.fillText(label, x + 4 * dpr, bottom - 3 * dpr);
  }
}

/** Beats between two lines, so that they never crowd: single beats, bars, then 4, 8, 16… bars. */
export function beatStride(beatPx: number): number {
  if (beatPx >= 7) return 1;
  let stride = BEATS_PER_BAR;
  while (stride * beatPx < 16) stride *= stride === BEATS_PER_BAR ? 4 : 2;
  return stride;
}

/** Faint beat lines, the first beat of each bar brighter. From far away only every 4th, 8th… bar has one. */
export function drawBeatGrid({ ctx, w, h, dpr }: SharpCanvas, beats: number[], view: WaveView) {
  if (beats.length < 2) return;
  const span = Math.max(0.01, view.end - view.start);
  const beatPx = ((beats[beats.length - 1] - beats[0]) / (beats.length - 1) / span) * w;
  if (!(beatPx > 0)) return;
  const stride = beatStride(beatPx / dpr);
  for (let i = 0; i < beats.length; i += stride) {
    if (beats[i] < view.start || beats[i] > view.end) continue;
    ctx.fillStyle = i % BEATS_PER_BAR === 0 ? "rgba(244, 244, 246, 0.24)" : "rgba(244, 244, 246, 0.10)";
    ctx.fillRect(Math.round(((beats[i] - view.start) / span) * w), 0, Math.max(1, Math.round(dpr)), h);
  }
}

/** A short, dim flash of the beat line that a handle was pulled to; `left` goes from 1 to 0. */
export function drawSnapFlash({ ctx, w, h, dpr }: SharpCanvas, sec: number, view: WaveView, left: number) {
  if (left <= 0 || sec < view.start || sec > view.end) return;
  const x = ((sec - view.start) / Math.max(0.01, view.end - view.start)) * w;
  const width = (2 + 4 * left) * dpr;
  ctx.fillStyle = `rgba(${activeAccent().tintRgb}, ${0.4 * left})`;
  ctx.fillRect(x - width / 2, 0, width, h);
}

const FLAG_PX = 12;
/** A zoomed view has a bar at the bottom and its times over it, so the flags move up by the same: `ZOOM_TRACK_PX` of waveZoom.ts, which imports this file. */
const ZOOMED_FLAG_LIFT_PX = 9;
const isZoomedView = ({ start, end, total }: WaveView) => total > (end - start) * 1.05;
/** Line and flag of a cue on a picture of this size; `scale` is the number of its pixels in one CSS pixel. */
function cuePlace(cue: HotCue, view: WaveView, w: number, h: number, scale: number) {
  const size = Math.round(FLAG_PX * scale);
  const x = Math.round(((cue.startSec - view.start) / Math.max(0.01, view.end - view.start)) * w);
  const lift = isZoomedView(view) ? Math.round(ZOOMED_FLAG_LIFT_PX * scale) : 0;
  return { x, flagX: x + size > w ? x - size : x, flagY: h - 2 * size - lift, size };
}

const inView = (cue: HotCue, view: WaveView) => cue.startSec >= view.start && cue.startSec <= view.end;

/** The cue whose flag is at this place, in CSS pixels. The one drawn last lies on top. */
export function hotCueAt(box: { width: number; height: number }, cues: HotCue[], view: WaveView, x: number, y: number): HotCue | undefined {
  return cues.filter((cue) => {
    if (!inView(cue, view)) return false;
    const { flagX, flagY, size } = cuePlace(cue, view, box.width, box.height, 1);
    return x >= flagX && x <= flagX + size && y >= flagY && y <= flagY + size;
  }).at(-1);
}

/** Hot cues: a line with a numbered flag. `accent` is 1 for a cue that was just pressed and falls to 0. */
export function drawHotCues({ ctx, w, h, dpr }: SharpCanvas, cues: HotCue[], view: WaveView, accent: (num: number) => number) {
  ctx.font = `700 ${Math.round(9 * dpr)}px "Cascadia Mono", Consolas, monospace`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  for (const cue of cues) {
    if (!inView(cue, view)) continue;
    const { x, flagX, flagY, size } = cuePlace(cue, view, w, h, dpr);
    const lit = accent(cue.num);
    const line = Math.max(1, Math.round((1.5 + 1.3 * lit) * dpr));
    ctx.fillStyle = CUE_COLORS[cue.num % CUE_COLORS.length];
    if (lit > 0) {
      const edge = 2 * dpr;
      ctx.globalAlpha = 0.28 * lit;
      ctx.fillRect(x - edge, 0, line + 2 * edge, h);
      ctx.fillRect(flagX - edge, flagY - edge, size + 2 * edge, size + 2 * edge);
      ctx.globalAlpha = 1;
    }
    ctx.fillRect(x, 0, line, h);
    ctx.fillRect(flagX, flagY, size, size);
    ctx.fillStyle = "#121113";
    ctx.fillText(String(cue.num + 1), flagX + size / 2, flagY + size / 2 + dpr * 0.5);
  }
}

/** Beats of the whole recording. The engine may know only some of them, so a steady tempo fills the rest. */
export function beatGrid(beatTimes: number[], bpm: number | null | undefined, firstBeat: number | null | undefined, total: number): number[] {
  const beats = beatTimes.filter((t) => Number.isFinite(t) && t >= 0 && t <= total);
  const step = bpm && bpm > 0 ? 60 / bpm : beats.length > 1 ? (beats[beats.length - 1] - beats[0]) / (beats.length - 1) : 0;
  if (step < 0.1) return beats;
  if (beats.length === 0) {
    if (firstBeat === null || firstBeat === undefined || firstBeat < 0) return [];
    beats.push(firstBeat);
  }
  const first = beats[beats.length - 1];
  for (let i = 1; first + i * step <= total; i++) beats.push(first + i * step);
  return beats;
}

/** Index of the closest beat; -1 without beats. */
export function nearestBeat(beats: number[], sec: number): number {
  if (beats.length === 0) return -1;
  let lo = 0;
  let hi = beats.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (beats[mid] < sec) lo = mid + 1;
    else hi = mid;
  }
  return lo > 0 && sec - beats[lo - 1] <= beats[lo] - sec ? lo - 1 : lo;
}

/** Further than this from any beat the magnet does not pull. */
const SNAP_MAX_SEC = 1;
/** `maxSec` narrows the reach of the magnet, for example to a few pixels of a zoomed view. */
export function snapToBeat(beats: number[], sec: number, maxSec = SNAP_MAX_SEC): number {
  const i = nearestBeat(beats, sec);
  return i >= 0 && Math.abs(beats[i] - sec) <= maxSec ? beats[i] : sec;
}

/** A dragged edge jumps to a beat only when it is this close to it on the screen, so the places between beats stay in reach. */
const SNAP_REACH_PX = 10;
export const snapReachSec = (viewSec: number, widthPx: number): number => (SNAP_REACH_PX / Math.max(1, widthPx)) * viewSec;

/** End of a loop of `bars` bars that starts at `start`; null when there is no room or no grid. */
export function endAfterBars(beats: number[], start: number, bars: number, total: number): number | null {
  const i = nearestBeat(beats, start);
  if (i < 0) return null;
  const target = beats[i + bars * BEATS_PER_BAR];
  const end = target === undefined ? NaN : start + (target - beats[i]);
  return end <= total + 0.05 ? Math.min(end, total) : null;
}

/** "8 bars", or "7.5 bars" when the clip does not end on one. Empty without a tempo. */
export function barsText(lengthSec: number, bpm: number | null | undefined): string {
  if (!bpm || bpm <= 0 || lengthSec <= 0) return "";
  const bars = (lengthSec * bpm) / 60 / BEATS_PER_BAR;
  // A tempo is rounded, so a long clip of whole bars may be off by a little
  const near = Math.round(bars);
  const shown = near >= 1 && Math.abs(bars - near) < 0.04 ? String(near) : bars.toFixed(1);
  return `${shown} ${shown === "1" ? "bar" : "bars"}`;
}

/** The pill under the waveform: "Clip: 8 bars · 0:15.4". */
export function clipText(lengthSec: number, bpm: number | null | undefined): string {
  const bars = barsText(lengthSec, bpm);
  return `Clip: ${bars ? `${bars} · ` : ""}${formatMs(lengthSec)}`;
}

const SILENT_BAR = 6;
/** The part between the first and the last audible bar, with a short margin. Null when there is none. */
export function withoutSilence(bars: number[], durationSec: number): { start: number; end: number } | null {
  const first = bars.findIndex((v) => v > SILENT_BAR);
  let last = bars.length - 1;
  while (last > 0 && bars[last] <= SILENT_BAR) last--;
  if (first < 0 || last <= first) return null;
  return {
    start: Math.max(0, (first / bars.length) * durationSec - 0.3),
    end: Math.min(durationSec, ((last + 1) / bars.length) * durationSec + 0.4),
  };
}
