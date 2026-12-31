import test from "node:test";
import assert from "node:assert/strict";
import { ACCENT_PRESETS, accentForegroundFor, activeAccent, applyAccentColor, DEFAULT_ACCENT, loadAccentColor, normalizeHexColor, resetAccentColor, saveAccentColor } from "../src/accentTheme.ts";
import { bandColors } from "../src/waveform.ts";

const KEY = "phazmo_accent_color";
const saved = new Map<string, string>();
Object.assign(globalThis, {
  localStorage: {
    getItem: (k: string) => saved.get(k) ?? null,
    setItem: (k: string, v: string) => { saved.set(k, v); },
    removeItem: (k: string) => { saved.delete(k); },
  },
});

function fakeRoot() {
  const vars: Record<string, string> = {};
  return { vars, root: { style: { setProperty: (name: string, value: string) => { vars[name] = value; } } } as unknown as HTMLElement };
}

test("only #RRGGBB is a color", () => {
  assert.equal(normalizeHexColor("#4F8FF7"), "#4f8ff7");
  assert.equal(normalizeHexColor("  #e78a53 "), "#e78a53");
  for (const bad of ["", "#fff", "4f8ff7", "#4f8ff7aa", "#gggggg", "red", "#4f8ff7;x", "rgb(1,2,3)"]) assert.equal(normalizeHexColor(bad), null, bad);
  assert.equal(normalizeHexColor(null as unknown as string), null);
  assert.equal(normalizeHexColor(5 as unknown as string), null);
});

test("there are eight presets and the first is the default", () => {
  assert.deepEqual(ACCENT_PRESETS.map((c) => c.value), ["#e78a53", "#5f8787", "#4f8ff7", "#9d74f7", "#38b87c", "#e85d8a", "#e05252", "#d9a441"]);
  assert.equal(DEFAULT_ACCENT, ACCENT_PRESETS[0].value);
});

test("text on the accent is dark on a light color and light on a dark one", () => {
  assert.equal(accentForegroundFor("#ffffff"), "#0d0c10");
  assert.equal(accentForegroundFor("#e78a53"), "#0d0c10");
  assert.equal(accentForegroundFor("#000000"), "#f2f1f5");
  assert.equal(accentForegroundFor("#1d2a6b"), "#f2f1f5");
  assert.equal(accentForegroundFor("#0000ff"), "#f2f1f5");
  assert.equal(accentForegroundFor("junk"), "#0d0c10");
});

test("the accent is saved and reset", () => {
  assert.equal(loadAccentColor(), DEFAULT_ACCENT);
  assert.equal(saveAccentColor("#9D74F7"), "#9d74f7");
  assert.equal(saved.get(KEY), "#9d74f7");
  assert.equal(saveAccentColor("nope"), "#9d74f7");
  assert.equal(loadAccentColor(), "#9d74f7");
  assert.equal(resetAccentColor(), DEFAULT_ACCENT);
  assert.equal(saved.has(KEY), false);
  saved.set(KEY, "url(x)");
  assert.equal(loadAccentColor(), DEFAULT_ACCENT);
});

test("applying sets the variables and the colors of the waveform", () => {
  const { vars, root } = fakeRoot();
  applyAccentColor("#4f8ff7", root);
  assert.deepEqual(vars, {
    "--primary": "#4f8ff7",
    "--primary-fg": "#0d0c10",
    "--primary-soft": "rgba(79, 143, 247, 0.14)",
    "--primary-glow": "rgba(79, 143, 247, 0.28)",
    "--primary-hi": "#689ff8",
    "--primary-rgb": "79, 143, 247",
    "--primary-tint": activeAccent().tint,
    "--primary-tint-rgb": activeAccent().tintRgb,
  });
  assert.equal(activeAccent().primary, "#4f8ff7");
  assert.equal(bandColors().low, "#4f8ff7");
  assert.equal(bandColors().high, "#5f8787");
  // The highs stay apart from an accent that looks like them
  applyAccentColor("#5f8787", root);
  assert.equal(bandColors().high, "#e78a53");
  applyAccentColor("junk", root);
  assert.deepEqual(bandColors(), { low: "#e78a53", mid: "#ffd5b8", high: "#5f8787" });
});
