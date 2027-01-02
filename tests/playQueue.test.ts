import test from "node:test";
import assert from "node:assert/strict";
import { PlayQueue } from "../src/playQueue.ts";
import type { LibraryTrack } from "../src/types.ts";

const track = (path: string): LibraryTrack => ({
  path, filename: path, title: path, artist: "", durationSec: 1, ext: "mp3", sizeBytes: 1, modifiedMs: 1,
});
const [a, b, c, x, y] = ["a", "b", "c", "x", "y"].map(track);
const started = (item = a, list = [a, b, c]) => {
  const q = new PlayQueue();
  q.start(item, list);
  return q;
};

test("the list goes on after the caller's list changed", () => {
  const list = [a, b, c];
  const q = started(a, list);
  list.length = 0; // another folder was opened
  assert.equal(q.move(1, "off", true)?.path, "b");
  assert.equal(q.move(1, "off", true)?.path, "c");
  assert.equal(q.move(1, "off", true), null);
  assert.equal(q.move(1, "all", true)?.path, "a");
  assert.equal(q.move(-1, "all")?.path, "c");
});

test("a track that is not in the list plays alone", () => {
  assert.equal(started(x).move(1, "off", true), null);
});

test("Up Next comes first and the list then goes on from its place", () => {
  const q = started();
  q.add([x], false);
  q.add([y], true);
  assert.deepEqual([1, 1, 1].map(() => q.move(1, "off")?.path), ["y", "x", "b"]);
  q.add([x], false);
  q.move(1, "off");
  assert.equal(q.move(-1, "off")?.path, "b"); // back from Up Next
  // What came from Up Next is not lost on the way back
  assert.deepEqual([1, 1, 1, 1].map(() => q.move(-1, "off")?.path), ["x", "y", "a", "a"]);
});

test("shuffle plays every track once and does not repeat the last one at once", () => {
  for (let i = 0; i < 30; i++) {
    const q = started(b);
    q.setShuffle(true);
    const played = ["b", q.move(1, "off", true)?.path, q.move(1, "off", true)?.path];
    assert.deepEqual([...played].sort(), ["a", "b", "c"]);
    assert.equal(q.move(1, "off", true), null);
    assert.notEqual(q.move(1, "all", true)?.path, played[2]);
  }
});

test("renamed and deleted files", () => {
  const q = started(b);
  q.add([c], false);
  q.rename([{ path: "b", newPath: "b2" }, { path: "c", newPath: "c2" }]);
  assert.deepEqual(q.snapshot().upcoming, []);
  assert.equal(q.move(1, "off")?.path, "c2");
  assert.equal(q.move(1, "off", true), null, "it has just played from Up Next");
  q.start(b, [a, b, c]);
  q.remove("b");
  assert.equal(q.move(1, "off")?.path, "c");
  q.start(a, [a, b]);
  q.remove("a");
  assert.equal(q.move(1, "off")?.path, "b");
  q.remove("b");
  assert.equal(q.move(1, "off"), null);
});

const paths = (list: LibraryTrack[]) => list.map((t) => t.path);

test("the snapshot shows the current track, Up Next and the rest of the list", () => {
  const q = started(a);
  q.setContextLabel("OK Computer");
  q.add([x, y], false);
  assert.equal(q.contextLabel(), "OK Computer");
  const snap = q.snapshot();
  assert.equal(snap.current?.path, "a");
  assert.equal(snap.contextLabel, "OK Computer");
  assert.deepEqual(paths(snap.upNext), ["x", "y"]);
  assert.deepEqual(paths(snap.upcoming), ["b", "c"]);
  snap.upNext.length = 0;
  snap.upcoming.length = 0;
  assert.deepEqual(paths(q.snapshot().upNext), ["x", "y"]);

  q.move(1, "off"); // x, from Up Next
  assert.equal(q.snapshot().current?.path, "x");
  assert.deepEqual(paths(q.snapshot().upcoming), ["b", "c"]);
});

test("a track added by hand is not shown again in the list, and does not play twice", () => {
  const q = started(a, [a, b, c, x]);
  q.add([c], false);
  assert.deepEqual([paths(q.snapshot().upNext), paths(q.snapshot().upcoming)], [["c"], ["b", "x"]]);
  assert.equal(q.move(1, "off")?.path, "c");
  assert.equal(q.move(1, "off")?.path, "b");
  assert.deepEqual(paths(q.snapshot().upcoming), ["x"], "c does not come back after its turn");
  assert.equal(q.move(1, "off")?.path, "x");
  assert.equal(q.move(1, "off", true), null);
  // The next round has all of them
  assert.deepEqual([1, 1, 1].map(() => q.move(1, "all", true)?.path), ["a", "b", "c"]);
});

