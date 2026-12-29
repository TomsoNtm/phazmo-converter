/** The moving ASCII art: the ambient pattern behind the window, the CD of the empty deck and the equalizer strip. */
import { fitCanvas, type SharpCanvas } from "./canvas";
import { $ } from "./dom";
import { SpectrumMeter, type Spectrum } from "./spectrum";
import { barSlots } from "./waveform";

type Rgb = readonly [number, number, number];
const TEAL: Rgb = [95, 135, 135];
const AMBER: Rgb = [231, 138, 83];
const CREAM: Rgb = [255, 232, 214];
export const COLORS = [TEAL, AMBER, CREAM];

export const MONO = `"Cascadia Mono", "Consolas", monospace`;

interface GridLayout { cols: number; rows: number; cellW: number; cellH: number; left: number; top: number; font: string }

/**
 * A grid of coloured characters. Drawing text is the slow part, so the characters stay on a canvas of their own and
 * only a changed one is drawn again. Their colours are one small image, a pixel per cell, that shows through them.
 */
class CharGrid {
  private glyphs = document.createElement("canvas").getContext("2d")!;
  private tint = document.createElement("canvas").getContext("2d")!;
  private layout = "";
  private grid!: GridLayout;
  private pixels!: ImageData;
  /** Character and colour of every cell, 0 for an empty one. */
  private shown!: Uint8Array;
  private wanted!: Uint8Array;

  constructor(private chars: string) {}

  /** Starts a new picture; every cell is empty. */
  begin({ w, h }: SharpCanvas, grid: GridLayout) {
    const layout = `${w}x${h} ${JSON.stringify(grid)}`;
    if (layout !== this.layout) {
      this.layout = layout;
      this.grid = grid;
      Object.assign(this.glyphs.canvas, { width: w, height: h });
      Object.assign(this.tint.canvas, { width: grid.cols, height: grid.rows });
      Object.assign(this.glyphs, { font: grid.font, textAlign: "center", textBaseline: "middle" });
      this.pixels = this.tint.createImageData(grid.cols, grid.rows);
      this.shown = new Uint8Array(grid.cols * grid.rows);
      this.wanted = new Uint8Array(grid.cols * grid.rows);
    }
    this.pixels.data.fill(0);
    this.wanted.fill(0);
  }

  set(cell: number, char: number, color: Rgb, alpha: number) {
    this.wanted[cell] = 1 + char * COLORS.length + COLORS.indexOf(color);
    const p = cell * 4;
    const { data } = this.pixels;
    data[p] = color[0];
    data[p + 1] = color[1];
    data[p + 2] = color[2];
    data[p + 3] = Math.round(alpha * 255);
  }

  draw({ ctx }: SharpCanvas) {
    const { cols, rows, cellW, cellH, left, top } = this.grid;
    this.wanted.forEach((code, cell) => {
      if (code === this.shown[cell]) return;
      const col = cell % cols;
      const row = Math.floor(cell / cols);
      const x = Math.round(left + col * cellW);
      const y = Math.round(top + row * cellH);
      this.glyphs.clearRect(x, y, Math.round(left + (col + 1) * cellW) - x, Math.round(top + (row + 1) * cellH) - y);
      if (code === 0) return;
      this.glyphs.fillStyle = `rgb(${COLORS[(code - 1) % COLORS.length].join()})`;
      this.glyphs.fillText(this.chars[Math.floor((code - 1) / COLORS.length)], left + (col + 0.5) * cellW, top + (row + 0.5) * cellH);
    });
    [this.shown, this.wanted] = [this.wanted, this.shown];

    this.tint.putImageData(this.pixels, 0, 0);
    ctx.imageSmoothingEnabled = false;
    ctx.globalCompositeOperation = "copy";
    ctx.drawImage(this.tint.canvas, left, top, cols * cellW, rows * cellH);
    ctx.globalCompositeOperation = "destination-in";
    ctx.drawImage(this.glyphs.canvas, 0, 0);
  }
}

const ambientCanvas = $<HTMLCanvasElement>("bg-ascii-canvas");
const AMBIENT_CHARS = " .·:-=+*";
const ambientGrid = new CharGrid(AMBIENT_CHARS);

