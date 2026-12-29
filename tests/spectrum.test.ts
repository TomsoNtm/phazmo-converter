import { test } from "node:test";
import assert from "node:assert/strict";
import { EQ_BANDS, SpectrumMeter, type Spectrum } from "../src/spectrum.ts";

const RATE = 48_000;
/** A tone as the FFT shows it: a peak a few bins wide over digital silence. */
function tone(hz: number, db = -20, gain = 1): Spectrum {
  const bins = new Float32Array(1024).fill(-Infinity);
  const at = hz / (RATE / 2048);
  bins.forEach((_, i) => { if (Math.abs(i - at) < 2.5) bins[i] = db - 6 * (i - at) ** 2; });
  return { db: bins, sampleRate: RATE, gain };
}
const silence: Spectrum = { db: new Float32Array(1024).fill(-Infinity), sampleRate: RATE, gain: 1 };
const settled = (spectrum: Spectrum) => {
  const meter = new SpectrumMeter();
  for (let i = 0; i < 30; i++) meter.update(spectrum, 1 / 60);
  return meter;
};
const loudest = ({ levels }: SpectrumMeter) => levels.indexOf(Math.max(...levels));

test("low, middle and high tones light their own part of the equalizer", () => {
  const [low, mid, high] = [50, 1000, 10_000].map((hz) => loudest(settled(tone(hz))));
  assert.ok(low <= 4, `50 Hz: ${low}`);
  assert.ok(Math.abs(mid - 17) <= 1, `1 kHz: ${mid}`);
  assert.ok(Math.abs(high - 29) <= 1 && high < EQ_BANDS, `10 kHz: ${high}`);
});

test("the volume slider does not flatten the bars, and mute empties them", () => {
  const quiet = settled(tone(1000, -40, 0.1));
  const loud = settled(tone(1000, -20, 1));
  quiet.levels.forEach((level, i) => assert.ok(Math.abs(level - loud.levels[i]) < 0.001));
  assert.ok(settled(tone(1000, -20, 0)).levels.every((level) => level === 0));
});

test("silence falls to a clean zero", () => {
  const meter = settled(tone(1000));
  for (let i = 0; i < 180; i++) meter.update(silence, 1 / 60);
  assert.ok(meter.levels.every((level) => level === 0) && meter.peaks.every((peak) => peak === 0));
  assert.equal(meter.isMoving, false);
});

test("bars fall equally fast at 60 and 144 Hz", () => {
  const [slow, fast] = [60, 144].map((hz) => {
    const meter = settled(tone(1000));
    for (let i = 0; i < hz / 4; i++) meter.update(silence, 1 / hz);
    return meter.levels[loudest(meter)];
  });
  assert.ok(slow > 0.1 && Math.abs(slow - fast) < 0.01, `${slow} ${fast}`);
});

test("a peak waits, then falls faster and faster", () => {
  const meter = settled(tone(1000));
  const band = loudest(meter);
  const after = (ms: number) => { for (let i = 0; i < ms / 10; i++) meter.update(silence, 0.01); return meter.peaks[band]; };
  const top = meter.peaks[band];
  assert.equal(after(300), top);
  const [a, b, c] = [after(100), after(100), after(100)];
  assert.ok(top - a < a - b && a - b < b - c, [top, a, b, c].join());
});

test("a kick flashes once and not on a steady bass or a high tone", () => {
  const kicks = (at: (frame: number) => Spectrum) => {
    const meter = new SpectrumMeter();
    let count = 0;
    for (let i = 0; i < 120; i++) {
      const before = meter.kick;
      meter.update(at(i), 1 / 60);
      if (meter.kick > before) count++;
    }
    return count;
  };
  assert.equal(kicks((i) => tone(60, i % 30 < 4 ? -15 : -50)), 4);
  assert.equal(kicks(() => tone(60)), 1);
  assert.equal(kicks(() => tone(5000)), 0);
});
