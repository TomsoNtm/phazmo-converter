import test from "node:test";
import assert from "node:assert/strict";
import { cardLeft, cardsNeeded, CoverGate, FAST_SCROLL_PX_S, GRID_GAP_X, GRID_SPARE_ROWS, gridSize, hasSeenThumb, isSmallCover, rememberSeenThumb } from "../src/coverGrid.ts";

test("the cards fill the width and never overlap", () => {
  for (const [width, min] of [[800, 144], [1364, 72], [955, 200], [100, 144], [2200, 100]]) {
    const size = gridSize(width, min, 45.5);
    assert.equal(size.card, size.tile + 46);
    const lefts = Array.from({ length: size.columns }, (_, i) => cardLeft(i, width, size));
    assert.equal(lefts[0], 0);
    if (size.columns > 1) {
      assert.ok(size.tile >= min);
      assert.equal(lefts.at(-1)! + size.tile, width);
    }
    for (let i = 1; i < lefts.length; i++) assert.ok(lefts[i] - lefts[i - 1] - size.tile >= GRID_GAP_X - 1);
  }
  assert.deepEqual(gridSize(0, 144, 40), { columns: 1, tile: 144, card: 184, step: 200 });
});

test("small tiles take the small covers", () => {
  assert.deepEqual([[77, 1.25], [108, 1.25], [109, 1.25], [144, 1], [68, 2]].map(([tile, dpr]) => isSmallCover(tile, dpr)), [true, true, false, false, true]);
});

test("there are enough cards for every position of the list", () => {
  const size = gridSize(800, 144, 46);
  for (const view of [300, 612.5, 1000]) {
    for (let top = 0; top < 3 * size.step; top += 7) {
      const rows = Math.floor((top + view) / size.step) - Math.floor(top / size.step) + 1;
      assert.ok((rows + 2 * GRID_SPARE_ROWS) * size.columns <= cardsNeeded(view, size));
    }
  }
});

test("covers wait while the list flies by", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const gate = new CoverGate();
  const img = () => ({ src: "", isConnected: true });
  const [slow, seen, reused, gone, last] = [img(), img(), img(), img(), img()];
  gate.moved(0, 1000);
  gate.moved((FAST_SCROLL_PX_S - 100) / 100, 1010);
  gate.load(slow, "a");
  assert.equal(slow.src, "a", "a slow scroll loads at once");

  gate.moved(5000, 1020);
  gate.load(seen, "b");
  gate.load(reused, "old");
  gate.cancel(reused);
  gate.load(reused, "new");
  gate.load(gone, "c");
  gone.isConnected = false;
  t.mock.timers.tick(40);
  gate.moved(9000, 1100); // still fast: the wait starts again
  t.mock.timers.tick(40);
  assert.deepEqual([seen.src, reused.src], ["", ""]);
  t.mock.timers.tick(10);
  assert.deepEqual([seen.src, reused.src, gone.src], ["b", "new", ""]);
  gate.load(last, "d");
  assert.equal(last.src, "d");
});

test("a jump after a pause counts as fast", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const gate = new CoverGate();
  const img = { src: "", isConnected: true };
  gate.moved(0, 0);
  gate.moved(20_000, 60_000);
  gate.load(img, "a");
  assert.equal(img.src, "");
});

test("covers seen before do not wait", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const gate = new CoverGate();
  const [seen, unseen] = [{ src: "", isConnected: true }, { src: "", isConnected: true }];
  rememberSeenThumb("seen");
  gate.moved(0, 0);
  gate.moved(20_000, 10);
  gate.load(seen, "seen");
  gate.load(unseen, "unseen");
  assert.deepEqual([seen.src, unseen.src], ["seen", ""]);
});

test("the oldest covers are forgotten first", () => {
  rememberSeenThumb("old");
  rememberSeenThumb("used again");
  for (let i = 0; i < 4998; i++) rememberSeenThumb(`${i}`);
  rememberSeenThumb("used again");
  rememberSeenThumb("one more");
  assert.deepEqual(["old", "used again", "one more"].map(hasSeenThumb), [false, true, true]);
});
