/** Volume slider position to the gain of `HTMLAudioElement.volume`. No DOM here. */

/** 1 is linear, which crowds the quiet levels; 2 and up is all but silent below a quarter. */
const CURVE = 1.35;

/** NaN counts as silence, so it never reaches `audio.volume`, which throws on it. */
const clamp01 = (value: number) => (value > 0 ? Math.min(value, 1) : 0);

export const sliderToGain = (slider01: number): number => Math.pow(clamp01(slider01), CURVE);
