/** Tempo and key logic for Harmonic Mix, the tag editor and the BPM pills. No DOM here. */

/** At most one decimal and never ".0". */
export const formatBpm = (bpm: number): string => String(Math.round(bpm * 10) / 10);

/** Accepts "127,5" too. NaN when the text is not a number. */
export const parseBpm = (text: string): number => (/^\s*\d+([.,]\d+)?\s*$/.test(text) ? Number(text.replace(",", ".")) : NaN);

export const TEMPO_RANGES = [3, 6, 10] as const;

export interface TempoMatch {
  /** 2 when the track fits at double tempo, 0.5 at half tempo */
  factor: 1 | 2 | 0.5;
  /** Difference after the factor is applied, between the BPM values as they are shown */
  deltaBpm: number;
  percent: number;
}

/** How far a track is from the wanted tempo. 87 fits 174, because every second beat is the same. */
export function matchTempo(wanted: number, bpm: number): TempoMatch {
  const at = (factor: TempoMatch["factor"]): TempoMatch => {
    const deltaBpm = Number(formatBpm(bpm)) * factor - Number(formatBpm(wanted));
    return { factor, deltaBpm, percent: ((bpm * factor - wanted) / wanted) * 100 };
  };
  return [at(2), at(0.5)].reduce((best, m) => (Math.abs(m.percent) < Math.abs(best.percent) ? m : best), at(1));
}

/** Rounding of the shown BPM must not push a track over the edge. */
export const isInTempoRange = (match: TempoMatch, range: number) => Math.abs(match.percent) <= range + 0.05;

const splitCamelot = (key: string) => {
  const m = /^(\d{1,2})([AB])$/.exec(key);
  return m ? { num: Number(m[1]), letter: m[2] } : null;
};

/** Place of a compatible Camelot key next to the wanted one. */
export function keyRelation(wanted: string, key: string): string {
  const [a, b] = [splitCamelot(wanted), splitCamelot(key)];
  if (!a || !b) return "";
  if (a.num === b.num) return a.letter === b.letter ? "same key" : "relative key";
  if (a.letter !== b.letter) return "";
  if (b.num === (a.num % 12) + 1) return "key +1";
  return a.num === (b.num % 12) + 1 ? "key −1" : "";
}

/** Short text for a row, for example "+2 BPM · same key". */
export function mixNote(match: TempoMatch | null, relation: string): string {
  const parts: string[] = [];
  if (match) {
    const delta = formatBpm(Math.abs(match.deltaBpm));
    const tempo = delta === "0" ? "same tempo" : `${match.deltaBpm > 0 ? "+" : "−"}${delta} BPM`;
    parts.push(match.factor === 1 ? tempo : `${tempo} at ${match.factor === 2 ? "×2" : "÷2"}`);
  } else parts.push("no BPM");
  if (relation) parts.push(relation);
  return parts.join(" · ");
}

const TAP_PAUSE_MS = 2000;
const TAPS_KEPT = 16;

/** Tempo from taps. A longer pause starts over. */
export class TapTempo {
  private taps: number[] = [];

  /** BPM so far; null after the first tap. */
  tap(timeMs: number): number | null {
    const last = this.taps[this.taps.length - 1];
    if (last !== undefined && timeMs - last > TAP_PAUSE_MS) this.taps = [];
    this.taps.push(timeMs);
    if (this.taps.length > TAPS_KEPT) this.taps.shift();
    const span = timeMs - this.taps[0];
    return span > 0 ? (60_000 * (this.taps.length - 1)) / span : null;
  }

  reset() {
    this.taps = [];
  }
}