function drawAmbient(now: number) {
  const canvas = fitCanvas(ambientCanvas);
  if (!canvas) return;
  const { w, h, dpr } = canvas;
  const cellW = Math.round(16 * dpr);
  const cellH = Math.round(18 * dpr);
  const cols = Math.ceil(w / cellW);
  const rows = Math.ceil(h / cellH);
  const t = now * 0.00075;
  ambientGrid.begin(canvas, { cols, rows, cellW, cellH, left: 0, top: 0, font: `500 ${Math.round(11 * dpr)}px ${MONO}` });

  for (let r = 0; r < rows; r++) {
    const ny = r / rows;
    // Stronger gently along the lower half & subtle ambient drift across the whole window
    const verticalFade = 0.35 + ny * 0.65;
    const wobble = Math.cos(ny * 3.4 + t * 0.6);
    for (let c = 0; c < cols; c++) {
      const nx = c / cols;
      const w1 = Math.sin(nx * 5.2 - t * 1.15 + wobble);
      const w2 = Math.cos((nx * 3.1 + ny * 4.2) + t * 0.8);
      const val = (w1 + w2) * 0.25 + 0.5; // 0..1
      if (val < 0.42) continue;
      const norm = (val - 0.42) / 0.58;
      const char = Math.min(AMBIENT_CHARS.length - 1, Math.max(1, Math.floor(norm * (AMBIENT_CHARS.length - 1))));
      // Teal and amber ribbons
      ambientGrid.set(r * cols + c, char, w1 > 0.25 ? AMBER : TEAL, (0.04 + norm * 0.13) * verticalFade);
    }
  }
  ambientGrid.draw(canvas);
}

const discCanvas = $<HTMLCanvasElement>("ascii-cd-3d");
export const DISC_CHARS = " .:-=+*#%@";
const discGrid = new CharGrid(DISC_CHARS);
const RINGS = 20;
const SPOKES = 72;
const spokes = Array.from({ length: SPOKES }, (_, i) => {
  const angle = (i / SPOKES) * Math.PI * 2;
  return { angle, cos: Math.cos(angle), sin: Math.sin(angle) };
});

export const DISC_POINTS = (RINGS + 1) * SPOKES;
/** How far from the hole (0) to the rim (1) a point of the disc lies. */
export const discRing = (point: number) => Math.floor(point / SPOKES) / RINGS;

// One phase for everything that shows the disc, so it never jumps when it moves between canvases
let spin = 0;
let speed = 0.42;
let restSpeed = 0.42;
let discMs = 0;
let isDiscTaken = false;

/** Moves the disc on to this moment. The first call of a frame counts, the next ones change nothing. */
export function turnDisc(now: number, goal = isBoosted ? 7 : restSpeed) {
  const dt = Math.min(0.05, Math.max(0, now - discMs) / 1000);
  discMs = Math.max(discMs, now);
  speed += (goal - speed) * (1 - Math.pow(0.94, dt * 60));
  spin += speed * dt;
}

/** The deck transition draws the disc by itself until `returnDisc`. */
export function takeDisc() {
  isDiscTaken = true;
  discCanvas.style.visibility = "hidden";
}

export function returnDisc() {
  isDiscTaken = false;
  showDisc();
  discCanvas.style.visibility = "";
}

/** Draws the disc as it is now. A canvas that comes back to the screen would show its old picture for a moment. */
export function showDisc() {
  turnDisc(performance.now());
  drawDisc();
}

export const discAngle = () => spin;

export function kickDisc() {
  speed = 7;
}

/** The disc on a grid of characters: brightness (0 for an empty cell) and point of every cell, and the place of every point. */
interface DiscView { cols: number; rows: number; cellW: number; cellH: number; light: Float32Array; nearest: Int16Array; x: Float32Array; y: Float32Array }

const pointX = new Float32Array(DISC_POINTS);
const pointY = new Float32Array(DISC_POINTS);

/** Size of a character of the disc, in screen pixels. */
export const discCell = (dpr: number) => ({ cellW: 7.8 * dpr, cellH: 7.8 * dpr * 1.24 });

