/** The accent color of the whole app: the saved choice, its shades, and the CSS variables that carry them. */

export const DEFAULT_ACCENT = "#e78a53";
export const ACCENT_PRESETS = [
  { name: "Amber", value: DEFAULT_ACCENT },
  { name: "Teal", value: "#5f8787" },
  { name: "Blue", value: "#4f8ff7" },
  { name: "Violet", value: "#9d74f7" },
  { name: "Emerald", value: "#38b87c" },
  { name: "Rose", value: "#e85d8a" },
  { name: "Crimson", value: "#e05252" },
  { name: "Gold", value: "#d9a441" },
];
const KEY = "phazmo_accent_color";
const DARK_FG = "#0d0c10";
const LIGHT_FG = "#f2f1f5";
/** The pale orange that always stood next to the default accent. Other accents get theirs by mixing with white. */
const DEFAULT_TINT = "#ffd5b8";

/** `#RRGGBB` in small letters, or null for anything else. */
export function normalizeHexColor(input: string): string | null {
  const text = typeof input === "string" ? input.trim() : "";
  return /^#[0-9a-f]{6}$/i.test(text) ? text.toLowerCase() : null;
}

const channels = (hex: string) => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16));

const mixWithWhite = (hex: string, share: number) =>
  `#${channels(hex).map((v) => Math.round(v + (255 - v) * share).toString(16).padStart(2, "0")).join("")}`;

/** Relative luminance of WCAG 2. */
function luminance(hex: string): number {
  const [r, g, b] = channels(hex).map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

const contrast = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

/** Text on a surface of this color: the dark or the light one, whichever is read better. */
export function accentForegroundFor(hex: string): "#0d0c10" | "#f2f1f5" {
  const color = normalizeHexColor(hex) ?? DEFAULT_ACCENT;
  return contrast(color, DARK_FG) >= contrast(color, LIGHT_FG) ? DARK_FG : LIGHT_FG;
}

export interface AccentPalette {
  primary: string;
  fg: string;
  soft: string;
  glow: string;
  /** For hover */
  hi: string;
  /** Pale version, for the middle band of the waveform */
  tint: string;
  /** "r, g, b" of `primary` and of `tint`, for rgba() with any alpha */
  rgb: string;
  tintRgb: string;
}

function paletteOf(input: string): AccentPalette {
  const primary = normalizeHexColor(input) ?? DEFAULT_ACCENT;
  const tint = primary === DEFAULT_ACCENT ? DEFAULT_TINT : mixWithWhite(primary, 0.62);
  const rgb = channels(primary).join(", ");
  return {
    primary,
    fg: accentForegroundFor(primary),
    soft: `rgba(${rgb}, 0.14)`,
    glow: `rgba(${rgb}, 0.28)`,
    hi: mixWithWhite(primary, 0.14),
    tint,
    rgb,
    tintRgb: channels(tint).join(", "),
  };
}

let active = paletteOf(DEFAULT_ACCENT);
/** Shades of the accent that was applied last. For canvases, which cannot read CSS variables cheaply. */
export const activeAccent = (): AccentPalette => active;

export function loadAccentColor(): string {
  try {
    return normalizeHexColor(localStorage.getItem(KEY) ?? "") ?? DEFAULT_ACCENT;
  } catch {
    return DEFAULT_ACCENT;
  }
}

/** Returns the color that is saved now; an invalid one changes nothing. */
export function saveAccentColor(hex: string): string {
  const color = normalizeHexColor(hex);
  if (!color) return loadAccentColor();
  localStorage.setItem(KEY, color);
  return color;
}

export function resetAccentColor(): string {
  localStorage.removeItem(KEY);
  return DEFAULT_ACCENT;
}

/** Sets the CSS variables of the app and the colors of the canvases. Drawn canvases have to be redrawn after it. */
export function applyAccentColor(hex: string, root: HTMLElement = document.documentElement): void {
  active = paletteOf(hex);
  for (const [name, value] of [
    ["--primary", active.primary],
    ["--primary-fg", active.fg],
    ["--primary-soft", active.soft],
    ["--primary-glow", active.glow],
    ["--primary-hi", active.hi],
    ["--primary-rgb", active.rgb],
    ["--primary-tint", active.tint],
    ["--primary-tint-rgb", active.tintRgb],
  ]) root.style.setProperty(name, value);
}
