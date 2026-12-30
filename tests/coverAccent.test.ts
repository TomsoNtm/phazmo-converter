import test from "node:test";
import assert from "node:assert/strict";
import { accentOf, DEFAULT_ACCENT, NEUTRAL_ACCENT } from "../src/coverAccent.ts";

const cover = (...parts: [count: number, r: number, g: number, b: number][]) =>
  parts.flatMap(([count, r, g, b]) => Array.from({ length: count }, () => [r, g, b, 255]).flat());

test("white, grey and black-and-white covers get silver, not the orange of the app", () => {
  assert.notEqual(NEUTRAL_ACCENT, DEFAULT_ACCENT);
  for (const grey of [
    cover([256, 255, 255, 255]), cover([256, 0, 0, 0]), cover([128, 0, 0, 0], [128, 255, 255, 255]),
    cover([256, 140, 120, 115]), cover([200, 246, 244, 240], [56, 40, 38, 42]),
    cover([253, 240, 240, 240], [3, 40, 18, 16]), // stray dark pixels with a tint
  ]) assert.equal(accentOf(grey), NEUTRAL_ACCENT);
});

test("a small but real color is found", () => {
  assert.equal(accentOf(cover([254, 245, 245, 245], [2, 220, 30, 30])), "hsl(0 76% 58%)");
  // The dull tint of the paper covers much more, but it is no color
  assert.equal(accentOf(cover([250, 140, 118, 112], [6, 30, 60, 220])), "hsl(231 76% 58%)");
});

test("silver is light enough for the dark icon of the play button and for text on the dark window", () => {
  const luminance = (hex: string) => [1, 3, 5]
    .map((at) => parseInt(hex.slice(at, at + 2), 16) / 255)
    .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
    .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
  const [silver, dark] = [NEUTRAL_ACCENT, "#121113"].map(luminance);
  assert.ok((silver + 0.05) / (dark + 0.05) > 7);
});

test("the strongest hue wins over a larger grey background", () => {
  assert.equal(accentOf(cover([200, 30, 30, 32], [40, 40, 90, 230], [16, 220, 60, 40])), "hsl(224 79% 58%)");
});

test("a dark color is lifted to a readable lightness, a light one stays", () => {
  assert.equal(accentOf(cover([256, 80, 0, 0])), "hsl(0 100% 58%)");
  assert.equal(accentOf(cover([256, 255, 204, 204])), "hsl(0 100% 90%)");
});