/** A disc tilted in space: every point of it is projected with perspective, the nearest one in a cell wins. */
export function projectDisc(w: number, h: number, dpr: number): DiscView {
  const now = discMs;
  const tiltX = 0.88 + Math.sin(now * 0.00055) * 0.14;
  const tiltY = Math.sin(now * 0.0008) * 0.28;
  const cosX = Math.cos(tiltX), sinX = Math.sin(tiltX);
  const cosY = Math.cos(tiltY), sinY = Math.sin(tiltY);
  const scale = Math.min(w, h) * 0.44;
  const { cellW, cellH } = discCell(dpr);
  const cols = Math.ceil(w / cellW) + 1;
  const rows = Math.ceil(h / cellH) + 1;

  // Iridescent rotating reflections
  const sheen = spokes.map(({ angle }) =>
    Math.pow(0.5 + 0.5 * Math.cos(2 * (angle - spin)), 2.4) * 0.62 +
    Math.pow(0.5 + 0.5 * Math.cos(2 * (angle + spin * 0.4 + 1.2)), 3.0) * 0.45 * 0.24);
  const depth = new Float32Array(cols * rows).fill(-Infinity);
  const light = new Float32Array(cols * rows);
  const nearest = new Int16Array(cols * rows);
  for (let ring = 0; ring <= RINGS; ring++) {
    const r = 0.18 + (ring / RINGS) * 0.82; // 0.18 = center hole, 1.0 = outer edge
    const isRim = ring === RINGS || ring === 0;
    const groove = 0.5 + 0.5 * Math.sin(r * 28.0 - spin * 1.6);
    for (let i = 0; i < SPOKES; i++) {
      const x0 = r * spokes[i].cos;
      const y0 = r * spokes[i].sin;
      const z1 = -x0 * sinY;
      const z = y0 * sinX + z1 * cosX;
      const persp = 2.6 / (2.6 - z * 0.75);
      const col = Math.round((w * 0.5 + x0 * cosY * scale * persp) / cellW);
      const row = Math.round((h * 0.5 + (y0 * cosX - z1 * sinX) * scale * persp) / cellH);
      const cell = row * cols + col;
      const point = ring * SPOKES + i;
      pointX[point] = col * cellW;
      pointY[point] = row * cellH;
      if (col < 0 || col >= cols || row < 0 || row >= rows || z <= depth[cell]) continue;
      let lum = 0.18 + sheen[i] + groove * 0.10;
      if (r < 0.34) lum *= 0.5;
      if (isRim) lum = Math.min(1, lum + 0.25);
      depth[cell] = z;
      light[cell] = lum;
      nearest[cell] = point;
    }
  }
  return { cols, rows, cellW, cellH, light, nearest, x: pointX, y: pointY };
}

/** Character, colour and alpha for a brightness. */
function discLook(lum: number): [char: number, color: Rgb, alpha: number] {
  const char = Math.min(DISC_CHARS.length - 1, Math.max(1, Math.floor(lum * (DISC_CHARS.length - 1))));
  if (lum > 0.78) return [char, CREAM, 0.82 + lum * 0.18];
  if (lum > 0.52) return [char, AMBER, 0.65 + lum * 0.30];
  return [char, TEAL, 0.42 + lum * 0.48];
}

/** `partOf` tells about a point whether it is shown, or flashes because it has just landed. */
export function drawDisc(target = discCanvas, partOf?: (point: number) => boolean | "flash"): DiscView | null {
  const canvas = fitCanvas(target);
  if (!canvas) return null;
  const view = projectDisc(canvas.w, canvas.h, canvas.dpr);
  const { cols, rows, cellW, cellH, light, nearest } = view;
  discGrid.begin(canvas, { cols, rows, cellW, cellH, left: -cellW / 2, top: -cellH / 2, font: `600 ${Math.round(cellH * 0.9)}px ${MONO}` });
  light.forEach((lum, cell) => {
    if (lum === 0) return;
    const part = partOf ? partOf(nearest[cell]) : true;
    const [char, color, alpha] = discLook(lum);
    if (part === "flash") discGrid.set(cell, char, CREAM, 1);
    else if (part) discGrid.set(cell, char, color, alpha);
  });
  discGrid.draw(canvas);
  return view;
}

const eqCanvas = $<HTMLCanvasElement>("mini-eq-canvas");
const eqStrip = $<HTMLDivElement>("mini-cd-strip");
const meter = new SpectrumMeter();
/** Bars that light up with the bass drum. */
const KICK_BARS = 7;
let eqMs = 0;
let eqShown = "";

