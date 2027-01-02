/** Accent color of a cover: its strongest hue, light enough to be read on the dark listening mode. No DOM here. */

/** Orange of the app, for songs without a cover. */
export const DEFAULT_ACCENT = "#e78a53";
/** Silver, for white, grey and black-and-white covers. */
export const NEUTRAL_ACCENT = "#d6d6dc";
const MIN_SATURATION = 18;
const MIN_LIGHTNESS = 58;
/** WCAG relative luminance: about 6.5:1 on the dark window. HSL lightness alone leaves blue and violet far below. */
const MIN_LUMINANCE = 0.32;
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

/** WCAG relative luminance of a color given as `hsl(h s% l%)` numbers. */
function luminanceOf(h: number, s: number, l: number): number {
  const a = (s / 100) * Math.min(l / 100, 1 - l / 100);
  const linear = (n: number) => {
    const k = (n + h / 30) % 12;
    const v = l / 100 - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(0) + 0.7152 * linear(8) + 0.0722 * linear(4);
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
  // Rounded first: the checked color is the one that is returned
  const [h, s] = [Math.round(best.hsl[0]), Math.round(best.hsl[1])];
  let l = Math.round(Math.max(MIN_LIGHTNESS, best.hsl[2]));
  while (l < 100 && luminanceOf(h, s, l) < MIN_LUMINANCE) l++;
  return `hsl(${h} ${s}% ${l}%)`;
}
