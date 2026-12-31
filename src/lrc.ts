/** Reads lyrics: plain text, `.lrc` with a time for every line, and Enhanced LRC with a time for every word or syllable. No DOM here. */

/** A word, or a syllable when the file has times for them. */
export interface LrcWord {
  time: number;
  end: number;
  /** With the space after it, if there is one: syllables of one word have none between them. */
  text: string;
}

export interface LyricLine {
  /** Seconds from the start; null in lyrics without times. */
  sec: number | null;
  text: string;
  /** A new verse: the file has an empty row before it. */
  startsVerse?: true;
  /** Together they give `text`. */
  words?: LrcWord[];
}

export interface Lyrics {
  /** In the order they are sung. */
  lines: LyricLine[];
  hasWordSync: boolean;
}

const TIME = String.raw`(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?`;
const LINE_STAMP = new RegExp(String.raw`\[${TIME}\]`, "g");
/** The times before the first word. A line that is sung again has more than one. */
const LINE_START = new RegExp(String.raw`^(?:\[${TIME}\]\s*)+`);
/** Words have `<mm:ss.xx>`, or in some exports `[mm:ss.xx]`. */
const WORD_STAMP = new RegExp(String.raw`<${TIME}>|\[${TIME}\]`, "g");
/** `[ar:Artist]` and similar lines describe the file and are not sung. */
const INFO = /^\[[a-z#]+:.*\]$/i;
/** How long the last word of the song is sung when the file does not tell. */
const LAST_WORD_SEC = 2.5;

const toSec = (min: string, sec: string, fraction?: string) => Number(min) * 60 + Number(sec) + (fraction ? Number(`0.${fraction}`) : 0);
/** Whole milliseconds, so moved times stay exact. */
const roundMs = (sec: number) => Math.round(sec * 1000) / 1000;

/** The words of one line. An end that the file does not tell is NaN. */
function readWords(body: string, stamps: RegExpExecArray[], lineSec: number): LrcWord[] {
  const words: LrcWord[] = [];
  const add = (time: number, raw: string) => {
    const last = words[words.length - 1];
    if (last && Number.isNaN(last.end)) last.end = Math.max(last.time, time);
    const text = raw.replace(/\s+/g, " ");
    if (last && text.startsWith(" ") && !last.text.endsWith(" ")) last.text += " ";
    // A time with no text after it only ends the word before
    if (text.trim()) words.push({ time, end: NaN, text: text.trimStart() });
  };
  const before = body.slice(0, stamps[0].index);
  if (before.trim()) add(lineSec, before);
  stamps.forEach((m, i) => {
    const time = m[1] === undefined ? toSec(m[4], m[5], m[6]) : toSec(m[1], m[2], m[3]);
    add(time, body.slice(m.index + m[0].length, stamps[i + 1]?.index));
  });
  const last = words[words.length - 1];
  if (last) last.text = last.text.trimEnd();
  return words;
}

/** The lines of one row of the file; none when it has no time. */
function readRow(row: string): LyricLine[] {
  const start = LINE_START.exec(row)?.[0] ?? "";
  const times = [...new Set([...(start || row).matchAll(LINE_STAMP)].map((m) => toSec(m[1], m[2], m[3])))];
  if (times.length === 0) return [];
  const body = row.slice(start.length);
  const stamps = start ? [...body.matchAll(WORD_STAMP)] : [];
  if (stamps.length === 0) {
    const text = body.replace(WORD_STAMP, "").replace(/\s+/g, " ").trim();
    return times.map((sec) => ({ sec, text }));
  }
  const [first] = stamps;
  const firstSec = first[1] === undefined ? toSec(first[4], first[5], first[6]) : toSec(first[1], first[2], first[3]);
  // `[line][word]And [word]we`: the second time is the one of the first word, not of a repeated line
  const isWordFirst = first[1] === undefined && times.length === 2 && times[0] < times[1] && times[1] <= firstSec;
  const wordSec = isWordFirst ? times.pop()! : null;
  // The words are timed for one of the repeats, the others get them moved
  const base = Math.max(...times.filter((sec) => sec <= firstSec));
  const baseSec = Number.isFinite(base) ? base : Math.min(...times);
  const words = readWords(body, stamps, wordSec ?? baseSec);
  const text = words.map((w) => w.text).join("");
  return times.map((sec) => {
    if (words.length === 0) return { sec, text };
    const move = (time: number) => roundMs(time + sec - baseSec);
    return { sec, text, words: words.map((w) => ({ time: move(w.time), end: move(w.end), text: w.text })) };
  });
}

/** An empty row after every line is only the style of the file, not verses. */
function dropFalseVerses(lines: LyricLine[]) {
  const count = lines.filter((line) => line.startsVerse).length;
  if (count > lines.length / 2) for (const line of lines) delete line.startsVerse;
}

/** When some lines have times, those without them are left out. */
export function parseLrc(text: string): Lyrics {
  const offsetSec = Number(/^\[offset:\s*([+-]?\d+)\s*\]/im.exec(text)?.[1] ?? 0) / 1000;
  const timed: LyricLine[] = [];
  const plain: LyricLine[] = [];
  let isAfterGap = false;
  for (const raw of text.replace(/^\uFEFF/, "").split(/\r?\n|\r/)) {
    const row = raw.trim();
    const lines = readRow(row);
    if (!row) isAfterGap = timed.length > 0;
    if (lines.length > 0) {
      if (isAfterGap && lines[0].text) for (const line of lines) line.startsVerse = true;
      isAfterGap = false;
      timed.push(...lines);
    }
    else if (!INFO.test(row)) plain.push({ sec: null, text: row });
  }
  if (timed.length === 0) {
    while (plain.length > 0 && !plain[0].text) plain.shift();
    while (plain.length > 0 && !plain[plain.length - 1].text) plain.pop();
    return { lines: plain, hasWordSync: false };
  }

  const shift = (sec: number) => Math.max(0, roundMs(sec - offsetSec));
  for (const line of timed) {
    line.sec = shift(line.sec!);
    line.words?.forEach((w) => { w.time = shift(w.time); w.end = shift(w.end); });
  }
  timed.sort((a, b) => a.sec! - b.sec!);
  dropFalseVerses(timed);
  // One word in every line is only a line with an end
  const hasWordSync = timed.some((line) => line.words && line.words.length > 1);
  timed.forEach((line, i) => {
    if (!hasWordSync) delete line.words;
    const last = line.words?.[line.words.length - 1];
    if (!last || !Number.isNaN(last.end)) return;
    const next = timed.slice(i + 1).find((l) => l.sec! > last.time);
    last.end = next ? next.sec! : roundMs(last.time + LAST_WORD_SEC);
  });
  return { lines: timed, hasWordSync };
}

/** How much of the word is sung at `sec`, from 0 to 1. */
export function wordProgress(word: LrcWord, sec: number): number {
  if (sec >= word.end) return 1;
  return sec <= word.time ? 0 : (sec - word.time) / (word.end - word.time);
}

/** Index of the line that is sung at `sec`; -1 before the first one and in lyrics without times. */
export function lineAt(lines: LyricLine[], sec: number): number {
  let low = 0;
  let high = lines.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if ((lines[mid].sec ?? Infinity) <= sec) low = mid + 1;
    else high = mid;
  }
  return low - 1;
}

/** Like `lineAt`, but a line comes up to `leadSec` sooner, unless the last word before it is still sung. */
export function lineSoonAt(lines: LyricLine[], sec: number, leadSec: number): number {
  const soon = lineAt(lines, sec + leadSec);
  if (soon < 1 || lines[soon].sec! <= sec) return soon;
  const lastWord = lines[soon - 1].words?.at(-1);
  return lastWord && lastWord.end > sec ? soon - 1 : soon;
}
