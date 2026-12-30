import test from "node:test";
import assert from "node:assert/strict";
import { isDownloaded, ownCoverOf } from "../src/playlistCover.ts";
import type { TrackInfo } from "../src/types.ts";

const track = (artworkUrl: string, duplicateStatus = "none") => ({ artworkUrl, artworkUrlHiRes: `${artworkUrl}-hd`, duplicateStatus }) as TrackInfo;

test("only a cover of the playlist itself counts", () => {
  const tracks = [track("a"), track("b")];
  assert.equal(ownCoverOf({ kind: "playlist", artworkUrl: "own", tracks }), "own");
  assert.equal(ownCoverOf({ kind: "playlist", artworkUrl: "a", tracks }), null, "borrowed from the first song");
  assert.equal(ownCoverOf({ kind: "playlist", artworkUrl: "a-hd", tracks }), null);
  assert.equal(ownCoverOf({ kind: "playlist", artworkUrl: "a", tracks: [track("a"), track("a")] }), "a", "an album");
  assert.equal(ownCoverOf({ kind: "track", artworkUrl: "a", tracks: [track("a")] }), null);
  assert.equal(ownCoverOf({ kind: "links", artworkUrl: "own", tracks }), null, "many links pasted at once");
  assert.equal(ownCoverOf({ kind: "playlist", tracks }), null);
});

test("a folder with the same name is not enough to be the same playlist", () => {
  const list = (...statuses: string[]) => ({ tracks: statuses.map((s) => track("a", s)) });
  assert.equal(isDownloaded(list("in_folder", "in_folder", "none")), true);
  assert.equal(isDownloaded(list("in_folder", "none")), false);
  assert.equal(isDownloaded(list("in_archive", "in_archive")), false);
  assert.equal(isDownloaded(list()), false);
});
