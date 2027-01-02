import test, { beforeEach } from "node:test";
import assert from "node:assert/strict";
import {
  clearPlayerSession, loadPlayerSession, loadSidebarCollapsed, loadToolsOpen,
  savePlayerSession, saveSidebarCollapsed, saveToolsOpen, type PlayerSession,
} from "../src/sessionState.ts";

const KEY = "phazmo_session_v1";
const store = new Map<string, string>();
const storage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
};
const useStorage = (value: unknown) => Object.defineProperty(globalThis, "localStorage", { value, configurable: true });

beforeEach(() => {
  store.clear();
  useStorage(storage);
});

const session: PlayerSession = {
  trackPath: "C:\\Music\\a.mp3", positionSec: 12.5, contextLabel: "Favorites", contextDir: "",
  contextPlaylistId: "favorites", contextAllTracks: false, savedAtMs: 1000,
};

test("a session is saved, read and cleared", () => {
  assert.equal(loadPlayerSession(), null);
  savePlayerSession(session);
  assert.ok(store.has(KEY));
  assert.deepEqual(loadPlayerSession(), session);
  const folder = { ...session, positionSec: 0, contextPlaylistId: null, contextDir: "C:\\Music", contextAllTracks: true };
  savePlayerSession(folder);
  assert.deepEqual(loadPlayerSession(), folder);
  clearPlayerSession();
  assert.equal(loadPlayerSession(), null);
});

test("a wrong time does not replace the last good session", () => {
  savePlayerSession(session);
  for (const positionSec of [NaN, -1, Infinity]) savePlayerSession({ ...session, positionSec });
  savePlayerSession({ ...session, savedAtMs: NaN });
  savePlayerSession({ ...session, trackPath: "" });
  assert.deepEqual(loadPlayerSession(), session);
});

test("broken or foreign data is ignored", () => {
  const wrong = [
    "{not json", "null", "5", '"text"', "[]", "{}",
    JSON.stringify({ ...session, trackPath: 5 }),
    JSON.stringify({ ...session, positionSec: "3" }),
    JSON.stringify({ ...session, positionSec: -3 }),
    JSON.stringify({ ...session, contextLabel: undefined }),
    JSON.stringify({ ...session, contextDir: null }),
    JSON.stringify({ ...session, contextPlaylistId: 1 }),
    JSON.stringify({ ...session, contextAllTracks: "yes" }),
  ];
  for (const raw of wrong) {
    store.set(KEY, raw);
    assert.equal(loadPlayerSession(), null, raw);
  }
  store.set(KEY, JSON.stringify({ ...session, extra: 1 }));
  assert.deepEqual(loadPlayerSession(), session);
});

test("the sidebar and the Tools bar are remembered", () => {
  assert.equal(loadSidebarCollapsed(), false);
  assert.equal(loadToolsOpen(), false);
  saveSidebarCollapsed(true);
  assert.equal(loadSidebarCollapsed(), true);
  assert.equal(loadToolsOpen(), false);
  saveToolsOpen(true);
  saveSidebarCollapsed(false);
  assert.equal(loadSidebarCollapsed(), false);
  assert.equal(loadToolsOpen(), true);
});

test("a storage that throws stops nothing", () => {
  const fail = () => { throw new Error("denied"); };
  useStorage({ getItem: fail, setItem: fail, removeItem: fail });
  savePlayerSession(session);
  clearPlayerSession();
  saveSidebarCollapsed(true);
  saveToolsOpen(true);
  assert.equal(loadPlayerSession(), null);
  assert.equal(loadSidebarCollapsed(), false);
  assert.equal(loadToolsOpen(), false);
});

test("Up Next is kept with the session, and a broken one does not lose the song", () => {
  savePlayerSession({ ...session, upNextPaths: ["C:\\Music\\b.mp3"] });
  assert.deepEqual(loadPlayerSession()?.upNextPaths, ["C:\\Music\\b.mp3"]);
  store.set(KEY, JSON.stringify({ ...session, upNextPaths: ["a", 5, ""] }));
  assert.deepEqual(loadPlayerSession()?.upNextPaths, ["a"]);
  store.set(KEY, JSON.stringify({ ...session, upNextPaths: "a" }));
  assert.deepEqual(loadPlayerSession(), session);
});
