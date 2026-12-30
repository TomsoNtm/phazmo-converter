import test from "node:test";
import assert from "node:assert/strict";
import { folderColor, forgetFolderColor, saveFolderColor } from "../src/folderColors.ts";

const KEY = "phazmo_folder_colors";
const saved = new Map<string, string>();
Object.assign(globalThis, { localStorage: { getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => { saved.set(k, v); } } });

test("a folder keeps its color until it is deleted", () => {
  assert.equal(folderColor("a"), "#e78a53");
  saveFolderColor("a", "#5f8787");
  saveFolderColor("b", "#cf6666");
  assert.equal(folderColor("a"), "#5f8787");
  forgetFolderColor("a");
  assert.equal(folderColor("a"), "#e78a53");
  assert.equal(saved.get(KEY), '{"b":"#cf6666"}');
});

test("broken or unknown saved colors give the default one", () => {
  for (const text of ["{", "null", "[]", '{"a":"red;x"}', '{"a":5}']) {
    saved.set(KEY, text);
    assert.equal(folderColor("a"), "#e78a53");
  }
});
