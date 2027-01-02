import test from "node:test";
import assert from "node:assert/strict";
import { loadModule } from "./bundle.ts";

const store = new Map<string, string>();
const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };
const globals = { localStorage: storage, IntersectionObserver: class { observe() {} disconnect() {} }, cancelAnimationFrame() {} };
const list = { addEventListener() {}, replaceChildren() {}, classList: { add() {}, remove() {}, toggle() {} } };

async function shown(path: string) {
  const { LyricsList } = await loadModule<typeof import("../src/lyrics.ts")>("src/lyrics.ts", () => null, globals);
  const host = { track: () => ({ path, title: "", artist: "" }) as never, positionSec: () => 0, isPlaying: () => false, seek() {} };
  const lyrics = new LyricsList(list as never, host, true);
  assert.equal(lyrics.getOffset(), 0);
  lyrics.setOffset(1); // no song is shown yet
  await lyrics.show();
  return lyrics;
}

test("the correction of a song goes in quarter seconds and is remembered", async () => {
  const lyrics = await shown("a.mp3");
  assert.equal(lyrics.getOffset(), 0);
  lyrics.setOffset(0.6);
  assert.equal(lyrics.getOffset(), 0.5);
  lyrics.setOffset(-1.13);
  assert.equal(lyrics.getOffset(), -1.25);
  lyrics.setOffset(NaN);
  assert.equal(lyrics.getOffset(), -1.25);
  assert.equal((await shown("a.mp3")).getOffset(), -1.25, "after a restart");
  assert.equal((await shown("b.mp3")).getOffset(), 0);
  lyrics.setOffset(0.1);
  assert.deepEqual([lyrics.getOffset(), store.get("phazmo_lyrics_offsets")], [0, "{}"]);
});
