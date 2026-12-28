import test from "node:test";
import assert from "node:assert/strict";
import { formatMs, parseTimeString } from "../src/text.ts";

test("a shown trim time reads back as the same millisecond", () => {
  for (const sec of [0, 0.1, 9.9996, 59.9994, 61.25, 3599.9999, 3723.456]) {
    const shown = formatMs(sec);
    assert.equal(parseTimeString(shown), Math.round(sec * 1000) / 1000, shown);
  }
  assert.equal(formatMs(59.9996), "1:00.000");
  assert.equal(formatMs(3723.4), "1:02:03.400");
  assert.equal(parseTimeString("1:02,5"), 62.5);
});
