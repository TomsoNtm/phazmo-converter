import test from "node:test";
import assert from "node:assert/strict";
import { FOLDER_ICONS, folderColor, folderIconSvg, forgetFolderColor, getFolderIcon, removeFolderIcon, saveFolderColor, setFolderIcon } from "../src/folderColors.ts";

const KEY = "phazmo_folder_colors";
const ICON_KEY = "phazmo_folder_icons";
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

test("any color of #RRGGBB can be saved", () => {
  saved.delete(KEY);
  saveFolderColor("a", "#12ABef");
  assert.equal(folderColor("a"), "#12abef");
  saveFolderColor("a", "red;x");
  assert.equal(folderColor("a"), "#12abef");
  saveFolderColor("a", "#e78a53");
  assert.equal(saved.get(KEY), "{}");
});

test("there are twenty icons of one kind", () => {
  assert.deepEqual(Object.keys(FOLDER_ICONS), ["folder", "music", "headphones", "disc", "flame", "star", "bolt", "moon", "sun", "heart", "car", "dumbbell", "gamepad", "mic", "wave", "crown", "coffee", "globe", "spark", "ghost"]);
  assert.equal(new Set(Object.values(FOLDER_ICONS)).size, 20);
  for (const key of Object.keys(FOLDER_ICONS)) {
    const svg = folderIconSvg(key);
    assert.match(svg, /^<svg [^>]*viewBox="0 0 24 24"[^>]*stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/);
    assert.ok(svg.includes(FOLDER_ICONS[key]) && svg.endsWith("</svg>"));
  }
  assert.equal(folderIconSvg("nope"), folderIconSvg("folder"));
  assert.equal(folderIconSvg("toString"), folderIconSvg("folder"));
});

test("a folder keeps its icon until it is removed", () => {
  assert.equal(getFolderIcon("a"), "folder");
  setFolderIcon("a", "flame");
  setFolderIcon("b", "car");
  setFolderIcon("a", "nope");
  assert.equal(getFolderIcon("a"), "flame");
  removeFolderIcon("a");
  assert.equal(getFolderIcon("a"), "folder");
  assert.equal(saved.get(ICON_KEY), '{"b":"car"}');
  setFolderIcon("b", "folder");
  assert.equal(saved.get(ICON_KEY), "{}");
});

test("a deleted folder leaves neither color nor icon", () => {
  saveFolderColor("gone", "#123456");
  setFolderIcon("gone", "ghost");
  forgetFolderColor("gone");
  assert.equal(folderColor("gone"), "#e78a53");
  assert.equal(getFolderIcon("gone"), "folder");
});

test("broken saved icons give the plain folder", () => {
  for (const text of ["{", "null", "[]", '{"a":"nope"}', '{"a":5}', '{"a":"toString"}']) {
    saved.set(ICON_KEY, text);
    assert.equal(getFolderIcon("a"), "folder");
  }
});
