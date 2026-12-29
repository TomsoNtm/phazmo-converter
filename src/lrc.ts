/** Reads `.lrc` lyrics. No DOM here. */

export interface LyricLine {
  /** Seconds from the start; null in lyrics without times. */
  sec: number | null;
  text: string;
}

const STAMP = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;
/** `[ar:Artist]` and similar lines describe the file and are not sung. */
const INFO = /^\[[a-z#]+:.*\]$/i;

/** Lines in the order they are sung. When some lines have times, those without them are left out. */
export function parseLrc(text: string): LyricLine[] {
  const offsetMs = Number(/^\[offset:\s*([+-]?\d+)\s*\]/im.exec(text)?.[1] ?? 0);
  const timed: LyricLine[] = [];
  const plain: LyricLine[] = [];
  for (const raw of text.replace(/^\uFEFF/, "").split(/\r?\n|\r/)) {
    const line = raw.trim();
    const stamps = [...line.matchAll(STAMP)];
    if (stamps.length === 0) {
      if (!INFO.test(line)) plain.push({ sec: null, text: line });
      continue;
    }
    // Some files also have a time before every word
    const words = line.replace(STAMP, "").replace(/<\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?>/g, "").replace(/\s+/g, " ").trim();
    for (const [, min, sec, fraction] of stamps) {
      const time = Number(min) * 60 + Number(sec) + (fraction ? Number(`0.${fraction}`) : 0);
      timed.push({ sec: Math.max(0, time - offsetMs / 1000), text: words });
    }
  }
  if (timed.length > 0) return timed.sort((a, b) => a.sec! - b.sec!);
  while (plain.length > 0 && !plain[0].text) plain.shift();
  while (plain.length > 0 && !plain[plain.length - 1].text) plain.pop();
  return plain;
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
