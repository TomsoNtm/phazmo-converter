import test from "node:test";
import assert from "node:assert/strict";
import { formatMs, formatSec, formatTrimTime, parseTimeString } from "../src/text.ts";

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
