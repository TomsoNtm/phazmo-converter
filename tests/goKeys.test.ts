import test from "node:test";
import assert from "node:assert/strict";
import { GoKeys } from "../src/goKeys.ts";

const key = (name: string, extra = {}) => ({ key: name, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, repeat: false, ...extra });

test("G D and G L open the Downloader and the Library", () => {
  const go = new GoKeys();
  assert.equal(go.press(key("g"), true, 0), "wait");
  assert.equal(go.press(key("d"), true, 300), "home");
  assert.equal(go.press(key("G"), true, 1000), "wait"); // Caps Lock
  assert.equal(go.press(key("L"), true, 1100), "library");
  assert.equal(go.press(key("l"), true, 1200), null, "the L alone keeps its own meaning");
});

test("the second key has to come soon, and another key ends the wait", () => {
  const go = new GoKeys();
  go.press(key("g"), true, 0);
  assert.equal(go.press(key("l"), true, 5000), null);
  go.press(key("g"), true, 6000);
  assert.equal(go.press(key("m"), true, 6100), null);
  assert.equal(go.press(key("d"), true, 6200), null);
  go.press(key("g"), true, 7000);
  assert.equal(go.press(key("g", { repeat: true }), true, 7100), null);
  assert.equal(go.press(key("d"), true, 7200), "home", "a held G is still one G");
});

test("nothing happens in a text field, over an open window or with a modifier", () => {
  const go = new GoKeys();
  assert.equal(go.press(key("g"), false, 0), null);
  assert.equal(go.press(key("d"), true, 100), null);
  go.press(key("g"), true, 1000);
  assert.equal(go.press(key("d"), false, 1100), null);
  for (const name of ["ctrlKey", "metaKey", "altKey", "shiftKey"]) {
    assert.equal(go.press(key("g", { [name]: true }), true, 2000), null);
    go.press(key("g"), true, 3000);
    assert.equal(go.press(key("d", { [name]: true }), true, 3100), null);
  }
});

test("G S opens Settings", () => {
  const go = new GoKeys();
  go.press(key("g"), true, 0);
  assert.equal(go.press(key("s"), true, 100), "settings");
});

test("the wait for the second key is told, and ends by itself", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const go = new GoKeys();
  const told: boolean[] = [];
  go.onPendingChange = (active) => told.push(active);
  go.press(key("g"), true, 0);
  go.press(key("g", { repeat: true }), true, 100);
  assert.deepEqual(told, [true]);
  go.press(key("l"), true, 200);
  assert.deepEqual(told, [true, false]);
  t.mock.timers.tick(5000);
  assert.deepEqual(told, [true, false]);
  go.press(key("g"), true, 6000);
  t.mock.timers.tick(1200);
  assert.deepEqual(told, [true, false, true, false]);
  go.press(key("m"), true, 8000);
  assert.deepEqual(told, [true, false, true, false]);
});
