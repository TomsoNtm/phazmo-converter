import { invoke } from "@tauri-apps/api/core";
import { extractUrlsFromText } from "./text";
import type { ResolveResult } from "./types";

/** Song lists pasted into the link field as plain text. */
let pasted: { label: string; text: string } | null = null;

const SONG_LINE = /\S(?:\t+|\s+[-–—−]+\s*|\s*[–—]\s*|[-−]\s+)\S/;

/** Keeps a pasted song list and returns the label for the link field; null when the text is not one. */
export function takeTracklist(text: string): string | null {
  const songs = text.split(/\r?\n/).filter((line) => SONG_LINE.test(line.replace(/https?:\/\/\S+/g, " ").trim()));
  if (songs.length < 2 || songs.length <= extractUrlsFromText(text).length) return null;
  pasted = { label: `Tracklist (${songs.length} lines)`, text };
  return pasted.label;
}

const isPath = (raw: string) => /^(?:[a-z]:[\\/]|\\\\)/i.test(raw);

/** Song list or a single "Artist - Title" behind the text of the link field; null for links. */
export async function resolveTracklist(raw: string, outputDir: string, createPlaylistSubfolder: boolean): Promise<ResolveResult | null> {
  const isList = pasted?.label === raw;
  if (!isList && (isPath(raw) || extractUrlsFromText(raw).length > 0 || !SONG_LINE.test(raw))) return null;
  const { list, skipReasons } = await invoke<{ list: ResolveResult; skipReasons: (string | null)[] }>("parse_tracklist", {
    text: isList ? pasted!.text : raw, outputDir, createPlaylistSubfolder,
  });
  list.tracks.forEach((t, i) => { t.skipReason = skipReasons[i] ?? undefined; });
  if (isList) return list;
  if (list.tracks.length !== 1 || list.tracks[0].skipReason) return null;
  return { ...list, kind: "track", title: list.tracks[0].title, artist: list.tracks[0].artist };
}
