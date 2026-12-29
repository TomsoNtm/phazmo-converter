import test from "node:test";
import assert from "node:assert/strict";
import { buildSet, keySteps, summarizeSet, type SetTrack } from "../src/setBuilder.ts";

const track = (id: string, bpm?: number, initialKey?: string) => ({ id, bpm, initialKey });
const ids = (list: { id: string }[]) => list.map((t) => t.id).join("");

/** Repeatable "random" tracks */
function crate(count: number): (SetTrack & { id: string })[] {
  let seed = 7;
  const next = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  return Array.from({ length: count }, (_, i) =>
    track(`t${i}`, 118 + Math.round(next() * 160) / 10, `${1 + Math.floor(next() * 12)}${next() < 0.5 ? "A" : "B"} (x)`));
}

test("steps on the Camelot wheel", () => {
  assert.equal(keySteps("8A (Am)", "8A"), 0);
  assert.equal(keySteps("8A", "8B"), 1);
  assert.equal(keySteps("12A", "1A"), 1);
  assert.equal(keySteps("1A", "7A"), 6);
  assert.equal(keySteps("8A", "9B"), 2);
  assert.equal(keySteps("8A", null), null);
  assert.equal(keySteps("13A", "8A"), null);
});

test("Warm-up goes from slow to fast", () => {
  const set = buildSet([track("c", 126, "8A"), track("a", 120, "8A"), track("d", 128, "8A"), track("b", 123, "8A")], "warmup");
  assert.equal(ids(set), "abcd");
});

test("Peak-time has its fastest track late, but not at the end", () => {
  const set = buildSet(Array.from({ length: 11 }, (_, i) => track(String.fromCharCode(97 + i), 120 + i, "8A")), "peak");
  const fastest = set.findIndex((t) => t.id === "k");
  assert.ok(fastest >= 6 && fastest <= 8, ids(set));
  assert.equal(set[0].id, "a");
});

test("Harmonic Flow finds the chain of neighbouring keys", () => {
  const set = buildSet([track("c", 124, "10A"), track("a", 124, "8A"), track("d", 124, "11A"), track("b", 124, "9A")], "harmonic");
  assert.ok(["abcd", "dcba"].includes(ids(set)), ids(set));
  assert.deepEqual(summarizeSet(set), { harmonic: 3, known: 3, maxTempoPercent: 0 });
});

test("half tempo counts as the same tempo", () => {
  const set = buildSet([track("a", 172, "8A"), track("b", 87, "8A"), track("c", 176, "8A")], "warmup");
  assert.equal(ids(set), "abc");
  assert.ok(summarizeSet(set).maxTempoPercent! < 2);
});

test("every track stays, unknown ones go last in their order", () => {
  const input = [track("x"), track("a", 128, "8A"), track("y"), track("b", 120)];
  assert.equal(ids(buildSet(input, "warmup")), "baxy");
  assert.equal(ids(input), "xayb");
  assert.deepEqual(buildSet([], "peak"), []);
  assert.equal(ids(buildSet([track("a", 120, "8A")], "peak")), "a");
  assert.equal(ids(buildSet([track("x"), track("y")], "harmonic")), "xy");
});

test("a set is a better order of the same tracks, and always the same one", () => {
  const input = crate(60);
  for (const profile of ["warmup", "peak", "harmonic"] as const) {
    const set = buildSet(input, profile);
    assert.deepEqual(set.map((t) => t.id).sort(), input.map((t) => t.id).sort());
    assert.deepEqual(buildSet(input, profile), set);
    assert.ok(summarizeSet(set).harmonic > summarizeSet(input).harmonic, profile);
  }
  assert.ok(summarizeSet(buildSet(input, "harmonic")).harmonic > 45);
});

test("a big folder is ordered fast", () => {
  const started = performance.now();
  assert.equal(buildSet(crate(800), "peak").length, 800);
  assert.ok(performance.now() - started < 3000);
});