test("a track taken out of Up Next returns to its place in the list", () => {
  const q = started(a);
  q.add([b], false);
  assert.deepEqual(paths(q.snapshot().upcoming), ["c"]);
  q.removeUpNext(0);
  assert.deepEqual(paths(q.snapshot().upcoming), ["b", "c"]);
});

test("a jump lands on the track that is shown, also when others are hidden", () => {
  const q = started(a, [a, b, c, x]);
  q.add([b], false);
  assert.equal(q.jumpToUpcoming(0)?.path, "c");
  assert.deepEqual(paths(q.snapshot().upcoming), ["x"]);
});

test("an empty queue has an empty snapshot", () => {
  const q = new PlayQueue();
  assert.deepEqual(q.snapshot(), { current: null, upNext: [], upcoming: [], contextLabel: "" });
  assert.equal(q.jumpToUpcoming(0), null);
  assert.equal(q.jumpToUpNext(0), null);
});

test("upcoming does not repeat the current track", () => {
  const q = started(a);
  q.add([c], false);
  q.move(1, "off");
  assert.deepEqual(paths(q.snapshot().upcoming), ["b"]);
});

test("upcoming follows the shuffle order", () => {
  for (let i = 0; i < 20; i++) {
    const q = started(b);
    q.setShuffle(true);
    const upcoming = paths(q.snapshot().upcoming);
    assert.deepEqual([...upcoming].sort(), ["a", "c"]);
    assert.deepEqual([q.move(1, "off")?.path, q.move(1, "off")?.path], upcoming);
    assert.deepEqual(q.snapshot().upcoming, []);
  }
});

test("Up Next can be reordered, shortened and cleared", () => {
  const q = started(a);
  q.add([x, y, c], false);
  assert.equal(q.moveUpNext(2, 0), true);
  assert.deepEqual(paths(q.snapshot().upNext), ["c", "x", "y"]);
  assert.equal(q.moveUpNext(0, 2), true);
  assert.deepEqual(paths(q.snapshot().upNext), ["x", "y", "c"]);
  assert.equal(q.moveUpNext(1, 1), true);
  for (const [from, to] of [[-1, 0], [0, 3], [3, 0], [0.5, 1], [0, NaN]]) assert.equal(q.moveUpNext(from, to), false);
  assert.equal(q.removeUpNext(1), true);
  assert.equal(q.removeUpNext(2), false);
  assert.equal(q.removeUpNext(-1), false);
  assert.deepEqual(paths(q.snapshot().upNext), ["x", "c"]);
  q.clearUpNext();
  assert.deepEqual(q.snapshot().upNext, []);
  assert.equal(q.move(1, "off")?.path, "b");
});

test("a jump into Up Next keeps the rest of it and the place in the list", () => {
  const q = started(b);
  q.add([x, y, a], false);
  assert.equal(q.jumpToUpNext(1)?.path, "y");
  assert.equal(q.snapshot().current?.path, "y");
  assert.deepEqual(paths(q.snapshot().upNext), ["x", "a"]);
  assert.deepEqual(paths(q.snapshot().upcoming), ["c"]);
  assert.equal(q.jumpToUpNext(2), null);
  assert.equal(q.move(-1, "off")?.path, "b"); // back to where the list was left
});

test("a jump into upcoming moves the place in the list", () => {
  const q = started(a);
  q.add([x], false);
  assert.equal(q.jumpToUpcoming(1)?.path, "c");
  assert.equal(q.snapshot().current?.path, "c");
  assert.deepEqual(paths(q.snapshot().upNext), ["x"]);
  assert.deepEqual(q.snapshot().upcoming, []);
  assert.equal(q.jumpToUpcoming(0), null);
  assert.equal(q.jumpToUpcoming(-1), null);
  assert.equal(q.move(-1, "off")?.path, "b");
});

test("a jump into upcoming with shuffle goes on from that track", () => {
  const q = started(b);
  q.setShuffle(true);
  const [, second] = paths(q.snapshot().upcoming);
  assert.equal(q.jumpToUpcoming(1)?.path, second);
  assert.deepEqual(q.snapshot().upcoming, []);
});

test("the current track follows new tags, renames and deletes", () => {
  const q = started(a);
  q.add([x], false);
  q.move(1, "off"); // the current track is not in the list
  q.refresh([{ ...x, title: "New" }]);
  assert.equal(q.snapshot().current?.title, "New");
  q.rename([{ path: "x", newPath: "x2" }]);
  assert.equal(q.snapshot().current?.path, "x2");
  q.remove("x2");
  assert.equal(q.snapshot().current, null);
});

