import test from "node:test";
import assert from "node:assert/strict";
import { NAV_HISTORY_LIMIT, NavHistory, folderBelow, isInsideRoot, movedPath, parentInsideRoot, type NavPlace } from "../src/navigation.ts";

const lib = (dir: string, extra: Partial<NavPlace> = {}): NavPlace => ({
  tab: "library", dir, playlistId: null, allTracks: false, ...extra,
});
const home: NavPlace = { tab: "home", dir: "", playlistId: null, allTracks: false };
const visited = (...places: NavPlace[]) => {
  const h = new NavHistory();
  places.forEach((p) => h.record(p));
  return h;
};

test("an empty history goes nowhere", () => {
  const h = new NavHistory();
  assert.equal(h.current(), null);
  assert.equal(h.canBack(), false);
  assert.equal(h.canForward(), false);
  assert.equal(h.step(-1), null);
  assert.equal(h.step(1), null);
});

test("back and forward, and a new place drops what was ahead", () => {
  const h = visited(home, lib("C:\\Music"), lib("C:\\Music\\A"));
  assert.equal(h.canForward(), false);
  assert.equal(h.step(-1)?.dir, "C:\\Music");
  assert.equal(h.step(-1)?.tab, "home");
  assert.equal(h.step(-1), null);
  assert.equal(h.current()?.tab, "home");
  assert.equal(h.step(1)?.dir, "C:\\Music");
  h.record(lib("C:\\Music\\B"));
  assert.equal(h.canForward(), false);
  assert.equal(h.step(-1)?.dir, "C:\\Music");
  assert.equal(h.step(1)?.dir, "C:\\Music\\B");
});

test("the current place is not recorded twice", () => {
  const h = visited(home, lib("C:\\Music"), lib("c:/music/"));
  assert.equal(h.step(-1)?.tab, "home");
  h.record(home);
  assert.equal(h.canForward(), true); // the same place keeps what is ahead
});

test("a playlist, All Tracks and the folder are different places", () => {
  const h = visited(lib(""), lib("", { allTracks: true }), lib("", { playlistId: "favorites" }));
  assert.equal(h.step(-1)?.allTracks, true);
  assert.equal(h.step(-1)?.allTracks, false);
});

test("case matters outside of Windows", () => {
  const h = visited(lib("/storage/Music/a"), lib("/storage/Music/A"));
  assert.equal(h.canBack(), true);
});

test("places that are gone are skipped, also when they lead back to the current one", () => {
  const h = visited(lib("C:\\A"), lib("C:\\gone"), lib("C:\\B"), lib("C:\\gone2"), lib("C:\\B"));
  const exists = (p: NavPlace) => !p.dir.includes("gone");
  assert.equal(h.step(-1, exists)?.dir, "C:\\A");
  assert.equal(h.canBack(exists), false);
  assert.equal(h.step(1, exists)?.dir, "C:\\B");
  assert.equal(h.step(1, () => false), null);
  assert.equal(h.current()?.dir, "C:\\B");
});

test("the history keeps a limited number of places", () => {
  const h = new NavHistory();
  for (let i = 0; i < NAV_HISTORY_LIMIT + 20; i++) h.record(lib(`C:\\${i}`));
  let steps = 0;
  while (h.step(-1)) steps++;
  assert.equal(steps, NAV_HISTORY_LIMIT - 1);
  assert.equal(h.current()?.dir, "C:\\20");
});

test("a place changed by the caller does not change the history, and reset empties it", () => {
  const place = lib("C:\\Music");
  const h = visited(place);
  place.dir = "C:\\Other";
  h.current()!.dir = "C:\\Other";
  assert.equal(h.current()?.dir, "C:\\Music");
  h.reset();
  assert.equal(h.current(), null);
  assert.equal(h.canBack(), false);
});

