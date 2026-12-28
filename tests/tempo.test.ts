// node --test tests/*.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { formatBpm, isInTempoRange, keyRelation, matchTempo, mixNote, parseBpm, TapTempo } from "../src/tempo.ts";
import { resultText } from "../src/errors.ts";

test("BPM is shown with one decimal at most", () => {
  assert.equal(formatBpm(128), "128");
  assert.equal(formatBpm(127.96), "128");
  assert.equal(formatBpm(127.46), "127.5");
});

test("BPM is read from what people type", () => {
  assert.equal(parseBpm(" 127,5 "), 127.5);
  assert.equal(parseBpm("128"), 128);
  for (const bad of ["", "fast", "12.", "-4", "1e3"]) assert.ok(Number.isNaN(parseBpm(bad)), bad);
});

test("half and double tempo count as the same tempo", () => {
  assert.deepEqual(matchTempo(174, 87), { factor: 2, deltaBpm: 0, percent: 0 });
  assert.deepEqual(matchTempo(87, 174), { factor: 0.5, deltaBpm: 0, percent: 0 });
  assert.equal(matchTempo(128, 130).factor, 1);
  assert.equal(matchTempo(128, 130).deltaBpm, 2);
  // 90 is far from 128, also when doubled
  assert.ok(Math.abs(matchTempo(128, 90).percent) > 10);
});

test("the tempo range includes its edge", () => {
  assert.ok(isInTempoRange(matchTempo(100, 106), 6));
  assert.ok(isInTempoRange(matchTempo(100, 94), 6));
  assert.ok(!isInTempoRange(matchTempo(100, 107), 6));
  assert.ok(isInTempoRange(matchTempo(174, 86), 3));
});

test("the row says how the track fits", () => {
  assert.equal(mixNote(matchTempo(128, 130), keyRelation("8A", "8A")), "+2 BPM · same key");
  assert.equal(mixNote(matchTempo(128, 127.5), keyRelation("8A", "8B")), "−0.5 BPM · relative key");
  assert.equal(mixNote(matchTempo(174, 87), keyRelation("12A", "1A")), "same tempo at ×2 · key +1");
  assert.equal(mixNote(null, keyRelation("1A", "12A")), "no BPM · key −1");
  // Shown as 149 and 149.3
  assert.equal(mixNote(matchTempo(148.95, 149.34), ""), "+0.3 BPM");
});

test("taps give a tempo and a pause starts over", () => {
  const tap = new TapTempo();
  assert.equal(tap.tap(0), null);
  assert.equal(tap.tap(500), 120);
  assert.equal(tap.tap(1000), 120);
  assert.equal(tap.tap(9000), null);
  assert.equal(tap.tap(9400), 150);
});

test("one sentence for a finished job, with the first reason", () => {
  assert.equal(resultText("Updated", { updated: 1, skipped: 0, failed: 0 }), "Updated 1 file");
  assert.equal(
    resultText("Renamed", { updated: 28, skipped: 2, failed: 1, firstError: "Could not rename: (os error 32)" }),
    "Renamed 28 files · 2 skipped · 1 failed: The file is open in another program. Close it, then Retry"
  );
});
