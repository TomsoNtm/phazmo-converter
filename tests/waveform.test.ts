import test from "node:test";
import assert from "node:assert/strict";
import { barsText, beatGrid, beatStride, centerFromThumb, checkSpectral, clampZoom, drawWave, maxZoomFor, playedEdge, sliceFor, stepZoom, waveView, zoomThumb, clipText, endAfterBars, hotCueAt, isZoomSettled, levelBetween, nearestBeat, silhouette, snapToBeat, timeTicks, timeTickStep, wheelZoom, withoutSilence } from "../src/waveform.ts";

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
  assert.equal(snapToBeat(beats, 1.3, 0.1), 1.3, "a zoomed view reaches less far");
  assert.equal(snapToBeat(beats, 1.45, 0.1), 1.5);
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
  // A zoomed view has the zoom bar at the bottom, so the times and the flags stand higher
  const zoomed = { start: 0, end: 50, total: 100 };
  assert.equal(at(202, 70, zoomed), 0);
  assert.equal(at(202, 82, zoomed), undefined);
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

test("every track can be zoomed to half a second", () => {
  assert.equal(maxZoomFor(300), 600);
  assert.equal(300 / maxZoomFor(300), 0.5);
  assert.equal(maxZoomFor(10), 64);
  assert.equal(maxZoomFor(7200), 4096);
  assert.equal(maxZoomFor(0), 64);
  assert.equal(maxZoomFor(NaN), 64);
});

test("the zoom goes up to the limit of the track in even notches", () => {
  assert.equal(clampZoom(1000, 180), 360);
  assert.equal(clampZoom(0.2, 180), 1);
  assert.equal(clampZoom(NaN, 180), 1);
  let zoom = 1, center = 90;
  for (let i = 0; i < 20; i++) {
    const span = 180 / zoom;
    const view = { start: center - span / 2, end: center + span / 2, total: 180 };
    const under = view.start + 0.3 * span;
    const next = wheelZoom(view, zoom, 0.3, true);
    // The time under the pointer stays where it was
    assert.ok(Math.abs(next.center - 180 / next.zoom / 2 + 0.3 * (180 / next.zoom) - under) < 1e-9);
    ({ zoom, center } = next);
  }
  assert.equal(zoom, 360);
});

test("zooming at an edge or out keeps the view inside the track", () => {
  const whole = { start: 0, end: 180, total: 180 };
  const atStart = wheelZoom(whole, 1, 0, true);
  assert.ok(Math.abs(atStart.center - 180 / atStart.zoom / 2) < 1e-9);
  assert.deepEqual(wheelZoom(whole, 1, 0.9, false), { zoom: 1, center: 90 });
});

test("the time under the pointer stands still during the zoom animation", () => {
  const total = 300;
  for (const ratio of [0, 0.2, 0.5, 0.9]) {
    let zoom = 1, center = 150, target = { zoom: 1, center: 150 };
    const under = ratio * total;
    let frames = 0;
    for (const isIn of [true, false]) {
      // Notches faster than the animation, then its end
      for (let i = 0; i < 80; i++) {
        const view = waveView(total, zoom, center);
        assert.ok(Math.abs(view.start + ratio * (view.end - view.start) - under) < 1e-6 * total, `${ratio} ${zoom}`);
        if (i < 40) target = wheelZoom(view, target.zoom, ratio, isIn);
        ({ zoom, center } = stepZoom(zoom, center, target.zoom, target.center));
        frames++;
      }
      assert.ok(isZoomSettled(zoom, target.zoom, center, target.center, total));
      assert.equal(target.zoom, isIn ? 600 : 1);
    }
    assert.equal(frames, 160);
  }
  // Moving without zooming
  assert.deepEqual(stepZoom(100, 10, 100, 20), { zoom: 100, center: 12.4 });
});

