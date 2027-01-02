import test from "node:test";
import assert from "node:assert/strict";
import { cardLeft, cardsNeeded, CoverGate, FAST_SCROLL_PX_S, GRID_GAP_X, GRID_SPARE_ROWS, gridSize, hasSeenThumb, isSmallCover, layLines, rememberSeenThumb } from "../src/coverGrid.ts";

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

const SIZES = { columns: 6, row: 200, head: 44, firstHead: 34 };
/** Groups of these sizes, one after another. */
const inGroups = (...sizes: number[]) => sizes.flatMap((n, g) => Array<string>(n).fill(`group ${g}`));
/** Every track of the lines, in their order, without the headings. */
const tracksIn = ({ lines }: ReturnType<typeof layLines>) => lines.filter((l) => l.group === undefined).flatMap(({ from, to }) => Array.from({ length: to - from }, (_, i) => from + i));

test("every duplicate group has its heading and all its files, for any number of columns", () => {
  const groups = inGroups(2, 2, 2, 2, 2, 2, 2);
  for (let columns = 1; columns <= 14; columns++) {
    const laid = layLines(groups.length, { ...SIZES, columns }, (i) => groups[i]);
    assert.deepEqual(laid.lines.flatMap((l) => l.group ?? []), [...new Set(groups)], `${columns} columns`);
    assert.deepEqual(tracksIn(laid), groups.map((_, i) => i), `${columns} columns`);
  }
});

test("the groups that stay keep their place when one file is deleted", () => {
  const lay = (groups: string[]) => layLines(groups.length, SIZES, (i) => groups[i]);
  const before = lay(inGroups(2, 8, 2, 3));
  // The last group lost a file, and those above it must not move
  const after = lay(inGroups(2, 8, 2, 2));
  assert.deepEqual(after, { lines: [...before.lines.slice(0, -1), { from: 12, to: 14 }], tops: before.tops });
  // A group that is resolved takes only its own lines away
  const without = inGroups(2, 8, 2, 3).filter((g) => g !== "group 1");
  assert.deepEqual(lay(without).lines.flatMap((l) => l.group ?? []), ["group 0", "group 2", "group 3"]);
});

test("lines without groups are full, and the tops are the sums of the heights", () => {
  const { lines, tops } = layLines(14, SIZES);
  assert.deepEqual(lines, [{ from: 0, to: 6 }, { from: 6, to: 12 }, { from: 12, to: 14 }]);
  assert.deepEqual(tops, [0, 200, 400, 600]);
  assert.deepEqual(layLines(0, SIZES), { lines: [], tops: [0] });
  assert.deepEqual(layLines(4, SIZES, (i) => (i < 2 ? "a" : "b")).tops, [0, 34, 234, 278, 478]);
});