/** False when the bars rest or cannot be seen, so nothing has to be drawn. */
function drawEqualizer(now: number, isDownloading: boolean, isPlaying: boolean, spectrum: Spectrum | null): boolean {
  const canvas = fitCanvas(eqCanvas);
  if (!canvas) return false;
  const { ctx, w, h, dpr } = canvas;
  const dt = Math.min(0.1, Math.max(0, now - eqMs) / 1000);
  eqMs = now;
  if (isDownloading && !isPlaying) meter.follow((i) => 0.22 + 0.58 * (0.5 + 0.5 * Math.sin(now * 0.009 - i * 0.35)), dt);
  else meter.update(spectrum, dt);
  const { levels, peaks, kick } = meter;
  const isMoving = isDownloading || isPlaying || meter.isMoving;

  // Lamps of 3 px with 1 px between them, over a floor line
  const line = Math.max(1, Math.round(dpr));
  const lamp = Math.round(3 * dpr) + line;
  const cap = Math.round(2 * dpr);
  const floor = h - 2 * line;
  const lamps = Math.max(1, Math.floor((floor - cap) / lamp));
  const lit = Array.from(levels, (level) => Math.round(level * lamps));
  const caps = Array.from(peaks, (peak, i) => (peak > 0 ? Math.max(lit[i] * lamp, Math.round(peak * lamps * lamp)) : 0));
  const picture = `${w}x${h} ${lit.join()} ${caps.join()} ${kick.toFixed(2)}`;
  if (picture === eqShown) return isMoving;
  eqShown = picture;

  ctx.clearRect(0, 0, w, h);
  const slots = barSlots(w, dpr, levels.length);
  const gradient = ctx.createLinearGradient(0, floor, 0, floor - lamps * lamp);
  gradient.addColorStop(0, "#5f8787");
  gradient.addColorStop(0.25, "#5f8787");
  gradient.addColorStop(0.6, "#e78a53");
  gradient.addColorStop(0.85, "#e78a53");
  gradient.addColorStop(0.9, "#ffb07c");
  ctx.fillStyle = gradient;
  slots.forEach(({ x, width }, i) => ctx.fillRect(x, floor - lit[i] * lamp, width, lit[i] * lamp));
  ctx.fillStyle = `rgba(255, 232, 214, ${kick * 0.4})`;
  slots.slice(0, KICK_BARS).forEach(({ x, width }, i) => ctx.fillRect(x, floor - lit[i] * lamp, width, lit[i] * lamp));
  for (let i = 1; i <= lamps; i++) ctx.clearRect(0, floor - i * lamp, w, line);
  ctx.fillStyle = "#ffe8d6";
  slots.forEach(({ x, width }, i) => { if (caps[i] > 0) ctx.fillRect(x, floor - caps[i] - cap + line, width, cap); });
  ctx.fillStyle = "rgba(95, 135, 135, 0.45)";
  ctx.fillRect(0, h - line, w, line);
  eqStrip.style.setProperty("--kick", kick.toFixed(2));
  return true;
}

// The pattern and the CD move so slowly that more pictures a second would look the same and only burn CPU and GPU
const AMBIENT_MS = 60;
const DISC_MS = 28;
const EQ_MS = 12;

interface AsciiArtHost {
  isPlaying(): boolean;
  isDownloading(): boolean;
  /** Loudness per frequency of what plays now. */
  spectrum(): Spectrum | null;
}

let isWindowShown = true;
let isStageShown = true;
let isBoosted = false;
let start = () => {};

/** The Library and Settings tabs have no moving picture, and the pattern behind them stands still. */
export function setAsciiStage(shown: boolean) {
  isStageShown = shown;
  start();
}

/** The CD of the empty deck spins up while a link loads, and slows down by itself after it. */
export function boostSpin(on: boolean) {
  isBoosted = on;
}

/** Nothing moves while the window is minimized or in the tray. */
export function setWindowShown(shown: boolean) {
  isWindowShown = shown;
  document.body.classList.toggle("window-away", !shown);
  start();
}

export function startAsciiArt(host: AsciiArtHost) {
  const idleStage = $<HTMLDivElement>("idle-stage");
  let lastMs = 0;
  let ambientMs = -Infinity;
  let isRunning = false;

  // Windows' "no animations" setting is not asked on purpose: the CD of the empty deck always spins
  const isStill = () => document.hidden || !isWindowShown || !isStageShown;
  /** One picture without movement, for a new size while nothing moves. */
  const drawStill = () => {
    if (isRunning || document.hidden || !isWindowShown) return;
    drawAmbient(0);
    if (idleStage.offsetParent !== null && !isDiscTaken) drawDisc();
    if (!eqStrip.classList.contains("hidden") && eqStrip.offsetParent !== null) drawEqualizer(0, false, false, null);
  };

  const frame = (now: number) => {
    if (isStill()) {
      isRunning = false;
      return;
    }
    if (now - lastMs < EQ_MS) {
      requestAnimationFrame(frame);
      return;
    }
    lastMs = now;
    const isPlaying = host.isPlaying();
    const isDownloading = host.isDownloading();
    restSpeed = isDownloading ? 2.6 : isPlaying ? 1.15 : 0.42;
    if (!isDiscTaken) turnDisc(now);

    if (now - ambientMs >= AMBIENT_MS) {
      ambientMs = now;
      drawAmbient(now);
    }
    const isIdle = !idleStage.classList.contains("hidden") && idleStage.offsetParent !== null;
    if (isIdle && !isDiscTaken) drawDisc();
    if (!eqStrip.classList.contains("hidden") && drawEqualizer(now, isDownloading, isPlaying, isPlaying ? host.spectrum() : null)) {
      requestAnimationFrame(frame);
    } else {
      window.setTimeout(() => requestAnimationFrame(frame), isIdle ? DISC_MS : AMBIENT_MS);
    }
  };
  start = () => {
    if (isRunning) return;
    if (isStill()) return drawStill();
    isRunning = true;
    lastMs = performance.now();
    requestAnimationFrame(frame);
  };
  document.addEventListener("visibilitychange", start);
  const resized = new ResizeObserver(drawStill);
  [document.body, idleStage, eqStrip].forEach((el) => resized.observe(el));
  start();
}