test("the bar under the waveform stays inside at any zoom and gives the view back", () => {
  for (const zoom of [1.5, 20, 64, 600]) {
    for (const center of [0, 0.3, 77, 150, 299.9, 300]) {
      const view = waveView(300, zoom, center);
      assert.ok(view.start >= 0 && view.end <= 300 && Math.abs(view.end - view.start - 300 / zoom) < 1e-9);
      const { left, width } = zoomThumb(view);
      assert.ok(width >= 4 && left >= 0 && left + width <= 100 + 1e-9, `${zoom} ${center}`);
      assert.ok(Math.abs(centerFromThumb(left, view) - (view.start + view.end) / 2) < 1e-6);
    }
    assert.ok(Math.abs(zoomThumb(waveView(300, zoom, 300)).left + zoomThumb(waveView(300, zoom, 300)).width - 100) < 1e-9);
  }
  assert.deepEqual(zoomThumb({ start: 0, end: 300, total: 300 }), { left: 0, width: 100 });
});

const wave = (count: number, startSec: number, durationSec: number, level = (_: number) => 0.5) => {
  const list = Array.from({ length: count }, (_, i) => level(i));
  return { low: list, mid: list, high: list, rms: list, peak: list, startSec, durationSec, loudest: [1, 1, 1] };
};

test("a finer part is loaded only when the bins get wide", () => {
  const whole = wave(12_000, 0, 300);
  const at = (zoom: number, center = 150) => waveView(300, zoom, center);
  assert.deepEqual(sliceFor(whole, null, at(1), 900), { isNeeded: false, wanted: null });
  assert.equal(sliceFor(whole, null, at(26), 900).isNeeded, false);
  assert.equal(sliceFor(whole, null, at(27), 900).isNeeded, true);
  // The view and half of it on both sides
  const { wanted } = sliceFor(whole, null, at(600), 900);
  assert.deepEqual(wanted, { start: 149.5, end: 150.5, bins: 2000 });
  assert.equal(sliceFor(whole, null, at(600, 0), 900).wanted!.start, 0);
  assert.equal(sliceFor(whole, null, at(600, 300), 900).wanted!.end, 300);

  const have = { wave: wave(2000, 149.5, 1), start: 149.5, end: 150.5 };
  assert.deepEqual(sliceFor(whole, have, at(600), 900), { isNeeded: true, wanted: null });
  assert.equal(sliceFor(whole, have, at(600, 150.2), 900).wanted, null);
  assert.ok(sliceFor(whole, have, at(600, 151), 900).wanted);
  assert.ok(sliceFor(whole, have, at(200), 900).wanted);
  // Far out it is of no use any more
  assert.equal(sliceFor(whole, have, at(1), 900).isNeeded, false);
});

test("the finer part is drawn in its place and the rest stays", () => {
  const heights = (view: { start: number; end: number; total: number }, detail: ReturnType<typeof wave> | null) => {
    const bars = new Map<number, number>();
    const ctx = { fillStyle: "", globalAlpha: 1, fillRect: (x: number, _y: number, _w: number, h: number) => bars.set(x, Math.max(h, bars.get(x) ?? 0)) };
    const canvas = { ctx: ctx as unknown as CanvasRenderingContext2D, w: 300, h: 100, dpr: 1 };
    drawWave(canvas, { bars: [], spectral: wave(100, 0, 100), detail }, view, { start: 0, end: 100, now: 0 });
    return [...bars.entries()].sort((a, b) => a[0] - b[0]).map(([, h]) => Math.round(h));
  };
  const view = { start: 50, end: 51, total: 100 };
  assert.ok(heights(view, null).every((h) => h === 40));
  // Loud only in its third quarter, which is the second half of the view
  const fine = heights(view, wave(2000, 49.5, 2, (i) => (i >= 1000 && i < 1500 ? 1 : 0.1)));
  assert.ok(fine.slice(0, 49).every((h) => h === 8) && fine.slice(51).every((h) => h === 80), String(fine));
  // It ends in the middle of the view: from there on the coarse one, no gap
  const half = heights(view, wave(1000, 49.5, 1, () => 1));
  assert.ok(half.slice(0, 49).every((h) => h === 80) && half.slice(51).every((h) => h === 40), String(half));
});

