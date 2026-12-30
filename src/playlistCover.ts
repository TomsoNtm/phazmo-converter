/** The cover that a playlist or album has at its source. */
import type { ResolveResult } from "./types";

/** Services without a cover of the playlist repeat the one of its first song. That is no cover of its own, unless all songs share it, as on an album. */
export function ownCoverOf({ kind, artworkUrl, tracks }: Pick<ResolveResult, "kind" | "artworkUrl" | "tracks">): string | null {
  if (kind === "track" || kind === "links" || !artworkUrl) return null;
  const covers = tracks.map((t) => [t.artworkUrl, t.artworkUrlHiRes]);
  const isOfFirst = covers[0]?.includes(artworkUrl) ?? false;
  return isOfFirst && !covers.every((c) => c.includes(artworkUrl)) ? null : artworkUrl;
}

/** Another playlist may only have the same name as a folder, so most of its songs have to be there. */
export const isDownloaded = ({ tracks }: Pick<ResolveResult, "tracks">): boolean =>
  tracks.filter((t) => t.duplicateStatus === "in_folder").length * 2 > tracks.length;
