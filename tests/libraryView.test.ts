import test from "node:test";
import assert from "node:assert/strict";
import { duplicateGroups, folderColumns, hasSameItems, isAscending, keepSameTracks, lowerQualityDuplicates, matchesQuery, mixNoteFor, nextSort, trackCollectionName, tracksWithText, visibleTracks, type LibraryView } from "../src/libraryView.ts";
import type { LibraryTrack } from "../src/types.ts";

let made = 0;
const track = (title: string, more: Partial<LibraryTrack> = {}): LibraryTrack => ({
  path: `C:\\M\\${++made}.mp3`, filename: `${made}.mp3`, title, artist: "Artist", durationSec: 200, ext: "mp3", sizeBytes: 100, modifiedMs: made, ...more,
});
const show = (tracks: LibraryTrack[], view: Partial<LibraryView>) =>
  visibleTracks(tracks, { ext: "all", sort: "newest", text: "", mix: null, tempoRange: 0, ...view }, duplicateGroups(tracks)).map((t) => t.title);

test("filters and search", () => {
  const list = [track("Żółta Łódź"), track("Ocean", { ext: "FLAC", bpm: 127.5 }), track("Rain", { album: "Oceans", initialKey: "8A (Am)" })];
  assert.deepEqual(show(list, {}), ["Rain", "Ocean", "Żółta Łódź"]);
  assert.deepEqual(show(list, { ext: "flac" }), ["Ocean"]);
  assert.deepEqual(show(list, { text: "zolta lodz" }), ["Żółta Łódź"]);
  assert.deepEqual(show(list, { text: "ocean" }), ["Rain", "Ocean"]);
  assert.deepEqual(show(list, { text: "127.5" }), ["Ocean"]);
  assert.deepEqual(show(list, { text: "8a" }), ["Rain"]);
});

test("every word of the search may be in another field", () => {
  const list = [
    track("GANG", { artist: "MASNO" }),
    track("Lady in Red", { artist: "Borys LBD" }),
    track("Zlą noc", { artist: "Łona", album: "Miasto", filename: "lona_live.mp3", bpm: 90, initialKey: "8A (Am)" }),
  ];
  const found = (text: string) => show(list, { sort: "manual", text });
  assert.deepEqual(found("masno gang"), ["GANG"]);
  assert.deepEqual(found("borys lbd lady"), ["Lady in Red"]);
  assert.deepEqual(found("zla lona"), ["Zlą noc"]);
  assert.deepEqual(found("zlą łona"), ["Zlą noc"]);
  assert.deepEqual(found("miasto live"), ["Zlą noc"]);
  assert.deepEqual(found("lona 90"), ["Zlą noc"]);
  assert.deepEqual(found("8a (am)"), ["Zlą noc"]);
  assert.deepEqual(found("  masno    gang  "), ["GANG"]);
  assert.deepEqual(found("masno lady"), []);
  assert.deepEqual(found(""), ["GANG", "Lady in Red", "Zlą noc"]);
  assert.deepEqual(found("   "), ["GANG", "Lady in Red", "Zlą noc"]);
});

test("matchesQuery for names of collections and songs", () => {
  assert.equal(matchesQuery("masno gang", "GANG", "MASNO"), true);
  assert.equal(matchesQuery("borys lbd lady", "Lady in Red", "Borys LBD", undefined, null), true);
  assert.equal(matchesQuery("ZOLTA lodz", "Żółta Łódź"), true);
  assert.equal(matchesQuery("Żółta Łódź", "zolta lodz"), true);
  assert.equal(matchesQuery("masno lady", "GANG", "MASNO"), false);
  // A word does not run from one field into the next
  assert.equal(matchesQuery("gangmasno", "GANG", "MASNO"), false);
  assert.equal(matchesQuery("", "GANG"), true);
  assert.equal(matchesQuery("  "), true);
  assert.equal(matchesQuery("gang", null, undefined), false);
});

