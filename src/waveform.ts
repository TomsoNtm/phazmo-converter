/** Parts of the waveform picture shared by the deck and the Library trim window. */
import type { SharpCanvas } from "./canvas";
import type { HotCue, SpectralWave } from "./types";
import { formatMs, formatSec } from "./text.ts";

interface WaveRange { start: number; end: number; now: number }
/** The part of the recording that is on the screen, in seconds. */
interface WaveView { start: number; end: number; total: number }

const BAND_COLORS = { low: "#e78a53", mid: "#ffd5b8", high: "#5f8787" } as const;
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
  const slots = barSlots(w, dpr, bars.length);
  bars.forEach(({ level, bands }, i) => {
    let y = h;
    for (const name of ["low", "mid", "high"] as const) {
      const part = level * h * (bands ? bands[name] : name === "high" ? 1 : 0);
      ctx.fillStyle = BAND_COLORS[name];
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

/** Where the played bars end: the pixel between the last played one and the next, for a view of the whole recording. */
export function playedEdge({ w, dpr }: SharpCanvas, isSpectral: boolean, now: number, total: number): number {
  const { gap, count, barW } = waveBars(w, dpr, isSpectral);
  const played = Math.max(0, Math.min(count, Math.floor((now / Math.max(0.01, total)) * count + 0.5)));
  return played === count ? w : Math.max(0, Math.round(played * (barW + gap) - gap / 2));
}

/** Draws the visible part. `reveal` scales bar `i` of `count` during the opening animation. */
export function drawWave(canvas: SharpCanvas, src: WaveSource, view: WaveView, range: WaveRange, reveal?: (i: number, count: number) => number) {
  const { ctx, w, h, dpr } = canvas;
  const total = Math.max(0.01, view.total);
  const span = Math.max(0.01, view.end - view.start);
  const { spectral } = src;
  const { gap, count, barW } = waveBars(w, dpr, spectral !== null);
  // Runs for every bar of every frame, so nothing in the loop makes an object
  let from = 0, to = 0;
  const level = (values: number[]) => levelBetween(values, (from / total) * values.length, (to / total) * values.length);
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
      const color = isOutside ? "rgba(255, 255, 255, 0.10)" : isPlayed ? BAND_COLORS.low : BAND_COLORS.high;
      bar(x, (Math.max(4, level(src.bars)) / 100) * scale, color, 2 * dpr);
      continue;
    }
    const peak = Math.min(1, Math.max(0.02, level(spectral.peak)));
    const low = Math.max(0, level(spectral.low)), mid = Math.max(0, level(spectral.mid)), high = Math.max(0, level(spectral.high));
    const loudest = Math.max(1e-6, low, mid, high);
    const size = (peak * scale) / loudest;
    const lowMin = low === loudest ? 2 * dpr : 0, midMin = mid === loudest ? 2 * dpr : 0, highMin = high === loudest ? 2 * dpr : 0;
    ctx.globalAlpha = isOutside ? 0.16 : isPlayed ? 1 : 0.6;
    // The strongest band gives the outline, the others stand in front of it
    if (high > low && high > mid) bar(x, high * size, BAND_COLORS.high, highMin);
    if (low >= mid) {
      bar(x, low * size, BAND_COLORS.low, lowMin);
      if (high > mid && high <= low) bar(x, high * size, BAND_COLORS.high, highMin);
      bar(x, mid * size, BAND_COLORS.mid, midMin);
    } else {
      bar(x, mid * size, BAND_COLORS.mid, midMin);
      if (high > low && high <= mid) bar(x, high * size, BAND_COLORS.high, highMin);
      bar(x, low * size, BAND_COLORS.low, lowMin);
    }
    if (high <= low && high <= mid) bar(x, high * size, BAND_COLORS.high, highMin);
    bar(x, Math.min(peak, Math.max(0, level(spectral.rms))) * scale * 0.7, RMS_COLOR);
  }
  ctx.globalAlpha = 1;
}

export function drawPlayhead({ ctx, h, dpr }: SharpCanvas, x: number) {
  ctx.fillStyle = "#f4f4f6";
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
  ctx.strokeStyle = "rgba(231, 138, 83, 0.85)";
  ctx.lineWidth = Math.max(1.5, 1.5 * dpr);
  ctx.stroke(curve);
}

const BEATS_PER_BAR = 4;

const TICK_STEPS_SEC = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600];
const TICK_ROOM_PX = 62;
/** Seconds between two times under the waveform: as many as fit, always on round values. */
export function timeTickStep(spanSec: number, widthPx: number): number {
  const fits = (step: number) => (step / Math.max(0.01, spanSec)) * widthPx >= TICK_ROOM_PX;
  return TICK_STEPS_SEC.find(fits) ?? Math.ceil(((TICK_ROOM_PX / Math.max(1, widthPx)) * spanSec) / 3600) * 3600;
}

/** Times at the lower edge: 0:00, 1:00… closer together in a zoomed view. `liftPx` keeps them over the zoom bar. */
export function drawTimeAxis({ ctx, w, h, dpr }: SharpCanvas, view: WaveView, liftPx = 0) {
  const span = Math.max(0.01, view.end - view.start);
  const step = timeTickStep(span, w / dpr);
  const bottom = h - Math.round(liftPx * dpr);
  const px = Math.max(1, Math.round(dpr));
  ctx.font = `600 ${Math.round(9 * dpr)}px "Cascadia Mono", Consolas, monospace`;
  ctx.textBaseline = "alphabetic";
  ctx.lineJoin = "round";
  ctx.lineWidth = 3 * dpr;
  for (let i = Math.ceil(view.start / step); i * step <= Math.min(view.end, view.total); i++) {
    const x = Math.round(((i * step - view.start) / span) * w);
    ctx.fillStyle = "rgba(244, 244, 246, 0.30)";
    ctx.fillRect(x, bottom - Math.round(5 * dpr), px, Math.round(5 * dpr));
    const text = formatSec(i * step);
    const width = ctx.measureText(text).width;
    // A time that would be cut at the right edge is left out, the tick stays
    if (x + width + 6 * dpr > w) continue;
    ctx.textAlign = "left";
    ctx.strokeStyle = "rgba(10, 10, 13, 0.85)";
    ctx.strokeText(text, x + 4 * dpr, bottom - 3 * dpr);
    ctx.fillStyle = "rgba(201, 201, 206, 0.72)";
    ctx.fillText(text, x + 4 * dpr, bottom - 3 * dpr);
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
  ctx.fillStyle = `rgba(255, 213, 184, ${0.4 * left})`;
  ctx.fillRect(x - width / 2, 0, width, h);
}

const FLAG_PX = 12;
/** Line and flag of a cue on a picture of this size; `scale` is the number of its pixels in one CSS pixel. */
function cuePlace(cue: HotCue, view: WaveView, w: number, h: number, scale: number) {
  const size = Math.round(FLAG_PX * scale);
  const x = Math.round(((cue.startSec - view.start) / Math.max(0.01, view.end - view.start)) * w);
  return { x, flagX: x + size > w ? x - size : x, flagY: h - 2 * size, size };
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
export function snapToBeat(beats: number[], sec: number): number {
  const i = nearestBeat(beats, sec);
  return i >= 0 && Math.abs(beats[i] - sec) <= SNAP_MAX_SEC ? beats[i] : sec;
}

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
