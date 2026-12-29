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
  assert.equal(q.move(-1, "off")?.path, "c");
});

test("a track that is not in the list plays alone", () => {
  assert.equal(started(x).move(1, "off", true), null);
});

test("Up Next comes first and the list then goes on from its place", () => {
  const q = started();
  q.add([x], false);
  q.add([y], true);
  assert.equal(q.peek()?.path, "y");
  assert.deepEqual([1, 1, 1].map(() => q.move(1, "off")?.path), ["y", "x", "b"]);
  q.add([x], false);
  q.move(1, "off");
  assert.equal(q.move(-1, "off")?.path, "b"); // back from Up Next
  assert.equal(q.move(-1, "off")?.path, "a");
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
  assert.equal(q.move(1, "off")?.path, "c2");
  assert.equal(q.move(1, "off")?.path, "c2");
  q.start(b, [a, b, c]);
  q.remove("b");
  assert.equal(q.move(1, "off")?.path, "c");
  q.start(a, [a, b]);
  q.remove("a");
  assert.equal(q.move(1, "off")?.path, "b");
  q.remove("b");
  assert.equal(q.move(1, "off"), null);
});
