/** Accent color of a cover: its strongest hue, light enough to be read on the dark listening mode. No DOM here. */

/** Orange of the app, for songs without a cover. */
export const DEFAULT_ACCENT = "#e78a53";
/** Silver, for white, grey and black-and-white covers. */
export const NEUTRAL_ACCENT = "#d6d6dc";
const MIN_SATURATION = 18;
const MIN_LIGHTNESS = 58;
const HUES = 12;
/** Greys and noise of a compressed picture do not vote. */
const MIN_CHROMA = 0.08;
/** One vivid pixel of 256 is enough, a few stray dull ones are not. */
const MIN_WEIGHT_SHARE = 0.002;

function toHsl(r: number, g: number, b: number): [hue: number, saturation: number, lightness: number] {
  const max = Math.max(r, g, b), min = Math.min(r, g, b), chroma = max - min, l = (max + min) / 2;
  if (chroma === 0) return [0, 0, l * 100];
  const h = max === r ? ((g - b) / chroma + 6) % 6 : max === g ? (b - r) / chroma + 2 : (r - g) / chroma + 4;
  return [h * 60, (chroma / (1 - Math.abs(2 * l - 1))) * 100, l * 100];
}

/** `pixels` are RGBA bytes of a small copy of the cover. The strongest hue wins, but a dull one never hides a real color. */
export function accentOf(pixels: ArrayLike<number>): string {
  // Per hue: the weight, then red, green and blue. A vivid pixel weighs more than a dull one
  const sums = Array.from({ length: HUES }, () => [0, 0, 0, 0]);
  for (let i = 0; i + 3 < pixels.length; i += 4) {
    const r = pixels[i] / 255, g = pixels[i + 1] / 255, b = pixels[i + 2] / 255;
    const chroma = Math.max(r, g, b) - Math.min(r, g, b);
    if (chroma < MIN_CHROMA) continue;
    const sum = sums[Math.round(toHsl(r, g, b)[0] / (360 / HUES)) % HUES];
    [1, r, g, b].forEach((v, at) => { sum[at] += v * chroma; });
  }
  const minWeight = (pixels.length / 4) * MIN_WEIGHT_SHARE;
  const best = sums
    .filter(([weight]) => weight > 0 && weight >= minWeight)
    .map(([weight, r, g, b]) => ({ weight, hsl: toHsl(r / weight, g / weight, b / weight) }))
    .filter(({ hsl }) => hsl[1] >= MIN_SATURATION)
    .sort((a, b) => b.weight - a.weight)[0];
  if (!best) return NEUTRAL_ACCENT;
  const [h, s, l] = best.hsl;
  return `hsl(${Math.round(h)} ${Math.round(s)}% ${Math.round(Math.max(MIN_LIGHTNESS, l))}%)`;
}
