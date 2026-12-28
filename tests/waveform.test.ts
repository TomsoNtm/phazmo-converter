import test from "node:test";
import assert from "node:assert/strict";
import { withoutSilence } from "../src/waveform.ts";

test("silence at both ends is cut with a short margin", () => {
  const bars = [0, 2, 50, 80, 6, 40, 3, 0, 0, 0];
  const loud = withoutSilence(bars, 100)!;
  assert.equal(loud.start.toFixed(3), "19.700");
  assert.equal(loud.end.toFixed(3), "60.400");
  assert.deepEqual(withoutSilence([50, 50], 10), { start: 0, end: 10 });
  assert.equal(withoutSilence([0, 6, 3], 10), null);
  assert.equal(withoutSilence([], 10), null);
});
