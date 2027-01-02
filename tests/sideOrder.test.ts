import test from "node:test";
import assert from "node:assert/strict";
import { forgetFolderPlace, moveKey, orderCollections, orderFolders, pruneCollectionOrder, renameCollectionPlace, saveCollectionOrder, saveFolderOrder } from "../src/sideOrder.ts";

const saved = new Map<string, string>();
Object.assign(globalThis, { localStorage: { getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => { saved.set(k, v); } } });
test.beforeEach(() => saved.clear());

const ROOT = "C:\\Music";
const dirs = (...names: string[]) => names.map((name) => ({ path: `${ROOT}\\${name}` }));
const paths = (...names: string[]) => dirs(...names).map((d) => d.path);
const shown = (...names: string[]) => orderCollections(dirs(...names)).map((d) => d.path.slice(ROOT.length + 1));
const folders = (...ids: string[]) => orderFolders(ids.map((id) => ({ id }))).map((f) => f.id);

test("a dragged item goes before another one or to the end", () => {
  const keys = ["a", "b", "c"];
  assert.deepEqual(moveKey(keys, "c", "a"), ["c", "a", "b"]);
  assert.deepEqual(moveKey(keys, "a", "c"), ["b", "a", "c"]);
  assert.deepEqual(moveKey(keys, "a", null), ["b", "c", "a"]);
});

test("a drop on the same place or of an unknown item changes nothing", () => {
  const keys = ["a", "b", "c"];
  for (const [key, before] of [["a", "a"], ["a", "b"], ["c", null], ["x", "a"], ["a", "x"]] as const) assert.equal(moveKey(keys, key, before), keys);
});

test("collections stay as the engine gives them until one is moved", () => {
  assert.deepEqual(shown("New", "Old"), ["New", "Old"]);
  assert.deepEqual(shown("Newest", "New", "Old"), ["Newest", "New", "Old"]);
});

test("new collections come above the order of the user and do not change it", () => {
  saveCollectionOrder(ROOT, paths("Old", "New"));
  assert.deepEqual(shown("New", "Old"), ["Old", "New"]);
  assert.deepEqual(shown("Newest", "Newer", "New", "Old"), ["Newest", "Newer", "Old", "New"]);
  assert.deepEqual(orderCollections([{ path: "c:/music/NEW/" }, ...dirs("Old")]).map((d) => d.path), ["C:\\Music\\Old", "c:/music/NEW/"]);
});

test("a collection deleted and downloaded again is new", () => {
  saveCollectionOrder(ROOT, paths("A", "B", "C"));
  pruneCollectionOrder(ROOT, paths("A", "B"));
  assert.deepEqual(shown("C", "B", "A"), ["C", "A", "B"]);
});

test("an empty answer and another library folder do not take the order away", () => {
  saveCollectionOrder(ROOT, paths("B", "A"));
  pruneCollectionOrder(ROOT, []);
  saveCollectionOrder("D:\\", ["D:\\X"]);
  pruneCollectionOrder("D:\\", ["D:\\Y"]);
  assert.deepEqual(shown("A", "B"), ["B", "A"]);
  assert.equal(saved.get("phazmo_collection_order"), JSON.stringify(["c:\\music\\b", "c:\\music\\a"]));
});

test("a new folder of the user stays on top after a restart", () => {
  assert.deepEqual(folders("a", "b"), ["a", "b"]);
  assert.deepEqual(folders("a", "b", "z"), ["z", "a", "b"]);
  assert.deepEqual(folders("a", "b", "y", "z"), ["y", "z", "a", "b"]);
  saveFolderOrder(["b", "z", "a", "y"]);
  forgetFolderPlace("z");
  assert.deepEqual(folders("a", "b", "y"), ["b", "a", "y"]);
});

test("a broken saved order is no order", () => {
  for (const text of ["{", "null", "{}", "5", "[1,null]"]) {
    saved.set("phazmo_folder_order", text);
    saved.set("phazmo_collection_order", text);
    assert.deepEqual(folders("a", "b"), ["a", "b"]);
    assert.deepEqual(shown("A", "B"), ["A", "B"]);
  }
});

test("a renamed collection keeps its place", () => {
  saveCollectionOrder(ROOT, paths("A", "B", "C"));
  renameCollectionPlace(`${ROOT}\\B`, `${ROOT}\\New`);
  assert.deepEqual(shown("C", "New", "A"), ["A", "New", "C"]);
  // Without an order of the user none is made
  saved.clear();
  renameCollectionPlace(`${ROOT}\\B`, `${ROOT}\\New`);
  assert.equal(saved.size, 0);
});
