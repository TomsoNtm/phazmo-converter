import test from "node:test";
import assert from "node:assert/strict";
import { loadModule } from "./bundle.ts";

interface PlaylistsModule {
  bindPlaylists(host: object): void;
  loadPlaylists(): Promise<void>;
  toggleFavorite(path: string): Promise<void>;
  isFavorite(path: string): boolean;
  addToFolder(id: string, paths: string[]): Promise<void>;
  setOpenPlaylist(id: string | null): void;
  removeFromOpenPlaylist(paths: string[]): Promise<void>;
  moveInOpenPlaylist(paths: string[], before: string | null): Promise<void>;
  keepInPlaylists(paths: string[], targetDir: string): Promise<void>;
  openPlaylist(): { tracks: string[]; collections: string[] } | null;
  moveTrackInOrder(tracks: string[], fromIndex: number, toIndex: number): string[];
}

test("an older list from the disk does not take back a new favorite", async () => {
  const onDisk = { id: "favorites", name: "Favorites", tracks: [] as string[], collections: [], updatedMs: 0 };
  let reads = 0;
  let release = () => {};
  const mod = await loadModule<PlaylistsModule>("src/playlists.ts", async (command) => {
    if (command === "toggle_favorite_track") {
      onDisk.tracks = ["C:\\a.mp3"];
      return { ...onDisk };
    }
    const answer = [{ ...onDisk }];
    if (++reads === 1) await new Promise<void>((done) => { release = done; });
    return answer;
  });
  mod.bindPlaylists({ onChange() {} });
  const loading = mod.loadPlaylists();
  await mod.toggleFavorite("C:\\a.mp3");
  release();
  await loading;
  assert.equal(mod.isFavorite("c:\\A.mp3"), true);
  assert.equal(reads, 2);
});

/** A playlist of an older version with a whole album in it, and an engine that keeps it. `album` is what the disk gives for the folder. */
async function withOldPlaylist(album: string[], id = "old") {
  const list = { id, name: "Old", tracks: ["C:\\M\\loose.mp3"], collections: ["C:\\M\\Album"], updatedMs: 0 };
  const toasts: string[] = [];
  const mod = await loadModule<PlaylistsModule>("src/playlists.ts", (command, args) => {
    const paths = args.paths as string[];
    const has = (path: string) => list.tracks.some((t) => t.toLowerCase() === path.toLowerCase());
    if (command === "list_local_playlists") return [structuredClone(list)];
    if (command === "add_tracks_to_local_playlist") for (const path of paths) if (!has(path)) list.tracks.push(path);
    if (command === "remove_tracks_from_local_playlist") list.tracks = list.tracks.filter((t) => !paths.includes(t));
    if (command === "remove_collection_from_local_playlist") list.collections = list.collections.filter((dir) => dir !== args.dir);
    if (command === "toggle_favorite_track") {
      const path = args.path as string;
      list.tracks = has(path) ? list.tracks.filter((t) => t.toLowerCase() !== path.toLowerCase()) : [...list.tracks, path];
    }
    return structuredClone(list);
  });
  mod.bindPlaylists({ onChange() {}, showToast: (text: string) => { toasts.push(text); }, countOf: () => 0, pathsInDir: async () => album });
  await mod.loadPlaylists();
  return { mod, list, toasts };
}
const ALBUM = ["C:\\M\\Album\\1.mp3", "C:\\M\\Album\\2.mp3"];

test("adding a track turns an old collection into its tracks", async () => {
  const { mod, list, toasts } = await withOldPlaylist(ALBUM);
  await mod.addToFolder("old", ["C:\\M\\new.mp3", ALBUM[0]]);
  assert.deepEqual(list.tracks, ["C:\\M\\loose.mp3", ...ALBUM, "C:\\M\\new.mp3"]);
  assert.deepEqual(list.collections, []);
  assert.deepEqual(toasts, ['Added 1 track to "Old"']);
});

test("one track of an old collection can be removed", async () => {
  const { mod, list } = await withOldPlaylist(ALBUM);
  mod.setOpenPlaylist("old");
  await mod.removeFromOpenPlaylist(["c:\\m\\album\\1.MP3"]);
  assert.deepEqual(list.tracks, ["C:\\M\\loose.mp3", ALBUM[1]]);
  assert.deepEqual(list.collections, []);
});

