/** Order of tracks for a DJ set by tempo and key ("Auto-Flow"). No DOM here. */
import { parseCamelotLabel } from "./camelot.ts";
import { matchTempo } from "./tempo.ts";

export type SetProfile = "warmup" | "peak" | "harmonic";
export const SET_PROFILES: { id: SetProfile; label: string; hint: string }[] = [
  { id: "warmup", label: "Warm-up", hint: "Tempo rises slowly from the first track to the last" },
  { id: "peak", label: "Peak-time", hint: "Tempo builds to a peak at about 70% of the set, then lets go a little" },
  { id: "harmonic", label: "Harmonic Flow", hint: "Keys match first, tempo changes stay small" },
];

export interface SetTrack { bpm?: number | null; initialKey?: string | null }

interface Prepared {
  bpm: number;
  /** Camelot number 1-12, 0 when unknown */
  num: number;
  isMajor: boolean;
  /** Place of the tempo among the others, 0 (slowest) to 1 */
  rank: number;
}

/** Steps on the Camelot wheel: 0 same key, 1 a neighbour or the relative key. Null when a key is unknown. */
export function keySteps(a?: string | null, b?: string | null): number | null {
  const [x, y] = [prepareKey(a), prepareKey(b)];
  return x.num && y.num ? wheelSteps(x, y) : null;
}

function prepareKey(key?: string | null): Pick<Prepared, "num" | "isMajor"> {
  const camelot = parseCamelotLabel(key ?? "").camelot;
  const num = parseInt(camelot, 10);
  return { num: num >= 1 && num <= 12 ? num : 0, isMajor: camelot.endsWith("B") };
}

function wheelSteps(a: Pick<Prepared, "num" | "isMajor">, b: Pick<Prepared, "num" | "isMajor">): number {
  const ring = Math.abs(a.num - b.num);
  return Math.min(ring, 12 - ring) + (a.isMajor === b.isMajor ? 0 : 1);
}

const WEIGHTS: Record<SetProfile, { tempo: number; key: number; shape: number }> = {
  warmup: { tempo: 1, key: 1, shape: 24 },
  peak: { tempo: 1, key: 1, shape: 24 },
  harmonic: { tempo: 0.8, key: 3, shape: 0 },
};
/** An unknown value costs as much as a mediocre fit, so such tracks neither break nor attract a chain. */
const UNKNOWN_TEMPO_COST = 5;
const UNKNOWN_KEY_COST = 2.5;
/** Above this difference a mix needs tricks, so it hurts more. */
const EASY_TEMPO_PERCENT = 6;
const PEAK_AT = 0.7;
const PEAK_END_RANK = 0.6;

function transitionCost(a: Prepared, b: Prepared, profile: SetProfile): number {
  const weight = WEIGHTS[profile];
  let tempo = UNKNOWN_TEMPO_COST;
  if (a.bpm && b.bpm) {
    // Relative to the mean, so the cost is the same in both directions
    const percent = (Math.abs(a.bpm - b.bpm) / ((a.bpm + b.bpm) / 2)) * 100;
    tempo = percent + Math.max(0, percent - EASY_TEMPO_PERCENT) * 2;
  }
  const steps = a.num && b.num ? wheelSteps(a, b) : UNKNOWN_KEY_COST;
  return weight.tempo * tempo + weight.key * (steps <= 1 ? steps * 0.5 : steps * 1.5);
}

/** Wanted tempo rank at a place of the set. */
function wantedRank(place: number, profile: SetProfile): number {
  if (profile === "warmup" || place <= PEAK_AT) return profile === "peak" ? place / PEAK_AT : place;
  return 1 - ((place - PEAK_AT) / (1 - PEAK_AT)) * (1 - PEAK_END_RANK);
}

/** Brings half and double tempos together: 87 plays as 174 among drum and bass. */
function foldTempos(bpms: number[]): number[] {
  const known = bpms.filter((b) => b > 0).sort((a, b) => a - b);
  if (known.length === 0) return bpms;
  const middle = known[Math.floor(known.length / 2)];
  return bpms.map((b) => (b > 0 ? b * matchTempo(middle, b).factor : 0));
}

const MAX_STARTS = 12;
const MAX_PASSES = 12;
/** Small sets are searched fully; in big ones only parts up to this length are turned around. */
const FULL_SEARCH_TRACKS = 120;
const BIG_SET_SPAN = 30;