test("sorting puts tracks without a value last", () => {
  const list = [track("C"), track("A", { bpm: 140, initialKey: "10A" }), track("B", { bpm: 90, initialKey: "2B" }), track("D", { bpm: 90, initialKey: "2A" })];
  assert.deepEqual(show(list, { sort: "name" }), ["A", "B", "C", "D"]);
  assert.deepEqual(show(list, { sort: "bpm" }), ["B", "D", "A", "C"]);
  assert.deepEqual(show(list, { sort: "key" }), ["D", "B", "A", "C"]);
});

test("Harmonic Mix shows the track itself, then the closest tempo", () => {
  const me = track("Me", { bpm: 124, initialKey: "8A" });
  const list = [track("Far", { bpm: 140, initialKey: "8B" }), track("Half", { bpm: 62.5, initialKey: "7A" }), track("No BPM", { initialKey: "9A" }), track("Other key", { bpm: 124, initialKey: "3A" }), me];
  const mix = { path: me.path, key: "8A", bpm: 124 };
  assert.deepEqual(show(list, { mix }), ["Me", "Half", "Far", "No BPM"]);
  assert.deepEqual(show(list, { mix, tempoRange: 3 }), ["Me", "Half", "No BPM"]);
  assert.equal(mixNoteFor(mix, list[1]), "+1 BPM at ×2 · key −1");
});

test("the best file of a duplicate group is kept, and copies made on purpose", () => {
  const list = [
    track("Song (Official Video)"), track("Song", { ext: "flac" }), track("song", { sizeBytes: 900 }), track("Song", { filename: "Song (trimmed).mp3" }),
    track("Song", { durationSec: 320 }), track("Song", { artist: "Someone else" }), track("Song", { durationSec: 0 }),
  ];
  const groups = duplicateGroups(list);
  assert.equal(groups.size, 4);
  assert.deepEqual(lowerQualityDuplicates(list, groups).sort(), [list[0].path, list[2].path].sort());
  assert.deepEqual(show(list, { ext: "dups" }).slice(0, 2), ["Song", "song"]);
});

test("a lossless file made from a stream does not replace the native one", () => {
  const worse = (list: LibraryTrack[]) => lowerQualityDuplicates(list, duplicateGroups(list));
  const m4a = track("Song", { ext: "m4a", fromStream: true });
  const opus = track("Song", { ext: "opus", fromStream: true });
  const mp3 = track("Song", { fromStream: true });
  const streamFlac = track("Song", { ext: "flac", sizeBytes: 9000, fromStream: true });
  const ownFlac = track("Song", { ext: "flac" });
  assert.deepEqual(worse([streamFlac, m4a]), [streamFlac.path]);
  assert.deepEqual(worse([streamFlac, opus]), [streamFlac.path]);
  assert.deepEqual(worse([streamFlac, mp3]), [mp3.path]);
  assert.deepEqual(worse([ownFlac, m4a, streamFlac]).sort(), [m4a.path, streamFlac.path].sort());
  // Exported WAV files have no tags, so their source is not known
  const wav = track("Song", { ext: "wav" });
  assert.deepEqual(worse([wav, m4a]), []);
  assert.deepEqual(worse([wav, mp3]), [mp3.path]);
  assert.deepEqual(worse([wav, track("Song", { ext: "m4a" })]).length, 1);
});

test("a playlist keeps its own order", () => {
  const list = [track("Second"), track("Alpha"), track("Third", { ext: "wav" })];
  assert.deepEqual(show(list, { sort: "manual" }), ["Second", "Alpha", "Third"]);
  assert.deepEqual(show(list, { sort: "manual", ext: "mp3" }), ["Second", "Alpha"]);
});

test("no folder stands alone in the last row", () => {
  assert.equal(folderColumns(5, 900), 3);
  assert.equal(folderColumns(5, 1412), 7);
  assert.equal(folderColumns(9, 900), 3);
  assert.equal(folderColumns(8, 900), 4);
  assert.equal(folderColumns(3, 150), 1);
  for (let n = 2; n < 40; n++) assert.notEqual(n % folderColumns(n, 1100) === 1 && n > folderColumns(n, 1100) && folderColumns(n, 1100) > 2, true, String(n));
});