test("an old collection that cannot be read is not lost", async () => {
  const { mod, list } = await withOldPlaylist([]);
  await mod.addToFolder("old", ["C:\\M\\new.mp3"]);
  assert.deepEqual(list.tracks, ["C:\\M\\loose.mp3", "C:\\M\\new.mp3"]);
  assert.deepEqual(list.collections, ["C:\\M\\Album"]);
});

test("the heart takes a song of an old collection out of Favorites", async () => {
  const { mod, list } = await withOldPlaylist(ALBUM, "favorites");
  assert.equal(mod.isFavorite(ALBUM[0]), true);
  assert.equal(mod.isFavorite("C:\\M\\Album 2\\1.mp3"), false);
  await mod.toggleFavorite(ALBUM[0]);
  assert.equal(mod.isFavorite(ALBUM[0]), false);
  assert.equal(mod.isFavorite(ALBUM[1]), true);
  assert.deepEqual(list.tracks, ["C:\\M\\loose.mp3", ALBUM[1]]);
});

test("a track moves to its new place and the others keep their order", async () => {
  const { moveTrackInOrder } = await loadModule<PlaylistsModule>("src/playlists.ts", () => null);
  const tracks = ["a", "b", "c", "d"];
  assert.deepEqual(moveTrackInOrder(tracks, 0, 2), ["b", "c", "a", "d"]);
  assert.deepEqual(moveTrackInOrder(tracks, 3, 0), ["d", "a", "b", "c"]);
  assert.deepEqual(moveTrackInOrder(tracks, 1, 1), tracks);
  for (const [from, to] of [[-1, 0], [0, 4], [4, 0], [0.5, 1]]) assert.deepEqual(moveTrackInOrder(tracks, from, to), tracks);
  assert.deepEqual(tracks, ["a", "b", "c", "d"]);
  assert.notEqual(moveTrackInOrder(tracks, 0, 0), tracks);
});

test("a new order is shown at once, saved, and taken back when it cannot be saved", async () => {
  const list = { id: "p", name: "Mix", tracks: ["C:\\a", "C:\\b", "C:\\gone", "C:\\c", "C:\\d"], collections: [], updatedMs: 0 };
  const shown: string[] = [];
  let isBroken = false;
  const mod = await loadModule<PlaylistsModule>("src/playlists.ts", (command, { tracks }) => {
    if (command === "reorder_local_playlist") {
      if (isBroken) throw "disk";
      list.tracks = tracks as string[];
    }
    return command === "list_local_playlists" ? [structuredClone(list)] : structuredClone(list);
  });
  const names = () => mod.openPlaylist()!.tracks.map((t) => t.slice(3)).join(" ");
  mod.bindPlaylists({ showToast() {}, onReorder: () => { shown.push(names()); } });
  await mod.loadPlaylists();
  mod.setOpenPlaylist("p");
  await mod.moveInOpenPlaylist(["C:\\d"], "c:\\B");
  assert.deepEqual(shown, ["a d b gone c", "a d b gone c"]);
  await mod.moveInOpenPlaylist(["C:\\a", "C:\\b"], null);
  assert.equal(names(), "d gone c a b");
  assert.deepEqual(list.tracks.map((t) => t.slice(3)).join(" "), names());
  isBroken = true;
  await mod.moveInOpenPlaylist(["C:\\b"], "C:\\d");
  assert.deepEqual(shown.slice(-2), ["b d gone c a", "d gone c a b"]);
});

test("a track that leaves the folder of an old collection stays in the playlist", async () => {
  const { mod, list } = await withOldPlaylist(ALBUM);
  await mod.keepInPlaylists(ALBUM, "C:\\M\\Album\\CD 1");
  await mod.keepInPlaylists(["C:\\M\\other.mp3"], "C:\\M\\Hardbass");
  assert.deepEqual(list.collections, ["C:\\M\\Album"], "nothing leaves the folder");
  await mod.keepInPlaylists([ALBUM[0]], "C:\\M\\Hardbass");
  assert.deepEqual([list.tracks, list.collections], [["C:\\M\\loose.mp3", ...ALBUM], []]);
});
