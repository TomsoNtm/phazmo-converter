import test from "node:test";
import assert from "node:assert/strict";
import { formatMs, formatSec, formatTrimTime, parseTimeString } from "../src/text.ts";
import { applyTrimEdge, createEndWatch, cursorAt, edgeAt, fadeGain, fadeHandlePlaces, fadeLengths, longestFade, playFrom, stepCursor } from "../src/trim.ts";

test("a fade may take the whole clip, and two share it", () => {
  assert.deepEqual(fadeLengths(10, 20, 0, 9), { fadeIn: 0, fadeOut: 9 });
  assert.deepEqual(fadeLengths(10, 20, 99, 0), { fadeIn: 10, fadeOut: 0 });
  assert.deepEqual(fadeLengths(10, 20, 7, 8), { fadeIn: 7, fadeOut: 3 });
  assert.deepEqual(fadeLengths(10, 20, 10, 5), { fadeIn: 10, fadeOut: 0 });
  assert.deepEqual(fadeLengths(10, 20, -3, 0.05), { fadeIn: 0, fadeOut: 0 });
  assert.deepEqual(fadeLengths(10, 20, NaN, 4), { fadeIn: 0, fadeOut: 4 });
  assert.deepEqual(fadeLengths(20, 10, 5, 5), { fadeIn: 0.1, fadeOut: 0 });
  assert.deepEqual(fadeLengths(NaN, 10, 5, 0), { fadeIn: 0.1, fadeOut: 0 });
  assert.equal(fadeGain(15, 10, 20, 10, 0), 0.5);
  assert.equal(fadeGain(12, 10, 20, 0, 10), 0.8);
  assert.equal(fadeGain(5, 10, 20, 5, 5), 1);
  assert.equal(fadeGain(25, 10, 20, 5, 5), 1);
});

test("a dragged fade ends where the other one begins", () => {
  assert.equal(longestFade(0, 10, 2.3), 7.7);
  assert.equal(longestFade(0, 10.09, 0), 10);
  assert.equal(longestFade(0, 10, 12), 0);
  assert.equal(longestFade(0, 10, NaN), 10);
});

test("both fade handles can always be reached", () => {
  assert.deepEqual(fadeHandlePlaces(0, 500, 500), [12, 488]);
  for (const [a, b] of [[500, 500], [0, 0], [250, 250], [250, 274], [262, 274], [-90, -80]]) {
    const [left, right] = fadeHandlePlaces(a, b, 500);
    assert.ok(Math.abs(left - right) >= 14, `${a} ${b}`);
    assert.ok([left, right].every((x) => x >= 7 && x <= 493), `${a} ${b}`);
  }
});

test("a shown trim time reads back as the same millisecond", () => {
  for (const sec of [0, 0.1, 9.9996, 59.9994, 61.25, 3599.9999, 3723.456]) {
    const shown = formatMs(sec);
    assert.equal(parseTimeString(shown), Math.round(sec * 1000) / 1000, shown);
  }
  assert.equal(formatMs(59.9996), "1:00.000");
  assert.equal(formatMs(3723.4), "1:02:03.400");
  assert.equal(parseTimeString("1:02,5"), 62.5);
});

test("the header and START show the same time", () => {
  for (const sec of [0.1, 12.4, 12.39999, 59.95, 61.3, 3723.4]) {
    assert.ok(formatTrimTime(sec, true).startsWith(formatSec(sec, true)), String(sec));
  }
  assert.equal(formatSec(12.39999, true), "0:12.4");
  assert.equal(formatSec(3723.45, true), "1:02:03.4");
  assert.equal(formatTrimTime(75.9, false), "1:15");
});

test("Set Start and Set End take the playhead, and the other edge gives way", () => {
  assert.deepEqual(edgeAt("start", 30, 0, 100, 100), { start: 30, end: 100 });
  assert.deepEqual(edgeAt("end", 60, 30, 100, 100), { start: 30, end: 60 });
  assert.deepEqual(edgeAt("start", 80, 30, 60, 100), { start: 80, end: 100 });
  assert.deepEqual(edgeAt("start", 60, 30, 60, 100), { start: 60, end: 100 });
  assert.deepEqual(edgeAt("end", 10, 30, 60, 100), { start: 0, end: 10 });
  assert.deepEqual(edgeAt("end", cursorAt(100, 100), 30, 60, 100), { start: 30, end: 100 });
  assert.equal(edgeAt("end", 0, 0, 100, 100), null);
  assert.equal(edgeAt("start", cursorAt(100, 100), 0, 100, 100), null);
});

test("Play starts at the playhead, and only from an end it starts over", () => {
  for (const sec of [5, 30, 45, 80]) assert.equal(playFrom(sec, 30, 60, 100), sec);
  for (const sec of [60, 59.99, 100]) assert.equal(playFrom(sec, 30, 60, 100), 30);
});

test("playback stops at the end it runs into, not behind an end it was put behind", () => {
  const watch = createEndWatch();
  watch.place(50, 60);
  assert.equal(watch.isReached(59, 60), false);
  assert.equal(watch.isReached(60.01, 60), true);
  watch.place(80, 60);
  assert.equal(watch.isReached(81, 60), false);
  assert.equal(watch.isReached(82, 90), false); // the end was moved ahead of it
  assert.equal(watch.isReached(90, 90), true);
  watch.place(80, 60);
  watch.reset();
  assert.equal(watch.isReached(80, 80), true);
});

test("the arrow keys stay in the part where the playhead is", () => {
  assert.equal(stepCursor(31, -2, 30, 60, 100), 30);
  assert.equal(stepCursor(59, 2, 30, 60, 100), 60);
  assert.equal(stepCursor(20, -2, 30, 60, 100), 18);
  assert.equal(stepCursor(1, -2, 30, 60, 100), 0);
  assert.equal(stepCursor(80, 2, 30, 60, 100), 82);
  assert.equal(stepCursor(99, 2, 30, 60, 100), cursorAt(100, 100));
});

test("an edge that is moved takes the playhead along, so it does not stay outside", () => {
  const at = (which: "start" | "end", sec: number, cursor: number) => applyTrimEdge({ start: 30, end: 60 }, which, sec, 100, cursor);
  // Set Start behind END: the end goes to the end of the file, and the playhead comes up to the new start
  assert.deepEqual(at("start", 80, 10), { start: 80, end: 100, cursor: 80 });
  assert.deepEqual(at("start", 40, 50), { start: 40, end: 60, cursor: null });
  // Set End before START: the start goes back to 0, and a playhead behind the new end comes just before it
  assert.deepEqual(at("end", 10, 45), { start: 0, end: 10, cursor: 9.99 });
  assert.deepEqual(at("end", 10, 5), { start: 0, end: 10, cursor: null });
  // A typed time that leaves no clip is refused, not squeezed to 0.1 s
  assert.equal(at("start", 100, 0), null);
  assert.equal(at("end", 0, 0), null);
});
