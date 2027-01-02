/** Which Library tracks are shown, and in what order. No DOM here. */
import { getHarmonicCompatibleKeys, parseCamelotLabel } from "./camelot.ts";
import { formatBpm, isInTempoRange, keyRelation, matchTempo, mixNote } from "./tempo.ts";
import { cleanMusicTitleClient, foldText } from "./text.ts";
import { searchWords } from "./textMatch.ts";
import type { LibraryTrack } from "./types.ts";

/** The collection of a track: the folder right below `rootDir` that it is in, however deep. Null for a file that lies
 * loose in `rootDir` or outside of it. Takes `\\` and `/`, and letters of either case, as Windows does. */
export function trackCollectionName(trackPath: string, rootDir: string): string | null {
  const parts = (path: string) => path.split(/[\\/]+/).filter(Boolean);
  const root = parts(rootDir);
  const track = parts(trackPath);
  // The folder and the file name have to follow the root
  if (root.length === 0 || track.length < root.length + 2) return null;
  return root.every((part, i) => part.toLowerCase() === track[i].toLowerCase()) ? track[root.length] : null;
}

/** "manual" keeps the given order, which is that of a playlist. */
export type LibrarySort = "manual" | "newest" | "name" | "artist" | "bpm" | "key" | "size" | "time";

/** Harmonic Mix: the track the others have to fit. */
export interface HarmonicMix { path: string; key: string; bpm?: number }

export interface LibraryView {
  /** "all", "dups" or a file extension */
  ext: string;
  sort: LibrarySort;
  /** The other way round than usual, after a second click on the column. */
  isReversed?: boolean;
  /** Search text after `foldText` */
  text: string;
  mix: HarmonicMix | null;
  /** Shows only tracks within this many percent of the tempo; 0 shows all. */
  tempoRange: number;
}

export const camelotOf = (track: LibraryTrack) => parseCamelotLabel(track.initialKey ?? "").camelot;

/** These start with the largest value, the others go up. */
const DESCENDING: LibrarySort[] = ["newest", "size"];
export const isAscending = (sort: LibrarySort, isReversed: boolean) => DESCENDING.includes(sort) === isReversed;

/** What a click on a column does: the same column turns around, another one starts its usual way. */
export const nextSort = (now: { sort: LibrarySort; isReversed: boolean }, clicked: LibrarySort) =>
  ({ sort: clicked, isReversed: now.sort === clicked && !now.isReversed });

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
/** Tiles of nested folders in one row: as many as fit, but never one folder alone in the last row. */
export function folderColumns(count: number, widthPx: number): number {
  const most = Math.max(1, Math.floor((widthPx + FOLDER_GAP_PX) / (FOLDER_TILE_MIN_PX + FOLDER_GAP_PX)));
  if (count <= most) return most;
  for (let columns = most; columns > 1; columns--) if (count % columns !== 1) return columns;
  return most;
}

/** One comparer for all: `localeCompare` looks its rules up again for every pair. */
const collator = new Intl.Collator();
const compareText = collator.compare;

/** Every word of the query is in one of the fields, not always the same one. True for an empty query. */
export function matchesQuery(query: string, ...fields: Array<string | null | undefined>): boolean {
  const text = fields.map((field) => foldText(field ?? "")).join("\n");
  return searchWords(query).every((word) => text.includes(word));
}

/** Title, artist, album and file name without accents, folded once per track. Their edits come as new track objects. */
const searchTexts = new WeakMap<LibraryTrack, string>();
function searchTextOf(track: LibraryTrack): string {
  let text = searchTexts.get(track);
  if (text === undefined) {
    text = [track.title, track.artist, track.album ?? "", track.filename].map(foldText).join("\n");
    searchTexts.set(track, text);
  }
  return text;
}

/** Tracks that have every word of the search in their labels, key or BPM, in the order given. Always a new array. */
export function tracksWithText(tracks: LibraryTrack[], text: string): LibraryTrack[] {
  const words = searchWords(text);
  if (words.length === 0) return [...tracks];
  return tracks.filter((it) => {
    const labels = searchTextOf(it);
    const key = (it.initialKey ?? "").toLowerCase();
    const bpm = it.bpm ? formatBpm(it.bpm) : "";
    return words.every((word) => labels.includes(word) || key.includes(word) || bpm.includes(word));
  });
}

export const hasSameItems = <T>(a: readonly T[], b: readonly T[]) => a === b || (a.length === b.length && a.every((item, i) => item === b[i]));

function isSameTrack(a: LibraryTrack, b: LibraryTrack): boolean {
  for (const key of new Set([...Object.keys(a), ...Object.keys(b)]) as Set<keyof LibraryTrack>) {
    if ((a[key] ?? null) !== (b[key] ?? null)) return false;
  }
  return true;
}

/** A scan gives new objects for all tracks. Those that have not changed are replaced by the ones known before, as the folded search texts and the cards belong to these. */
export const keepSameTracks = (scanned: LibraryTrack[], known: ReadonlyMap<string, LibraryTrack>): LibraryTrack[] =>
  scanned.map((track) => {
    const old = known.get(track.path);
    return old && isSameTrack(old, track) ? old : track;
  });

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

/** By a number, ascending with `way` 1; tracks without a value (Infinity) go last both ways. */
const sortBy = (tracks: LibraryTrack[], value: (t: LibraryTrack) => number, way: 1 | -1 = 1): LibraryTrack[] =>
  tracks
    .map((t) => ({ t, v: value(t) }))
    .sort((a, b) => (a.v === b.v ? compareText(a.t.title, b.t.title) : a.v === Infinity || b.v === Infinity ? a.v - b.v : way * (a.v - b.v)))
    .map(({ t }) => t);

export function visibleTracks(tracks: LibraryTrack[], view: LibraryView, dupGroups: Map<string, string>): LibraryTrack[] {
  const { ext, mix } = view;
  const byTempo = sortsByTempo(view);
  const compatibleKeys = mix ? getHarmonicCompatibleKeys(mix.key) : null;
  const shown = tracksWithText(tracks, view.text).filter((it) => {
    if (ext === "dups" ? !dupGroups.has(it.path) : ext !== "all" && it.ext.toLowerCase() !== ext) return false;
    if (mix && compatibleKeys) {
      const key = camelotOf(it);
      if (!key || !compatibleKeys.has(key)) return false;
      // Tracks without BPM stay in the list, at its end
      const fit = tempoFit(mix, it);
      if (byTempo && view.tempoRange && fit && !isInTempoRange(fit, view.tempoRange)) return false;
    }
    return true;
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
  const way = view.isReversed ? -1 : 1;
  switch (view.sort) {
    case "manual": return shown;
    case "name": return shown.sort((a, b) => way * compareText(a.title, b.title));
    case "artist": return shown.sort((a, b) => way * compareText(a.artist, b.artist) || compareText(a.title, b.title));
    case "bpm": return sortBy(shown, (t) => t.bpm || Infinity, way);
    case "time": return sortBy(shown, (t) => t.durationSec || Infinity, way);
    case "key":
      // Camelot wheel order: 1A, 1B, 2A…
      return sortBy(shown, (t) => {
        const key = camelotOf(t);
        return key ? parseInt(key, 10) * 2 + (key.endsWith("B") ? 1 : 0) : Infinity;
      }, way);
    case "size": return shown.sort((a, b) => way * (b.sizeBytes - a.sizeBytes));
    default: return shown.sort((a, b) => way * (b.modifiedMs - a.modifiedMs));
  }
}
