import test from "node:test";
import assert from "node:assert/strict";
import { lineAt, lineSoonAt, parseLrc, wordProgress, type LrcWord } from "../src/lrc.ts";

/** Words as `[time, end, text]`. */
const short = (words?: LrcWord[]) => words?.map((w) => [w.time, w.end, w.text]);
const wordsOf = (text: string) => short(parseLrc(text).lines[0].words);

test("lyrics with times are sorted, and info lines are left out", () => {
  const { lines, hasWordSync } = parseLrc("\uFEFF[ar:Artist]\r\n[ti:Title]\r\n[00:12.50]Second\r\n[00:05]First\r\n[00:20.1][01:02:25] Chorus  line\r\nno time\r\n[00:30.00]");
  assert.deepEqual(lines, [
    { sec: 5, text: "First" }, { sec: 12.5, text: "Second" }, { sec: 20.1, text: "Chorus line" }, { sec: 30, text: "" }, { sec: 62.25, text: "Chorus line" },
  ]);
  assert.equal(hasWordSync, false);
});

test("a positive offset shows the lyrics sooner, but not before the start", () => {
  assert.deepEqual(parseLrc("[offset:+500]\n[00:02.00]a\n[00:00.10]b").lines.map((l) => l.sec), [0, 1.5]);
});

test("plain lyrics keep their empty lines inside", () => {
  assert.deepEqual(parseLrc("\n\nOne\n\n[Chorus]\nTwo\n\n"), { hasWordSync: false, lines: [
    { sec: null, text: "One" }, { sec: null, text: "" }, { sec: null, text: "[Chorus]" }, { sec: null, text: "Two" },
  ] });
  assert.deepEqual(parseLrc(""), { lines: [], hasWordSync: false });
});

test("the current line", () => {
  const lines = parseLrc("[00:01.00]a\n[00:03.00]b\n[00:03.00]c").lines;
  assert.deepEqual([0, 1, 2.9, 3, 99].map((sec) => lineAt(lines, sec)), [-1, 0, 0, 2, 2]);
  assert.equal(lineAt(parseLrc("plain").lines, 5), -1);
  assert.equal(lineAt([], 5), -1);
});

test("words with their own times", () => {
  const { lines, hasWordSync } = parseLrc("[01:23.45] <01:23.45> And <01:23.70> we <01:24.02> left <01:24.300> all <01:24.90>");
  assert.equal(hasWordSync, true);
  assert.equal(lines.length, 1);
  assert.deepEqual([lines[0].sec, lines[0].text], [83.45, "And we left all"]);
  assert.deepEqual(short(lines[0].words), [[83.45, 83.7, "And "], [83.7, 84.02, "we "], [84.02, 84.3, "left "], [84.3, 84.9, "all"]]);
});

test("the first word may have only the time of its line", () => {
  assert.deepEqual(wordsOf("[01:23.45] And <01:23.70> we <01:24.02> left"), [[83.45, 83.7, "And "], [83.7, 84.02, "we "], [84.02, 86.52, "left"]]);
});

test("syllables get no spaces between them", () => {
  const { lines } = parseLrc("[00:10.00] <00:10.00>beau<00:10.25>ti<00:10.50>ful <00:10.80>day");
  assert.equal(lines[0].text, "beautiful day");
  assert.deepEqual(lines[0].words!.map((w) => w.text), ["beau", "ti", "ful ", "day"]);
  assert.equal(parseLrc("[00:10.00]<00:10.00>beau<00:10.25>ti<00:10.50> <00:10.80> day").lines[0].text, "beauti day");
});

