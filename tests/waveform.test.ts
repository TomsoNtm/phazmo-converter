import test from "node:test";
import assert from "node:assert/strict";
import { barsText, beatGrid, beatStride, checkSpectral, clipText, endAfterBars, hotCueAt, levelBetween, nearestBeat, silhouette, snapToBeat, timeTickStep, withoutSilence } from "../src/waveform.ts";

test("silence at both ends is cut with a short margin", () => {
  const bars = [0, 2, 50, 80, 6, 40, 3, 0, 0, 0];
  const loud = withoutSilence(bars, 100)!;
  assert.equal(loud.start.toFixed(3), "19.700");
  assert.equal(loud.end.toFixed(3), "60.400");
  assert.deepEqual(withoutSilence([50, 50], 10), { start: 0, end: 10 });
  assert.equal(withoutSilence([0, 6, 3], 10), null);
  assert.equal(withoutSilence([], 10), null);
});

test("a wide bar keeps the loudest bin and a narrow one has no steps", () => {
  const bins = [0, 0, 9, 0, 0, 0];
  assert.equal(levelBetween(bins, 0, 3), 9);
  assert.equal(levelBetween(bins, 3, 6), 0);
  assert.equal(levelBetween(bins, 2.4, 2.6), 9);
  assert.equal(levelBetween(bins, 2.9, 3.1), 4.5);
  assert.equal(levelBetween(bins, 5.8, 6), 0);
  assert.equal(levelBetween([], 0, 1), 0);
});

test("a damaged spectral answer is not drawn", () => {
  const ok = { low: [0, 1], mid: [0, 1], high: [0, 1], rms: [0, 1], peak: [0, 1], durationSec: 2 };
  assert.equal(checkSpectral(ok), ok);
  assert.equal(checkSpectral({ ...ok, high: [1] }), null);
  assert.equal(checkSpectral({ ...ok, peak: [] }), null);
  assert.equal(checkSpectral(null), null);
});

test("the beat grid is filled up to the end of the track", () => {
  assert.deepEqual(beatGrid([], 120, 0.5, 2.6), [0.5, 1, 1.5, 2, 2.5]);
  assert.deepEqual(beatGrid([0.1, 0.6], 120, 0.1, 2), [0.1, 0.6, 1.1, 1.6]);
  assert.deepEqual(beatGrid([], 120, null, 10), []);
  assert.deepEqual(beatGrid([1, 2], undefined, null, 4), [1, 2, 3, 4]);
});

test("snap and bar lengths follow the grid", () => {
  const beats = beatGrid([], 120, 0, 20);
  assert.equal(nearestBeat(beats, 1.2), 2);
  assert.equal(snapToBeat(beats, 1.3), 1.5);
  assert.equal(snapToBeat([], 1.3), 1.3);
  assert.equal(snapToBeat([10], 1.3), 1.3);
  assert.equal(endAfterBars(beats, 1, 4, 20), 9);
  assert.equal(endAfterBars(beats, 15, 4, 20), null);
  assert.equal(endAfterBars([], 0, 4, 20), null);
});

test("the silhouette keeps the shape of the track", () => {
  assert.deepEqual(silhouette({ bars: [], spectral: null }, 32), []);
  const plain = silhouette({ bars: [10, 10, 100, 100], spectral: null }, 2);
  assert.ok(plain[0].level < plain[1].level && plain[1].level <= 1);
  assert.equal(plain[0].bands, null);
  // Fewer bins than bars, and silence, still give every bar
  assert.equal(silhouette({ bars: [50, 60], spectral: null }, 32).length, 32);
  assert.ok(silhouette({ bars: [0, 0, 0], spectral: null }, 32).every((b) => b.level > 0 && b.level < 0.2));
  const spectral = { low: [1, 0], mid: [1, 0], high: [2, 0], rms: [0.5, 0], peak: [1, 0], durationSec: 2 };
  const [loud, silent] = silhouette({ bars: [], spectral }, 2);
  assert.deepEqual(loud.bands, { low: 0.25, mid: 0.25, high: 0.5 });
  assert.equal(silent.bands, null);
});

test("a click on the flag of a hot cue finds it", () => {
  const cues = [{ name: "A", startSec: 20, num: 0 }, { name: "B", startSec: 21, num: 1 }, { name: "C", startSec: 100, num: 2 }];
  const at = (x: number, y: number, view = { start: 0, end: 100, total: 100 }) => hotCueAt({ width: 500, height: 100 }, cues, view, x, y)?.num;
  assert.equal(at(102, 80), 0);
  assert.equal(at(110, 80), 1); // Drawn later, so it lies on top
  assert.equal(at(102, 60), undefined); // The line alone is not a button
  assert.equal(at(495, 80), 2); // At the end the flag stands on the left side of the line
  assert.equal(at(102, 80, { start: 50, end: 100, total: 100 }), undefined);
});

test("times under the waveform stand on round values and get closer in a zoomed view", () => {
  assert.equal(timeTickStep(210, 800), 30);
  assert.equal(timeTickStep(600, 640), 60);
  assert.equal(timeTickStep(10, 800), 1);
  assert.equal(timeTickStep(7200, 500), 900);
  assert.equal(timeTickStep(400_000, 300) % 3600, 0);
});

test("beat lines never crowd", () => {
  assert.equal(beatStride(20), 1);
  assert.equal(beatStride(5), 4);
  assert.equal(beatStride(1.5), 16);
  assert.ok(beatStride(0.1) * 0.1 >= 16);
});

test("a clip tells its length in bars", () => {
  assert.equal(clipText(15, 128), "Clip: 8 bars · 0:15.000");
  assert.equal(barsText(2, 120), "1 bar");
  assert.equal(barsText(15.5, 120), "7.8 bars");
  assert.equal(clipText(3.25, null), "Clip: 0:03.250");
});
