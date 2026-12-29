/** Search in short labels, with the places of the matches. No DOM here. */
import { foldText } from "./text.ts";

export type MatchRange = [start: number, end: number];

/** Folded text and, for each of its letters, the index of the letter it came from. */
function foldWithIndex(text: string) {
  let folded = "";
  const from: number[] = [];
  let at = 0;
  for (const letter of text) {
    const part = letter === " " ? " " : foldText(letter);
    folded += part;
    for (let i = 0; i < part.length; i++) from.push(at);
    at += letter.length;
  }
  from.push(at);
  return { folded, from };
}

export const searchWords = (query: string) => foldText(query).split(/\s+/).filter(Boolean);

/**
 * Where the words are in the labels, one list for each label. Null when a word is in none of them.
 */
export function matchLabels(labels: string[], words: string[]): MatchRange[][] | null {
  const texts = labels.map(foldWithIndex);
  const ranges: MatchRange[][] = labels.map(() => []);
  for (const word of words) {
    let found = false;
    texts.forEach(({ folded, from }, i) => {
      const at = folded.indexOf(word);
      if (at < 0) return;
      found = true;
      // The end is where the next letter of the original text starts
      const last = from[at + word.length - 1];
      const end = from.slice(at + word.length).find((n) => n > last) ?? labels[i].length;
      ranges[i].push([from[at], end]);
    });
    if (!found) return null;
  }
  return ranges.map((list) => {
    const merged: MatchRange[] = [];
    for (const [start, end] of list.sort((a, b) => a[0] - b[0])) {
      const last = merged[merged.length - 1];
      if (last && start <= last[1]) last[1] = Math.max(last[1], end);
      else merged.push([start, end]);
    }
    return merged;
  });
}
