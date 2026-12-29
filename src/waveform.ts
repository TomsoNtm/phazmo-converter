/** Parts of the waveform picture shared by the deck and the Library trim window. */
import type { SharpCanvas } from "./canvas";
import type { HotCue, SpectralWave } from "./types";

export interface WaveRange { start: number; end: number; now: number }
/** The part of the recording that is on the screen, in seconds. */
export interface WaveView { start: number; end: number; total: number }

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

export interface WaveSource {
  /** Bars from 0 to 100 */
  bars: number[];
  spectral: SpectralWave | null;
}

export interface SilhouetteBar {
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

/** Draws the visible part. `reveal` scales bar `i` of `count` during the opening animation. */
export function drawWave(canvas: SharpCanvas, src: WaveSource, view: WaveView, range: WaveRange, reveal?: (i: number, count: number) => number) {
  const { ctx, w, h, dpr } = canvas;
  const total = Math.max(0.01, view.total);
  const span = Math.max(0.01, view.end - view.start);
  const { spectral } = src;
  const gap = Math.max(1, Math.round((spectral ? 0.8 : 1.6) * dpr));
  // Thin bars for three bands; the old picture keeps its 128 wide ones
  const count = spectral ? Math.max(64, Math.floor(w / (Math.max(1, Math.round(2 * dpr)) + gap))) : 128;
  const barW = Math.max(1, (w - gap * (count - 1)) / count);
  const bar = (x: number, level: number, color: string, min = 0) => {
    const barH = Math.max(min, level * h * 0.8);
    if (barH <= 0) return;
    ctx.fillStyle = color;
    ctx.fillRect(x, (h - barH) / 2, barW, barH);
  };
  for (let i = 0; i < count; i++) {
    const from = view.start + (i / count) * span;
    const to = view.start + ((i + 1) / count) * span;
    const sec = (from + to) / 2;
    const isOutside = sec < range.start || sec > range.end;
    const isPlayed = sec <= range.now;
    const scale = reveal ? reveal(i, count) : 1;
    const x = i * (barW + gap);
    const level = (values: number[]) => levelBetween(values, (from / total) * values.length, (to / total) * values.length);
    if (!spectral) {
      const color = isOutside ? "rgba(255, 255, 255, 0.10)" : isPlayed ? BAND_COLORS.low : BAND_COLORS.high;
      bar(x, (Math.max(4, level(src.bars)) / 100) * scale, color, 2 * dpr);
      continue;
    }
    const peak = Math.min(1, Math.max(0.02, level(spectral.peak)));
    const bands = (["low", "mid", "high"] as const).map((name) => ({ name, value: Math.max(0, level(spectral[name])) }));
    const loudest = Math.max(1e-6, ...bands.map((b) => b.value));
    ctx.globalAlpha = isOutside ? 0.16 : isPlayed ? 1 : 0.6;
    // The strongest band gives the outline, the others stand in front of it
    bands.sort((a, b) => b.value - a.value);
    for (const { name, value } of bands) bar(x, peak * (value / loudest) * scale, BAND_COLORS[name], value === loudest ? 2 * dpr : 0);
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

/** Beat lines, the first beat of each bar brighter. When beats stand too close, only bars are drawn. */
export function drawBeatGrid({ ctx, w, h, dpr }: SharpCanvas, beats: number[], view: WaveView) {
  if (beats.length < 2) return;
  const span = Math.max(0.01, view.end - view.start);
  const beatPx = ((beats[beats.length - 1] - beats[0]) / (beats.length - 1) / span) * w;
  if (beatPx * BEATS_PER_BAR < 5 * dpr) return;
  const onlyBars = beatPx < 6 * dpr;
  for (let i = 0; i < beats.length; i++) {
    const isBar = i % BEATS_PER_BAR === 0;
    if ((onlyBars && !isBar) || beats[i] < view.start || beats[i] > view.end) continue;
    ctx.fillStyle = isBar ? "rgba(244, 244, 246, 0.34)" : "rgba(244, 244, 246, 0.13)";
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
