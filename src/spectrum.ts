/** Turns FFT bins into the bars of the equalizer: logarithmic bands, auto-gain, fall of the bars and peaks, kick detector. */

/** Loudness of what plays now, in dB per FFT bin. */
export interface Spectrum {
  db: Float32Array;
  sampleRate: number;
  /** Gain of the volume slider, taken back out so quiet listening does not flatten the bars. */
  gain: number;
}

export const EQ_BANDS = 32;
const LOW_HZ = 35;
const HIGH_HZ = 16_000;
const MIN_DB = -160;
/** Music gets quieter towards the top. This gives back only a part of it, and less below 1 kHz, so the bass leads the picture. */
const LOW_TILT_DB_PER_OCTAVE = 1.5;
const HIGH_TILT_DB_PER_OCTAVE = 2.5;
const WINDOW_DB = 38;
const AUTO_GAIN_DB_PER_SEC = 3;
const MIN_REF_DB = -46;
const CONTRAST = 1.55;
const MIN_GAIN = 0.02;

const PEAK_HOLD_SEC = 0.32;
/** In heights of the strip per second squared. */
const PEAK_GRAVITY = 3.4;

const KICK_LOW_HZ = 40;
const KICK_HIGH_HZ = 120;
const KICK_OVER_MEAN = 1.35;
const KICK_MEAN_SEC = 0.4;
const KICK_COOLDOWN_SEC = 0.18;
const KICK_FALL_SEC = 0.1;
const KICK_MIN_DB = -60;

const edgeHz = (i: number) => LOW_HZ * (HIGH_HZ / LOW_HZ) ** (i / EQ_BANDS);
const bands = Array.from({ length: EQ_BANDS }, (_, i) => {
  const low = edgeHz(i), high = edgeHz(i + 1), center = Math.sqrt(low * high);
  const [attackSec, fallSec] = center < 250 ? [0, 0.15] : center < 4000 ? [0.01, 0.115] : [0, 0.075];
  const tilt = (center < 1000 ? LOW_TILT_DB_PER_OCTAVE : HIGH_TILT_DB_PER_OCTAVE) * Math.log2(center / 1000);
  return { low, high, center, tilt, attackSec, fallSec };
});

/** Part of the way to a goal after `dt`, the same at 60 and 144 Hz. */
const approach = (dt: number, tau: number) => (tau > 0 ? 1 - Math.exp(-dt / tau) : 1);

export class SpectrumMeter {
  /** Heights of the bars and of their peaks, 0 to 1. */
  readonly levels = new Float32Array(EQ_BANDS);
  readonly peaks = new Float32Array(EQ_BANDS);
  /** 1 on a bass drum, then fading out. */
  kick = 0;

  private holdSec = new Float32Array(EQ_BANDS);
  private fallSpeed = new Float32Array(EQ_BANDS);
  private targets = new Float32Array(EQ_BANDS);
  private ref = MIN_REF_DB;
  private bassMean = 0;
  private bassBefore = 0;
  private sinceKickSec = Infinity;

  /** False when everything has come to rest. */
  get isMoving(): boolean {
    return this.kick > 0 || this.peaks.some((peak) => peak > 0);
  }

  /** Moves on by `dt` seconds. Null is silence. */
  update(spectrum: Spectrum | null, dt: number) {
    const heard = spectrum && spectrum.gain > 0 ? spectrum : null;
    this.readBands(heard, dt);
    this.move(dt);
    this.detectKick(heard, dt);
  }

  /** Bars that follow given heights instead of a sound. */
  follow(heights: (band: number) => number, dt: number) {
    this.targets.forEach((_, i) => { this.targets[i] = heights(i); });
    this.move(dt);
    this.detectKick(null, dt);
  }

  private readBands(spectrum: Spectrum | null, dt: number) {
    this.ref = Math.max(MIN_REF_DB, this.ref - AUTO_GAIN_DB_PER_SEC * dt);
    if (!spectrum) {
      this.targets.fill(0);
      return;
    }
    const at = binReader(spectrum);
    const binHz = spectrum.sampleRate / 2 / spectrum.db.length;
    bands.forEach(({ low, high, center, tilt }, i) => {
      let db = MIN_DB;
      if (high - low < binHz) {
        const place = center / binHz, bin = Math.floor(place);
        db = at(bin) + (at(bin + 1) - at(bin)) * (place - bin);
      } else {
        for (let bin = Math.ceil(low / binHz); bin * binHz < high; bin++) db = Math.max(db, at(bin));
      }
      this.targets[i] = db + tilt;
      this.ref = Math.max(this.ref, this.targets[i]);
    });
    this.targets.forEach((db, i) => {
      this.targets[i] = Math.min(1, Math.max(0, (db - this.ref) / WINDOW_DB + 1)) ** CONTRAST;
    });
  }

  private move(dt: number) {
    bands.forEach(({ attackSec, fallSec }, i) => {
      const goal = this.targets[i];
      const level = this.levels[i] + (goal - this.levels[i]) * approach(dt, goal > this.levels[i] ? attackSec : fallSec);
      this.levels[i] = level < 0.004 ? 0 : level;

      if (this.levels[i] >= this.peaks[i]) {
        this.peaks[i] = this.levels[i];
        this.holdSec[i] = PEAK_HOLD_SEC;
        this.fallSpeed[i] = 0;
      } else if (this.holdSec[i] > 0) {
        this.holdSec[i] -= dt;
      } else {
        this.fallSpeed[i] += PEAK_GRAVITY * dt;
        this.peaks[i] = Math.max(this.levels[i], this.peaks[i] - this.fallSpeed[i] * dt);
      }
    });
  }

  private detectKick(spectrum: Spectrum | null, dt: number) {
    this.sinceKickSec += dt;
    this.kick *= Math.exp(-dt / KICK_FALL_SEC);
    if (this.kick < 0.01) this.kick = 0;

    const bass = spectrum ? bassLevel(spectrum) : 0;
    const isJump = bass > this.bassBefore && bass > this.bassMean * KICK_OVER_MEAN && bass > 10 ** (KICK_MIN_DB / 20);
    if (isJump && this.sinceKickSec >= KICK_COOLDOWN_SEC) {
      this.kick = 1;
      this.sinceKickSec = 0;
    }
    this.bassMean += (bass - this.bassMean) * approach(dt, KICK_MEAN_SEC);
    this.bassBefore = bass;
  }
}

/** Reads bins as if the volume slider stood at 100%. Digital silence is -Infinity, which cannot be blended. */
function binReader({ db, gain }: Spectrum): (bin: number) => number {
  const lift = -20 * Math.log10(Math.max(gain, MIN_GAIN));
  return (bin) => Math.max(MIN_DB, (db[bin] ?? MIN_DB) + lift);
}

/** Mean amplitude between 40 and 120 Hz. */
function bassLevel(spectrum: Spectrum): number {
  const at = binReader(spectrum);
  const binHz = spectrum.sampleRate / 2 / spectrum.db.length;
  const first = Math.ceil(KICK_LOW_HZ / binHz), last = Math.max(first, Math.floor(KICK_HIGH_HZ / binHz));
  let sum = 0;
  for (let bin = first; bin <= last; bin++) sum += 10 ** (at(bin) / 20);
  return sum / (last - first + 1);
}