test("the played part ends at the playhead of a zoomed view", () => {
  const canvas = { ctx: null as unknown as CanvasRenderingContext2D, w: 900, h: 100, dpr: 1 };
  const view = { start: 100, end: 100.5, total: 300 };
  assert.equal(playedEdge(canvas, true, 99, view), 0);
  assert.equal(playedEdge(canvas, true, 101, view), 900);
  assert.ok(Math.abs(playedEdge(canvas, true, 100.25, view) - 450) <= 3);
});

test("the zoom animation ends only when the last jump is small on the screen", () => {
  assert.equal(isZoomSettled(64, 64, 6, 6, 180), true);
  assert.equal(isZoomSettled(64, 64, 6, 6.05, 180), false); // 16 of 900 pixels
  assert.equal(isZoomSettled(40, 64, 6, 6, 180), false);
});

test("a deep zoom has times with fractions", () => {
  const labels = (start: number, end: number, width: number) => timeTicks({ start, end, total: 180 }, width).map((t) => t.label);
  assert.deepEqual(labels(5.8, 6.2, 280), ["0:05.8", "0:05.9", "0:06.0", "0:06.1", "0:06.2"]);
  assert.deepEqual(labels(5.9, 6, 200), ["0:05.90", "0:05.95", "0:06.00"]);
  assert.deepEqual(labels(0, 2, 200), ["0:00.0", "0:00.5", "0:01.0", "0:01.5", "0:02.0"]);
  assert.deepEqual(labels(59.9, 60.1, 100), ["0:59.9", "1:00.0", "1:00.1"]);
  assert.equal(timeTickStep(180 / 64, 900), 0.2);
  assert.equal(timeTickStep(120 / 64, 900), 0.1);
  assert.equal(timeTickStep(0.5, 900), 0.05);
  assert.deepEqual(timeTicks({ start: 83.05, end: 83.35, total: 300 }, 160).map((t) => t.label), ["1:23.1", "1:23.2", "1:23.3"]);
});

test("times never cover each other and never pass the end of the track", () => {
  // The widest a character of the 9px monospace font gets
  const charPx = 5.5;
  for (const total of [3, 30, 180, 600, 3000, 7200]) {
    for (let zoom = 1; zoom <= maxZoomFor(total); zoom *= 1.13) {
      for (const width of [320, 640, 900, 1600]) {
        const view = { start: total - total / zoom, end: total, total };
        const ticks = timeTicks(view, width);
        assert.ok(ticks.length <= width / 48 + 1);
        ticks.forEach((tick, i) => {
          assert.ok(tick.sec >= view.start - 1e-3 && tick.sec <= total + 1e-3);
          if (i === 0) return;
          const gap = ((tick.sec - ticks[i - 1].sec) / (total / zoom)) * width;
          assert.ok(gap >= ticks[i - 1].label.length * charPx + 4, `${total}s ×${zoom} ${width}px: ${ticks[i - 1].label}`);
        });
      }
    }
  }
});

test("the zoom animation takes the same time on every screen", () => {
  const after = (hz: number) => {
    let now = { zoom: 1, center: 90 };
    for (let i = 0; i < hz / 10; i++) now = stepZoom(now.zoom, now.center, 64, 20, 60 / hz);
    return now;
  };
  for (const hz of [120, 240, 480]) {
    assert.ok(Math.abs(after(hz).zoom - after(60).zoom) < 1e-9, `${hz} Hz`);
    assert.ok(Math.abs(after(hz).center - after(60).center) < 1e-9, `${hz} Hz`);
  }
  assert.deepEqual(stepZoom(10, 5, 64, 20, 0), { zoom: 10, center: 5 });
});
