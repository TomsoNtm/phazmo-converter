import { invoke } from "@tauri-apps/api/core";
import { linksInText } from "./text";
import type { ResolveResult } from "./types";

/** Song lists pasted into the link field as plain text. */
let pasted: { label: string; text: string } | null = null;

const SONG_LINE = /\S(?:\t+|\s+[-–—−]+\s*|\s*[–—]\s*|[-−]\s+)\S/;

/** Keeps a pasted song list and returns the label for the link field; null when the text is not one. */
export function takeTracklist(text: string): string | null {
  const songs = text.split(/\r?\n/).filter((line) => SONG_LINE.test(line.replace(/https?:\/\/\S+/g, " ").trim()));
  if (songs.length < 2 || songs.length <= linksInText(text).length) return null;
  pasted = { label: `Tracklist (${songs.length} lines)`, text };
  return pasted.label;
}

/** The song list or the single "Artist - Title" behind the text of the link field; null for links. */
export function songTextOf(raw: string): string | null {
  if (pasted?.label === raw) return pasted.text;
  return SONG_LINE.test(raw) && linksInText(raw).length === 0 ? raw : null;
}

/** A list becomes a playlist, a single song opens like a normal link to one track. */
export async function resolveTracklist(text: string, outputDir: string, createPlaylistSubfolder: boolean): Promise<ResolveResult> {
  const { list, skipReasons } = await invoke<{ list: ResolveResult; skipReasons: (string | null)[] }>("parse_tracklist", {
    text, outputDir, createPlaylistSubfolder,
  });
  list.tracks.forEach((t, i) => { t.skipReason = skipReasons[i] ?? undefined; });
  const [first] = list.tracks;
  if (list.tracks.length > 1 || first.skipReason) return list;
  return { ...list, kind: "track", title: first.title, artist: first.artist };
}
