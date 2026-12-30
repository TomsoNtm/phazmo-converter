/** Which Library tracks are shown, and in what order. No DOM here. */
import { getHarmonicCompatibleKeys, parseCamelotLabel } from "./camelot.ts";
import { formatBpm, isInTempoRange, keyRelation, matchTempo, mixNote } from "./tempo.ts";
import { cleanMusicTitleClient, foldText } from "./text.ts";
import type { LibraryTrack } from "./types.ts";

/** "manual" keeps the given order, which is that of a playlist. */
export type LibrarySort = "manual" | "newest" | "name" | "artist" | "bpm" | "key" | "size";

/** Harmonic Mix: the track the others have to fit. */
export interface HarmonicMix { path: string; key: string; bpm?: number }

export interface LibraryView {
  /** "all", "dups" or a file extension */
  ext: string;
  sort: LibrarySort;
  /** Search text after `foldText` */
  text: string;
  mix: HarmonicMix | null;
  /** Shows only tracks within this many percent of the tempo; 0 shows all. */
  tempoRange: number;
}

export const camelotOf = (track: LibraryTrack) => parseCamelotLabel(track.initialKey ?? "").camelot;

/** The closest tempo goes on top, the sort menu has no meaning then. */
export const sortsByTempo = (view: LibraryView) => Boolean(view.mix?.bpm) && view.ext !== "dups";

const tempoFit = (mix: HarmonicMix, track: LibraryTrack) => (mix.bpm && track.bpm ? matchTempo(mix.bpm, track.bpm) : null);

/** Text in front of a row while Harmonic Mix is on. */
export function mixNoteFor(mix: HarmonicMix, track: LibraryTrack): string {
  const relation = keyRelation(mix.key, camelotOf(track));
  return mix.bpm ? mixNote(tempoFit(mix, track), relation) : relation;
}

const FOLDER_TILE_MIN_PX = 190;
const FOLDER_GAP_PX = 7;
/** Tiles of folders in one row: as many as fit, but never one folder alone in the last row. */
export function folderColumns(count: number, widthPx: number): number {
  const most = Math.max(1, Math.floor((widthPx + FOLDER_GAP_PX) / (FOLDER_TILE_MIN_PX + FOLDER_GAP_PX)));
  if (count <= most) return most;
  for (let columns = most; columns > 1; columns--) if (count % columns !== 1) return columns;
  return most;
}

/** One comparer for all: `localeCompare` looks its rules up again for every pair. */
const collator = new Intl.Collator();
const compareText = collator.compare;

/** Title, artist and album without accents, folded once per track. Their edits come as new track objects. */
const searchTexts = new WeakMap<LibraryTrack, string>();
function searchTextOf(track: LibraryTrack): string {
  let text = searchTexts.get(track);
  if (text === undefined) {
    text = [track.title, track.artist, track.album ?? ""].map(foldText).join("\n");
    searchTexts.set(track, text);
  }
  return text;
}

const DUP_MAX_LENGTH_DIFF_SEC = 3;

/** Path -> duplicate group. Same title, artist and length: a trimmed copy or another version is not a duplicate. */
export function duplicateGroups(tracks: LibraryTrack[]): Map<string, string> {
  const byName = new Map<string, LibraryTrack[]>();
  for (const it of tracks) {
    if (it.durationSec <= 0) continue; // unknown length: nothing to compare
    const key = `${foldText(cleanMusicTitleClient(it.title))}|${foldText(it.artist)}`;
    const arr = byName.get(key);
    if (arr) arr.push(it);
    else byName.set(key, [it]);
  }
  const groups = new Map<string, string>();
  byName.forEach((items, key) => {
    if (items.length < 2) return;
    items.sort((a, b) => a.durationSec - b.durationSec);
    for (let i = 0; i < items.length; ) {
      let end = i + 1;
      while (end < items.length && items[end].durationSec - items[i].durationSec <= DUP_MAX_LENGTH_DIFF_SEC) end++;
      if (end - i > 1) {
        for (const it of items.slice(i, end)) groups.set(it.path, `${key}|${items[i].durationSec}`);
      }
      i = end;
    }
  });
  return groups;
}

const QUALITY_ORDER = ["mp3", "opus", "m4a", "wav", "flac"];
const isLossless = (t: LibraryTrack) => /^(wav|flac)$/i.test(t.ext);

