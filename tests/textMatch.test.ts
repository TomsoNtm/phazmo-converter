import test from "node:test";
import assert from "node:assert/strict";
import { matchLabels, searchWords } from "../src/textMatch.ts";

const parts = (labels: string[], query: string) =>
  matchLabels(labels, searchWords(query))?.map((ranges, i) => ranges.map(([from, to]) => labels[i].slice(from, to))) ?? null;

test("every word has to be in one of the labels", () => {
  assert.deepEqual(parts(["Go to Library", "Navigation"], "lib nav"), [["Lib"], ["Nav"]]);
  assert.equal(parts(["Go to Library", "Navigation"], "lib queue"), null);
  assert.deepEqual(parts(["Anything"], "  "), [[]]);
});

test("matches are found without accents and shown with them", () => {
  assert.deepEqual(parts(["Żółta Łódź"], "zolta lodz"), [["Żółta", "Łódź"]]);
  assert.deepEqual(parts(["Cafe\u0301 🎵 Mix"], "cafe mix"), [["Cafe\u0301", "Mix"]]);
  assert.deepEqual(parts(["🎵 Song"], "song"), [["Song"]]);
});

test("matches that touch become one", () => {
  assert.deepEqual(parts(["Library"], "libr brary"), [["Library"]]);
});
