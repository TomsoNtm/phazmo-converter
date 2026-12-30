import test from "node:test";
import assert from "node:assert/strict";
import { duplicateGroups, folderColumns, lowerQualityDuplicates, mixNoteFor, visibleTracks, type LibraryView } from "../src/libraryView.ts";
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