/** A lossless file made from a stream has the sound of that stream, so M4A and OPUS copies of it are better. */
const qualityOf = (t: LibraryTrack) => (t.fromStream && isLossless(t) ? 0.5 : QUALITY_ORDER.indexOf(t.ext.toLowerCase()));
const byQuality = (a: LibraryTrack, b: LibraryTrack) => qualityOf(b) - qualityOf(a) || b.sizeBytes - a.sizeBytes;

/** Copies made on purpose with Trim or Normalize are never marked for deletion automatically. */
const isPhazmoCopy = (it: LibraryTrack) => /\((trimmed|-14 LUFS)( \d+)?\)\.[^.]+$/i.test(it.filename);

/** Paths of all duplicates except the best file of each group. */
export function lowerQualityDuplicates(tracks: LibraryTrack[], dupGroups: Map<string, string>): string[] {
  const groups = new Map<string, LibraryTrack[]>();
  for (const it of tracks) {
    const key = dupGroups.get(it.path);
    if (!key) continue;
    const arr = groups.get(key);
    if (arr) arr.push(it);
    else groups.set(key, [it]);
  }
  return [...groups.values()].flatMap((items) => {
    const [best, ...rest] = items.sort(byQuality);
    // Phazmo leaves WAV files without tags, so a WAV may be made from the same stream as its M4A or OPUS copy: keep both
    const isUnsure = (it: LibraryTrack) => best.ext.toLowerCase() === "wav" && it.fromStream && /^(m4a|opus)$/i.test(it.ext);
    return rest.filter((it) => !isPhazmoCopy(it) && !isUnsure(it)).map((it) => it.path);
  });
}

/** Ascending by a number; tracks without a value (Infinity) go last. */
const sortBy = (tracks: LibraryTrack[], value: (t: LibraryTrack) => number): LibraryTrack[] =>
  tracks
    .map((t) => ({ t, v: value(t) }))
    .sort((a, b) => (a.v === b.v ? compareText(a.t.title, b.t.title) : a.v - b.v))
    .map(({ t }) => t);

export function visibleTracks(tracks: LibraryTrack[], view: LibraryView, dupGroups: Map<string, string>): LibraryTrack[] {
  const { ext, mix, text } = view;
  const byTempo = sortsByTempo(view);
  const compatibleKeys = mix ? getHarmonicCompatibleKeys(mix.key) : null;
  const shown = tracks.filter((it) => {
    if (ext === "dups" ? !dupGroups.has(it.path) : ext !== "all" && it.ext.toLowerCase() !== ext) return false;
    if (mix && compatibleKeys) {
      const key = camelotOf(it);
      if (!key || !compatibleKeys.has(key)) return false;
      // Tracks without BPM stay in the list, at its end
      const fit = tempoFit(mix, it);
      if (byTempo && view.tempoRange && fit && !isInTempoRange(fit, view.tempoRange)) return false;
    }
    return (
      !text ||
      searchTextOf(it).includes(text) ||
      (it.initialKey ?? "").toLowerCase().includes(text) ||
      (it.bpm ? formatBpm(it.bpm).includes(text) : false)
    );
  });

  if (ext === "dups") {
    // Groups stay together, best quality first
    const group = (t: LibraryTrack) => dupGroups.get(t.path) ?? "";
    return shown.sort((a, b) => compareText(group(a), group(b)) || byQuality(a, b));
  }
  if (mix && byTempo) {
    return sortBy(shown, (t) => {
      const fit = tempoFit(mix, t);
      return t.path === mix.path ? -1 : fit ? Math.abs(fit.percent) : Infinity;
    });
  }
  switch (view.sort) {
    case "manual": return shown;
    case "name": return shown.sort((a, b) => compareText(a.title, b.title));
    case "artist": return shown.sort((a, b) => compareText(a.artist, b.artist) || compareText(a.title, b.title));
    case "bpm": return sortBy(shown, (t) => t.bpm || Infinity);
    case "key":
      // Camelot wheel order: 1A, 1B, 2A…
      return sortBy(shown, (t) => {
        const key = camelotOf(t);
        return key ? parseInt(key, 10) * 2 + (key.endsWith("B") ? 1 : 0) : Infinity;
      });
    case "size": return shown.sort((a, b) => b.sizeBytes - a.sizeBytes);
    default: return shown.sort((a, b) => b.modifiedMs - a.modifiedMs);
  }
}
