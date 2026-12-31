import assert from "node:assert/strict";
import { test } from "node:test";
import { colorWell, LIVE_MS } from "../src/colorWell.ts";

class FakeElement extends EventTarget {
  value = "";
  style = {};
  classList = { toggle() {} };
  setAttribute() {}
  append() {}
}

function open(t: { mock: typeof import("node:test").mock }) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const made: FakeElement[] = [];
  let nowMs = 1000;
  t.mock.method(performance, "now", () => nowMs);
  Object.assign(globalThis, {
    document: { createElement: () => { const el = new FakeElement(); made.push(el); return el; } },
    requestAnimationFrame: (run: () => void) => { run(); return 1; },
    cancelAnimationFrame: () => {},
  });
  const previews: string[] = [];
  const commits: string[] = [];
  const well = colorWell("Color", "#000000", { onPreview: (c) => previews.push(c), onCommit: (c) => commits.push(c) });
  const input = made[1];
  return {
    well, previews, commits,
    drag(color: string) { input.value = color; input.dispatchEvent(new Event("input")); },
    release: () => input.dispatchEvent(new Event("change")),
    pass(ms: number) { for (let i = 0; i < ms; i++) { nowMs++; t.mock.timers.tick(1); } },
  };
}

test("a drag shows few colors and saves only the last one", (t) => {
  const picker = open(t);
  for (let i = 0; i < 200; i++) {
    picker.drag(`#0000${i.toString(16).padStart(2, "0")}`);
    picker.pass(1);
  }
  assert.ok(picker.previews.length >= 4 && picker.previews.length <= 200 / LIVE_MS + 1, `${picker.previews.length} previews`);
  assert.deepEqual(picker.commits, []);
  picker.release();
  assert.equal(picker.previews.at(-1), "#0000c7");
  assert.deepEqual(picker.commits, ["#0000c7"]);
  const count = picker.previews.length;
  picker.pass(200);
  assert.equal(picker.previews.length, count, "nothing comes after the end");
});

test("the last color of a drag that stands still is shown", (t) => {
  const picker = open(t);
  picker.drag("#111111");
  picker.pass(5);
  picker.drag("#222222");
  picker.pass(LIVE_MS + 5);
  assert.deepEqual(picker.previews, ["#111111", "#222222"]);
});

test("a dot that goes away keeps its color once, and an untouched one saves nothing", (t) => {
  const picker = open(t);
  picker.well.commit();
  assert.deepEqual(picker.commits, []);
  picker.drag("#333333");
  picker.well.commit();
  picker.well.commit();
  assert.deepEqual([picker.previews, picker.commits], [["#333333"], ["#333333"]]);
});