test("word times in square brackets", () => {
  const expected = [[10, 10.3, "And "], [10.3, 10.6, "we "], [10.6, 11, "left"]];
  assert.deepEqual(wordsOf("[00:10.00]And [00:10.30]we [00:10.60]left[00:11.00]"), expected);
  // The time of the first word follows the time of the line
  assert.deepEqual(wordsOf("[00:10.00][00:10.00]And [00:10.30]we [00:10.60]left[00:11.00]"), expected);
  const { lines } = parseLrc("[00:09.80] [00:10.00] And [00:10.30] we [00:10.60] left [00:11.00]");
  assert.deepEqual([lines.length, lines[0].sec, short(lines[0].words)], [1, 9.8, expected]);
});

test("a word without an end is sung until the next word or line", () => {
  const { lines } = parseLrc("[00:01.00]<00:01.00>a <00:02.00>b\n[00:04.00]<00:04.00>c <00:05.00> <00:06.00>d");
  assert.deepEqual(short(lines[0].words), [[1, 2, "a "], [2, 4, "b"]]);
  assert.deepEqual(short(lines[1].words), [[4, 5, "c "], [6, 8.5, "d"]]);
});

test("a repeated line moves the times of its words", () => {
  for (const start of ["[00:12.00][01:02.00]", "[01:02.00][00:12.00]"]) {
    for (const [open, close] of ["<>", "[]"]) {
      const { lines } = parseLrc(`${start} And ${open}00:12.50${close} we ${open}00:13.10${close}`);
      assert.deepEqual(lines.map((l) => [l.sec, short(l.words)]), [
        [12, [[12, 12.5, "And "], [12.5, 13.1, "we"]]], [62, [[62, 62.5, "And "], [62.5, 63.1, "we"]]],
      ]);
    }
  }
});

test("the offset moves words too", () => {
  assert.deepEqual(wordsOf("[offset:500]\n[00:02.00]<00:02.00>a <00:02.40>b<00:03.00>"), [[1.5, 1.9, "a "], [1.9, 2.5, "b"]]);
});

test("a file may mix lines with and without word times", () => {
  const { lines, hasWordSync } = parseLrc("[00:01.00]line\n[00:02.00]<00:02.00>a <00:02.40>b<00:03.00>\n[00:04.00]<00:04.00>\n[00:05.00]Yeah<00:05.50>");
  assert.equal(hasWordSync, true);
  assert.deepEqual(lines.map((l) => [l.text, l.words?.length]), [["line", undefined], ["a b", 2], ["", undefined], ["Yeah", 1]]);
  // Only the ends of lines are known here
  assert.deepEqual(parseLrc("[00:01.00]One line[00:02.00]"), { lines: [{ sec: 1, text: "One line" }], hasWordSync: false });
});

test("the progress of a word", () => {
  const word = { time: 10, end: 12, text: "a" };
  assert.deepEqual([9, 10, 10.5, 12, 99].map((sec) => wordProgress(word, sec)), [0, 0, 0.25, 1, 1]);
  assert.equal(wordProgress({ time: 10, end: 10, text: "a" }, 10), 1);
});

test("a line comes sooner, but not before the last word is over", () => {
  const { lines } = parseLrc("[00:01.00]<00:01.00>a <00:02.00>b\n[00:03.00]<00:03.00>c <00:03.50>d<00:04.00>\n[00:05.00]e");
  assert.deepEqual([0.9, 2.9, 3, 4.7, 4.9].map((sec) => lineSoonAt(lines, sec, 0.2)), [0, 0, 1, 1, 2]);
});

test("an empty row starts a new verse", () => {
  const verses = (text: string) => parseLrc(text).lines.map((l) => l.startsVerse === true);
  assert.deepEqual(verses("\n[00:01.00]a\n[00:02.00]b\n\n\n[00:03.00]c\n[00:04.00]d"), [false, false, true, false]);
  assert.deepEqual(verses("[00:01.00]a\n\n[00:02.00]b\n\n[00:03.00]c\n\n[00:04.00]d"), [false, false, false, false], "rows with a space between all of them are no verses");
  assert.deepEqual(verses("[00:01.00]a\n[00:02.00]b\n\n[00:03.00]\n[00:04.00]c"), [false, false, false, false], "the line without words is the gap");
});
