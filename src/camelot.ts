import { formatBpm } from "./tempo.ts";

// Official 12-hue harmonic Camelot Wheel palette (1A/1B .. 12A/12B)
const CAMELOT_WHEEL_RGB: Record<number, [number, number, number]> = {
  1: [45, 212, 191],   // Teal
  2: [52, 211, 153],   // Emerald
  3: [132, 204, 22],   // Lime
  4: [234, 179, 8],    // Gold
  5: [245, 158, 11],   // Amber
  6: [249, 115, 22],   // Orange
  7: [248, 113, 113],  // Coral Red
  8: [244, 114, 182],  // Rose Pink
  9: [232, 121, 249],  // Fuchsia
  10: [167, 139, 250], // Violet
  11: [129, 140, 248], // Indigo
  12: [56, 189, 248],  // Sky Cyan
};

export interface PillPalette { fg: string; bg: string; bd: string; }

export function getCamelotPalette(camelot: string): PillPalette {
  const m = /^(\d{1,2})([AB])$/i.exec(camelot.trim());
  const num = m ? Math.max(1, Math.min(12, parseInt(m[1], 10))) : 12;
  const isMajor = m ? m[2].toUpperCase() === "B" : false;
  const [r, g, b] = CAMELOT_WHEEL_RGB[num] || [95, 135, 135];
  const bgAlpha = isMajor ? 0.20 : 0.14;
  const bdAlpha = isMajor ? 0.50 : 0.36;
  return {
    fg: `rgb(${r}, ${g}, ${b})`,
    bg: `rgba(${r}, ${g}, ${b}, ${bgAlpha})`,
    bd: `rgba(${r}, ${g}, ${b}, ${bdAlpha})`,
  };
}

export function getBpmPalette(bpm: number): PillPalette {
  const [r, g, b]: [number, number, number] =
    bpm < 100 ? [56, 189, 248] :
    bpm < 126 ? [231, 138, 83] :
    bpm < 145 ? [249, 115, 22] :
                [248, 113, 113];
  return {
    fg: `rgb(${r}, ${g}, ${b})`,
    bg: `rgba(${r}, ${g}, ${b}, 0.14)`,
    bd: `rgba(${r}, ${g}, ${b}, 0.36)`,
  };
}

export function parseCamelotLabel(raw: string): { camelot: string; shortLabel: string } {
  const trimmed = raw.trim();
  const m = /^(\d{1,2}[AB])\s*(?:\(([^)]+)\))?/i.exec(trimmed);
  if (m) {
    const cam = m[1].toUpperCase();
    const musical = m[2]?.trim();
    return { camelot: cam, shortLabel: musical ? `${cam} · ${musical}` : cam };
  }
  return { camelot: "", shortLabel: trimmed };
}

export function applyPillPalette(el: HTMLElement, p: PillPalette) {
  el.style.setProperty("--pill-fg", p.fg);
  el.style.setProperty("--pill-bg", p.bg);
  el.style.setProperty("--pill-bd", p.bd);
}

/** The colored tempo of the Library, the deck and Set Architect. */
export function createBpmPill(bpm: number): HTMLElement {
  const pill = document.createElement("span");
  pill.className = "musical-pill";
  applyPillPalette(pill, getBpmPalette(bpm));
  pill.textContent = `${formatBpm(bpm)} BPM`;
  return pill;
}

/** The colored key, "8A · Am". */
export function createKeyPill(rawKey: string, tag: "span" | "button" = "span"): HTMLElement {
  const { camelot, shortLabel } = parseCamelotLabel(rawKey);
  const pill = document.createElement(tag);
  pill.className = "musical-pill";
  applyPillPalette(pill, getCamelotPalette(camelot));
  pill.textContent = shortLabel;
  return pill;
}

export function getHarmonicCompatibleKeys(camelot: string): Set<string> {
  const m = /^(\d{1,2})([AB])$/i.exec(camelot.trim());
  if (!m) return new Set([camelot.trim().toUpperCase()]);
  const num = Math.max(1, Math.min(12, parseInt(m[1], 10)));
  const letter = m[2].toUpperCase();
  const prev = num === 1 ? 12 : num - 1;
  const next = num === 12 ? 1 : num + 1;
  const rel = letter === "A" ? "B" : "A";
  return new Set([`${num}${letter}`, `${prev}${letter}`, `${next}${letter}`, `${num}${rel}`]);
}