test("filtering the sorted list gives the same as sorting the filtered one", () => {
  const list = Array.from({ length: 60 }, (_, i) => track(`Song ${i % 7}`, { artist: `Artist ${i % 5}`, bpm: i % 3 ? 120 + (i % 4) : undefined, sizeBytes: i % 6, modifiedMs: i % 9, initialKey: i % 2 ? `${(i % 12) + 1}A` : undefined }));
  for (const sort of ["manual", "newest", "name", "artist", "bpm", "key", "size"] as const) {
    for (const text of ["", "song 3", "artist 2", "121", "4a"]) {
      const view: LibraryView = { ext: "all", sort, text: "", mix: null, tempoRange: 0 };
      assert.deepEqual(tracksWithText(visibleTracks(list, view, new Map()), text), visibleTracks(list, { ...view, text }, new Map()), `${sort} ${text}`);
    }
  }
  assert.notEqual(tracksWithText(list, ""), list);
});

test("a new scan keeps the objects of tracks that have not changed", () => {
  const old = [track("A", { bpm: 120 }), track("B"), track("C")];
  const known = new Map(old.map((t) => [t.path, t]));
  const scan = old.map((t) => ({ ...t, album: null as unknown as undefined }));
  assert.ok(hasSameItems(keepSameTracks(scan, known), old));
  scan[1].title = "B2";
  scan[2] = { ...scan[2], bpm: 99 };
  const now = keepSameTracks([...scan, track("D")], known);
  assert.equal(now[0], old[0]);
  assert.deepEqual([now[1].title, now[2].bpm, now[3].title], ["B2", 99, "D"]);
  assert.equal(hasSameItems(now, old), false);
});

test("a column sorts both ways, and tracks without a value stay last", () => {
  const list = [
    track("B", { bpm: 90, durationSec: 300, sizeBytes: 5, artist: "X" }), track("A", { durationSec: 0, sizeBytes: 9, artist: "Z" }),
    track("C", { bpm: 140, durationSec: 100, sizeBytes: 7, artist: "Y" }),
  ];
  const both = (sort: LibraryView["sort"]) => [show(list, { sort }).join(""), show(list, { sort, isReversed: true }).join("")];
  assert.deepEqual(both("name"), ["ABC", "CBA"]);
  assert.deepEqual(both("artist"), ["BCA", "ACB"]);
  assert.deepEqual(both("bpm"), ["BCA", "CBA"]);
  assert.deepEqual(both("time"), ["CBA", "BCA"]);
  assert.deepEqual(both("size"), ["ACB", "BCA"]);
  assert.deepEqual(both("newest"), ["CAB", "BAC"]);
});

test("a second click on a column turns it around, another column starts its own way", () => {
  const first = nextSort({ sort: "newest", isReversed: false }, "name");
  assert.deepEqual(first, { sort: "name", isReversed: false });
  const second = nextSort(first, "name");
  assert.deepEqual(second, { sort: "name", isReversed: true });
  assert.deepEqual(nextSort(second, "name"), first);
  assert.deepEqual(nextSort(second, "size"), { sort: "size", isReversed: false });
  assert.deepEqual([isAscending("name", false), isAscending("name", true), isAscending("size", false), isAscending("size", true)], [true, false, false, true]);
});

test("the collection of a track is the folder right below the root", () => {
  assert.equal(trackCollectionName("C:\\Music\\Techno\\a.mp3", "C:\\Music"), "Techno");
  assert.equal(trackCollectionName("C:\\Music\\Techno\\2024\\a.mp3", "C:\\Music\\"), "Techno");
  assert.equal(trackCollectionName("c:/music/Łona Live/a.mp3", "C:\\Music"), "Łona Live");
  assert.equal(trackCollectionName("D:\\Sets\\a.mp3", "D:\\"), "Sets");
  assert.equal(trackCollectionName("\\\\nas\\share\\Rap\\a.mp3", "\\\\nas\\share"), "Rap");
  assert.equal(trackCollectionName("C:\\Music\\a.mp3", "C:\\Music"), null);
  assert.equal(trackCollectionName("C:\\Music 2\\Techno\\a.mp3", "C:\\Music"), null);
  assert.equal(trackCollectionName("D:\\Other\\a.mp3", "C:\\Music"), null);
  assert.equal(trackCollectionName("C:\\Music\\Techno\\a.mp3", ""), null);
});
