import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { arrangePalette, type PaletteCommand } from "../src/paletteGroups.ts";

const run = () => {};
const commands: PaletteCommand[] = [
  { group: "Recent tracks", label: "Midnight City — M83", run },
  { group: "Navigation", label: "Library", kbd: "G L", run },
  { group: "Actions", label: "New Playlist", run },
  { group: "Navigation", label: "Downloader", kbd: "G D", run },
];
const shown = (words: string[]) => arrangePalette(commands, words).groups.map((g) => [g.name, g.rows.map((r) => r.command.label)]);

test("actions stand on top, then places, then tracks", () => {
  assert.deepEqual(shown([]), [["Actions", ["New Playlist"]], ["Navigation", ["Library", "Downloader"]], ["Recent tracks", ["Midnight City — M83"]]]);
  assert.equal(arrangePalette(commands, []).offersOnline, false);
});

test("rare commands show up only in a search", () => {
  const rare: PaletteCommand[] = [{ group: "Actions", label: "Switch Format → FLAC", isRare: true, run }];
  assert.deepEqual(arrangePalette(rare, []).groups, []);
  assert.equal(arrangePalette(rare, ["flac"]).groups.length, 1);
});

test("a search keeps only the groups with a match", () => {
  assert.deepEqual(shown(["midnight"]), [["Tracks", ["Midnight City — M83"]]]);
  assert.equal(arrangePalette(commands, ["midnight"]).offersOnline, false);
});

test("words that no song has can be searched online", () => {
  assert.deepEqual(arrangePalette(commands, ["zzz"]), { groups: [], offersOnline: true });
  assert.equal(arrangePalette(commands, ["playlist"]).offersOnline, true, "a command with this word is not a song");
});

test("no command starts with Go to", () => {
  assert.doesNotMatch(readFileSync("src/main.ts", "utf8"), /label: [`"]Go to /);
});
