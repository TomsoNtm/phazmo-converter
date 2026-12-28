/** Parts of the waveform picture shared by the deck and the Library trim window. */
import type { SharpCanvas } from "./canvas";

export interface WaveRange { start: number; end: number; now: number }

/** `bar` gives the time and the level (0-1) of a bar. */
export function drawWaveBars({ ctx, w, h, dpr }: SharpCanvas, count: number, gapPx: number, range: WaveRange, bar: (i: number) => [sec: number, level: number]) {
  const gap = Math.max(1, Math.round(gapPx * dpr));
  const barW = Math.max(1, (w - gap * (count - 1)) / count);
  for (let i = 0; i < count; i++) {
    const [sec, level] = bar(i);
    const barH = Math.max(2 * dpr, level * h * 0.74);
    ctx.fillStyle = sec < range.start || sec > range.end ? "rgba(255, 255, 255, 0.10)" : sec <= range.now ? "#e78a53" : "#5f8787";
    ctx.fillRect(i * (barW + gap), (h - barH) / 2, barW, barH);
  }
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