/** The tracks in playing order. The same input always gives the same order; tracks without BPM and key go last. */
export function buildSet<T extends SetTrack>(tracks: T[], profile: SetProfile): T[] {
  const usable = tracks.filter((t) => (t.bpm ?? 0) > 0 || prepareKey(t.initialKey).num > 0);
  const isUsable = new Set(usable);
  const unknown = tracks.filter((t) => !isUsable.has(t));

  const bpms = foldTempos(usable.map((t) => (t.bpm && t.bpm > 0 ? t.bpm : 0)));
  const sorted = [...new Set(bpms.filter((b) => b > 0))].sort((a, b) => a - b);
  const items: Prepared[] = usable.map((t, i) => ({
    ...prepareKey(t.initialKey),
    bpm: bpms[i],
    rank: bpms[i] && sorted.length > 1 ? sorted.indexOf(bpms[i]) / (sorted.length - 1) : 0.5,
  }));
  const n = items.length;
  const shape = WEIGHTS[profile].shape;
  // Both costs are asked for millions of times, so they are worked out once
  const steps = new Float32Array(n * n);
  const places = new Float32Array(shape ? n * n : 0);
  for (let a = 0; a < n; a++) {
    for (let b = 0; b < a; b++) steps[a * n + b] = steps[b * n + a] = transitionCost(items[a], items[b], profile);
    if (shape && n > 1) for (let at = 0; at < n; at++) places[a * n + at] = shape * Math.abs(items[a].rank - wantedRank(at / (n - 1), profile));
  }
  const step = (a: number, b: number) => steps[a * n + b];
  const placeCost = (track: number, at: number) => (shape ? places[track * n + at] : 0);

  const greedy = (first: number): number[] => {
    const order = [first];
    const left = new Set(items.map((_, i) => i));
    left.delete(first);
    while (left.size > 0) {
      const last = order[order.length - 1];
      let best = -1;
      let bestCost = Infinity;
      for (const i of left) {
        const cost = step(last, i) + placeCost(i, order.length);
        if (cost < bestCost) [best, bestCost] = [i, cost];
      }
      order.push(best);
      left.delete(best);
    }
    return order;
  };

  /** 2-opt: turns a part of the order around when that makes the whole set cheaper. */
  const improve = (order: number[]) => {
    const span = n <= FULL_SEARCH_TRACKS ? n : BIG_SET_SPAN;
    for (let pass = 0; pass < MAX_PASSES; pass++) {
      let isBetter = false;
      for (let i = 0; i < n - 1; i++) {
        for (let j = i + 1; j < Math.min(n, i + span); j++) {
          let delta = 0;
          if (i > 0) delta += step(order[i - 1], order[j]) - step(order[i - 1], order[i]);
          if (j < n - 1) delta += step(order[i], order[j + 1]) - step(order[j], order[j + 1]);
          if (shape) for (let k = i; k <= j; k++) delta += placeCost(order[i + j - k], k) - placeCost(order[k], k);
          if (delta > -1e-4) continue;
          for (let a = i, b = j; a < b; a++, b--) [order[a], order[b]] = [order[b], order[a]];
          isBetter = true;
        }
      }
      if (!isBetter) break;
    }
    return order;
  };

  const costOf = (order: number[]) =>
    order.reduce((sum, track, at) => sum + placeCost(track, at) + (at > 0 ? step(order[at - 1], track) : 0), 0);

  // Starts spread over the tempos, always with the slowest and the fastest track
  const byTempo = items.map((_, i) => i).sort((a, b) => items[a].rank - items[b].rank || a - b);
  const wanted = Math.min(n, n <= FULL_SEARCH_TRACKS ? MAX_STARTS : 3);
  const starts = Array.from({ length: wanted }, (_, i) => byTempo[wanted > 1 ? Math.round((i / (wanted - 1)) * (n - 1)) : 0]);
  let best: number[] = [];
  let bestCost = Infinity;
  for (const first of starts) {
    const order = improve(greedy(first));
    const cost = costOf(order);
    if (cost < bestCost - 1e-4) [best, bestCost] = [order, cost];
  }
  return [...best.map((i) => usable[i]), ...unknown];
}

export interface SetSummary {
  /** Transitions between keys that fit together */
  harmonic: number;
  /** Transitions where both keys are known */
  known: number;
  /** Biggest tempo change in percent; null when no two neighbours have a BPM */
  maxTempoPercent: number | null;
}

export function summarizeSet(order: SetTrack[]): SetSummary {
  const summary: SetSummary = { harmonic: 0, known: 0, maxTempoPercent: null };
  for (let i = 1; i < order.length; i++) {
    const [a, b] = [order[i - 1], order[i]];
    const steps = keySteps(a.initialKey, b.initialKey);
    if (steps !== null) {
      summary.known++;
      if (steps <= 1) summary.harmonic++;
    }
    if (a.bpm && b.bpm) summary.maxTempoPercent = Math.max(summary.maxTempoPercent ?? 0, Math.abs(matchTempo(a.bpm, b.bpm).percent));
  }
  return summary;
}
