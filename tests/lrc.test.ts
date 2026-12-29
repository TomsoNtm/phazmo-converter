import test from "node:test";
import assert from "node:assert/strict";
import { lineAt, parseLrc } from "../src/lrc.ts";

test("lyrics with times are sorted, and info lines and word times are left out", () => {
  const lines = parseLrc("\uFEFF[ar:Artist]\r\n[ti:Title]\r\n[00:12.50]Second\r\n[00:05]First\r\n[00:20.1][01:02:25] <00:20.10> Chorus <00:20.90> line\r\nno time\r\n[00:30.00]");
  assert.deepEqual(lines, [
    { sec: 5, text: "First" }, { sec: 12.5, text: "Second" }, { sec: 20.1, text: "Chorus line" }, { sec: 30, text: "" }, { sec: 62.25, text: "Chorus line" },
  ]);
});

test("a positive offset shows the lyrics sooner, but not before the start", () => {
  assert.deepEqual(parseLrc("[offset:+500]\n[00:02.00]a\n[00:00.10]b").map((l) => l.sec), [0, 1.5]);
});

test("plain lyrics keep their empty lines inside", () => {
  assert.deepEqual(parseLrc("\n\nOne\n\n[Chorus]\nTwo\n\n"), [
    { sec: null, text: "One" }, { sec: null, text: "" }, { sec: null, text: "[Chorus]" }, { sec: null, text: "Two" },
  ]);
  assert.deepEqual(parseLrc(""), []);
});

test("the current line", () => {
  const lines = parseLrc("[00:01.00]a\n[00:03.00]b\n[00:03.00]c");
  assert.deepEqual([0, 1, 2.9, 3, 99].map((sec) => lineAt(lines, sec)), [-1, 0, 0, 2, 2]);
  assert.equal(lineAt(parseLrc("plain"), 5), -1);
  assert.equal(lineAt([], 5), -1);
});
