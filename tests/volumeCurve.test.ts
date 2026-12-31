import test from "node:test";
import assert from "node:assert/strict";
import { sliderToGain } from "../src/volumeCurve.ts";

const near = (actual: number, expected: number, tolerance: number) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} is not near ${expected}`);
const steps = Array.from({ length: 101 }, (_, i) => i / 100);

test("the ends of the slider are silence and full gain", () => {
  assert.equal(sliderToGain(0), 0);
  assert.equal(sliderToGain(1), 1);
});

test("values outside of the range are clamped", () => {
  assert.equal(sliderToGain(-0.5), 0);
  assert.equal(sliderToGain(1.5), 1);
  assert.equal(sliderToGain(NaN), 0);
  assert.equal(sliderToGain(Infinity), 1);
});

test("louder with every step, never quieter than the slider squared", () => {
  for (let i = 1; i < steps.length; i++) {
    assert.ok(sliderToGain(steps[i]) > sliderToGain(steps[i - 1]), String(steps[i]));
    assert.ok(sliderToGain(steps[i]) >= steps[i] ** 2, String(steps[i]));
  }
});

test("quiet levels can be heard", () => {
  near(sliderToGain(0.1), 0.045, 0.002);
  assert.ok(sliderToGain(0.2) >= 0.11 && sliderToGain(0.2) <= 0.14);
  near(sliderToGain(0.5), 0.39, 0.005);
  // Before, the gain was slider^2.2
  assert.ok(sliderToGain(0.2) > 3 * 0.2 ** 2.2);
});