test("with Loop All the snapshot goes on from the start of the list", () => {
  const q = started(c);
  assert.deepEqual(q.snapshot().upcoming, [], "Loop is off");
  q.setLoop("one");
  assert.deepEqual(q.snapshot().upcoming, []);
  q.setLoop("all");
  assert.deepEqual(paths(q.snapshot().upcoming), ["a", "b"]);
  assert.equal(q.jumpToUpcoming(1)?.path, "b");
  assert.deepEqual(paths(q.snapshot().upcoming), ["c"], "only the last track wraps");
  const alone = started(x, [x]);
  alone.setLoop("all");
  assert.deepEqual(alone.snapshot().upcoming, []);
});

test("with shuffle and Loop All the next round plays as it was shown", () => {
  for (let i = 0; i < 20; i++) {
    const q = started(a);
    q.setShuffle(true);
    q.setLoop("all");
    q.move(1, "all");
    const last = q.move(1, "all")!.path;
    const shown = paths(q.snapshot().upcoming);
    assert.equal(shown.length, 2);
    assert.deepEqual(paths(q.snapshot().upcoming), shown, "asked again");
    if (i % 2) {
      assert.equal(q.jumpToUpcoming(0)?.path, shown[0]);
    } else assert.equal(q.move(1, "all")?.path, shown[0]);
    assert.notEqual(shown[0], last);
    // The last track of the old round is somewhere in the new one
    const rest = paths(q.snapshot().upcoming);
    assert.deepEqual([...rest].sort(), ["a", "b", "c"].filter((p) => p !== shown[0]));
  }
});

test("a deleted file is not in the next round", () => {
  const q = started(c);
  q.setShuffle(true);
  q.setLoop("all");
  q.move(1, "all");
  q.move(1, "all");
  const [first] = paths(q.snapshot().upcoming);
  q.remove(first);
  assert.ok(!paths(q.snapshot().upcoming).includes(first));
  assert.notEqual(q.move(1, "all")?.path, first);
});

test("Previous before the first track gives it again, unless the list loops", () => {
  const q = started(a);
  assert.equal(q.move(-1, "off")?.path, "a");
  assert.equal(q.move(-1, "one")?.path, "c");
  assert.equal(started(a).move(-1, "all")?.path, "c");
  assert.equal(started(x, [x]).move(-1, "off")?.path, "x");
});

test("Previous finds a track of Up Next again, and Next goes on with the list", () => {
  const q = started(a);
  q.add([x], false);
  q.move(1, "off"); // x
  q.move(1, "off"); // b
  assert.equal(q.move(-1, "off")?.path, "x");
  assert.equal(q.snapshot().current?.path, "x");
  assert.equal(q.move(1, "off")?.path, "b");
  assert.equal(q.move(-1, "off")?.path, "x");
  assert.equal(q.move(-1, "off")?.path, "a");
  assert.deepEqual(paths(q.snapshot().upcoming), ["b", "c"]);
});

test("the way back follows renames, new tags and deletes, and ends with a new list", () => {
  const q = started(a);
  q.add([x, y], false);
  q.move(1, "off"); // x
  q.move(1, "off"); // y
  q.move(1, "off"); // b
  q.rename([{ path: "y", newPath: "y2" }]);
  q.refresh([{ ...x, title: "New" }]);
  assert.equal(q.move(-1, "off")?.path, "y2");
  assert.equal(q.move(-1, "off")?.title, "New");
  q.move(1, "off"); // b
  q.remove("x");
  assert.equal(q.move(-1, "off")?.path, "a");
  q.start(b, [a, b, c]);
  assert.equal(q.move(-1, "off")?.path, "a");
});

test("a track can be taken out of the rest of the list", () => {
  const q = started(a);
  assert.equal(q.skipUpcoming("b"), true);
  assert.deepEqual(paths(q.snapshot().upcoming), ["c"]);
  assert.equal(q.skipUpcoming("b"), false);
  assert.equal(q.skipUpcoming("a"), false, "the playing one is not in there");
  assert.equal(q.move(1, "off", true)?.path, "c");
  assert.equal(q.move(-1, "off")?.path, "a");
});

test("a track taken out stays out of the next round, also with shuffle", () => {
  for (const isShuffled of [false, true]) {
    const q = started(c);
    q.setShuffle(isShuffled);
    q.setLoop("all");
    if (isShuffled) { q.move(1, "all"); q.move(1, "all"); }
    const shown = paths(q.snapshot().upcoming);
    const [gone] = shown;
    assert.equal(q.skipUpcoming(gone), true);
    assert.deepEqual(paths(q.snapshot().upcoming), shown.slice(1), "the rest keeps its order");
    for (let i = 0; i < 6; i++) assert.notEqual(q.move(1, "all")?.path, gone);
  }
});

test("Up Next is kept as paths and put back", () => {
  const q = started(a);
  q.add([x, y], false);
  assert.deepEqual(q.exportUpNext(), ["x", "y"]);
  const next = new PlayQueue();
  next.add([c], false);
  next.restoreUpNext([x, y]);
  assert.deepEqual(next.exportUpNext(), ["x", "y", "c"]);
});