test("the root and what lies below it are inside", () => {
  assert.equal(isInsideRoot("C:\\Music", "c:/music/"), true);
  assert.equal(isInsideRoot("C:/MUSIC/Rock", "C:\\Music"), true);
  assert.equal(isInsideRoot("\\\\nas\\share\\a", "//NAS/share"), true);
  assert.equal(isInsideRoot("/storage/Music/a", "/storage/Music"), true);
  assert.equal(isInsideRoot("C:\\Music2", "C:\\Music"), false);
  assert.equal(isInsideRoot("C:\\", "C:\\Music"), false);
  assert.equal(isInsideRoot("D:\\Music", "C:\\Music"), false);
  assert.equal(isInsideRoot("C:\\Music\\..\\Windows", "C:\\Music"), false);
  assert.equal(isInsideRoot("/storage/music", "/storage/Music"), false);
  assert.equal(isInsideRoot("storage/Music", "/storage/Music"), false);
  assert.equal(isInsideRoot("C:\\Music", ""), false);
  assert.equal(isInsideRoot("", "C:\\Music"), false);
});

test("Back stops at the library folder", () => {
  assert.equal(parentInsideRoot("C:\\Music\\Rock\\Live\\", "C:\\Music"), "C:\\Music\\Rock");
  assert.equal(parentInsideRoot("c:/music/Rock", "C:\\Music\\"), "c:/music");
  assert.equal(parentInsideRoot("C:\\Music", "C:\\Music"), null);
  assert.equal(parentInsideRoot("c:/music/", "C:\\Music"), null);
  assert.equal(parentInsideRoot("C:\\", "C:\\Music"), null);
  assert.equal(parentInsideRoot("D:\\Other\\a", "C:\\Music"), null);
  assert.equal(parentInsideRoot("C:\\Music", "C:\\"), "C:\\");
  assert.equal(parentInsideRoot("C:\\", "C:\\"), null);
  assert.equal(parentInsideRoot("\\\\nas\\share\\a", "\\\\nas\\share"), "\\\\nas\\share");
  assert.equal(parentInsideRoot("/music", "/"), "/");
  assert.equal(parentInsideRoot("/", "/"), null);
});

test("the collection of a track is told from the open folder", () => {
  assert.equal(folderBelow("C:\\Music\\Hip Hop & Rap", "c:/music/"), "Hip Hop & Rap");
  assert.equal(folderBelow("C:\\Music\\Techno\\2024", "C:\\Music"), "Techno / 2024");
  assert.equal(folderBelow("C:\\Music\\Techno\\2024", "C:\\Music\\Techno"), "2024");
  assert.equal(folderBelow("C:\\Music", "C:\\Music"), "");
  assert.equal(folderBelow("D:\\Other", "C:\\Music"), "");
});

test("paths follow a renamed folder", () => {
  const moved = (path: string) => movedPath(path, "C:\\Music\\Garage", "C:\\Music\\UK Garage");
  assert.equal(moved("c:/music/garage/"), "C:\\Music\\UK Garage");
  assert.equal(moved("C:\\Music\\Garage\\2024\\a.mp3"), "C:\\Music\\UK Garage\\2024\\a.mp3");
  for (const other of ["C:\\Music\\Garage 2\\a.mp3", "C:\\Music", ""]) assert.equal(moved(other), other);
  const h = visited(home, lib("C:\\Music\\Garage"), lib("C:\\Music\\B"));
  h.renameDir("C:\\Music\\Garage", "C:\\Music\\New");
  assert.equal(h.step(-1)?.dir, "C:\\Music\\New");
  assert.equal(h.step(-1)?.tab, "home");
});

test("Back and Forward bring the scroll of a place", () => {
  const h = new NavHistory();
  h.saveScroll(5); // nothing to keep it for
  assert.equal(h.scrollTop(), 0);
  h.record(lib("C:\\Music"));
  h.saveScroll(420);
  h.record(lib("C:\\Music\\A"));
  assert.equal(h.scrollTop(), 0);
  h.saveScroll(-3);
  assert.equal(h.scrollTop(), 0);
  h.saveScroll(77);
  assert.equal(h.step(-1)?.scrollTop, 420);
  assert.equal(h.scrollTop(), 420);
  h.record(lib("c:/music/")); // the same place keeps it
  assert.equal(h.scrollTop(), 420);
  assert.equal(h.step(1)?.scrollTop, 77);
  h.saveScroll(NaN);
  assert.equal(h.scrollTop(), 77);
});
