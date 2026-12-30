import test from "node:test";
import assert from "node:assert/strict";
import { loadModule } from "./bundle.ts";

interface PlaylistsModule {
  bindPlaylists(host: object): void;
  loadPlaylists(): Promise<void>;
  toggleFavorite(path: string): Promise<void>;
  isFavorite(path: string): boolean;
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
