/** The moving ASCII art: the ambient pattern behind the window, the CD of the empty deck and the equalizer strip. */
import { activeAccent, DEFAULT_ACCENT } from "./accentTheme";
import { fitCanvas, type SharpCanvas } from "./canvas";
import { $ } from "./dom";
import { EQ_BANDS, SpectrumMeter, type Spectrum } from "./spectrum";
import { barSlots } from "./waveform";

type Rgb = readonly [number, number, number];
const TEAL: Rgb = [95, 135, 135];
const CREAM: Rgb = [255, 232, 214];
const accentRgb = () => activeAccent().rgb.split(",").map(Number) as unknown as Rgb;
export const COLORS = [TEAL, accentRgb(), CREAM];
/** Places in `COLORS`. */
const IS_TEAL = 0, IS_ACCENT = 1, IS_CREAM = 2;
const COLOR_CSS = COLORS.map((rgb) => `rgb(${rgb.join()})`);

export const MONO = `"Cascadia Mono", "Consolas", monospace`;

interface GridLayout { cols: number; rows: number; cellW: number; cellH: number; left: number; top: number; font: string }

/**
 * A grid of coloured characters. Drawing text is the slow part, so the characters stay on a canvas of their own and
 * only a changed one is drawn again. Their colours are one small image, a pixel per cell, that shows through them.
 */
class CharGrid {
  private glyphs = document.createElement("canvas").getContext("2d")!;
  private tint = document.createElement("canvas").getContext("2d")!;
  private w = 0;
  private h = 0;
  private grid: GridLayout | null = null;
  private pixels!: ImageData;
  /** Character and colour of every cell, 0 for an empty one. */
  private shown!: Uint8Array;
  private wanted!: Uint8Array;

  constructor(private chars: string) {}

  /** Starts a new picture; every cell is empty. */
  begin({ w, h }: SharpCanvas, grid: GridLayout) {
    const was = this.grid;
    if (!was || w !== this.w || h !== this.h || grid.cols !== was.cols || grid.rows !== was.rows || grid.cellW !== was.cellW || grid.cellH !== was.cellH
      || grid.left !== was.left || grid.top !== was.top || grid.font !== was.font) {
      this.w = w;
      this.h = h;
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

  /** `colorAt` is a place in `COLORS`. */
  set(cell: number, char: number, colorAt: number, alpha: number) {
    this.wanted[cell] = 1 + char * COLORS.length + colorAt;
    const color = COLORS[colorAt];
    const p = cell * 4;
    const { data } = this.pixels;
    data[p] = color[0];
    data[p + 1] = color[1];
    data[p + 2] = color[2];
    data[p + 3] = Math.round(alpha * 255);
  }

  /** The colours are other ones now, so every character is drawn again. */
  forget() {
    this.grid = null;
  }

  draw({ ctx }: SharpCanvas) {
    const { cols, rows, cellW, cellH, left, top } = this.grid!;
    for (let cell = 0; cell < this.wanted.length; cell++) {
      const code = this.wanted[cell];
      if (code === this.shown[cell]) continue;
      const col = cell % cols;
      const row = Math.floor(cell / cols);
      const x = Math.round(left + col * cellW);
      const y = Math.round(top + row * cellH);
      this.glyphs.clearRect(x, y, Math.round(left + (col + 1) * cellW) - x, Math.round(top + (row + 1) * cellH) - y);
      if (code === 0) continue;
      this.glyphs.fillStyle = COLOR_CSS[(code - 1) % COLORS.length];
      this.glyphs.fillText(this.chars[Math.floor((code - 1) / COLORS.length)], left + (col + 0.5) * cellW, top + (row + 0.5) * cellH);
    }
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
      ambientGrid.set(r * cols + c, char, w1 > 0.25 ? IS_ACCENT : IS_TEAL, (0.04 + norm * 0.13) * verticalFade);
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
const sheen = new Float32Array(SPOKES);

// Used again for every picture. They only grow; `depth`, `light` and `nearest` are the part that the grid needs now
let depthRoom = new Float32Array(0), lightRoom = new Float32Array(0), nearestRoom = new Int16Array(0);
let depth = depthRoom, light = lightRoom, nearest = nearestRoom;
function clearDiscCells(count: number) {
  if (count > depthRoom.length) {
    depthRoom = new Float32Array(count);
    lightRoom = new Float32Array(count);
    nearestRoom = new Int16Array(count);
  }
  if (count !== depth.length || depth.buffer !== depthRoom.buffer) {
    depth = depthRoom.subarray(0, count);
    light = lightRoom.subarray(0, count);
    nearest = nearestRoom.subarray(0, count);
  }
  depth.fill(-Infinity);
  light.fill(0);
}

/** Size of a character of the disc, in screen pixels. */
export const discCell = (dpr: number) => ({ cellW: 7.8 * dpr, cellH: 7.8 * dpr * 1.24 });

/** A disc tilted in space: every point of it is projected with perspective, the nearest one in a cell wins.
 * The next call writes over the arrays of this one. */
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
  for (let i = 0; i < SPOKES; i++) {
    const { angle } = spokes[i];
    sheen[i] = Math.pow(0.5 + 0.5 * Math.cos(2 * (angle - spin)), 2.4) * 0.62 +
      Math.pow(0.5 + 0.5 * Math.cos(2 * (angle + spin * 0.4 + 1.2)), 3.0) * 0.45 * 0.24;
  }
  clearDiscCells(cols * rows);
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

/** `partOf` tells about a point whether it is shown, or flashes because it has just landed. */
export function drawDisc(target = discCanvas, partOf?: (point: number) => boolean | "flash"): DiscView | null {
  const canvas = fitCanvas(target);
  if (!canvas) return null;
  const view = projectDisc(canvas.w, canvas.h, canvas.dpr);
  const { cols, rows, cellW, cellH, light, nearest } = view;
  discGrid.begin(canvas, { cols, rows, cellW, cellH, left: -cellW / 2, top: -cellH / 2, font: `600 ${Math.round(cellH * 0.9)}px ${MONO}` });
  for (let cell = 0; cell < light.length; cell++) {
    const lum = light[cell];
    if (lum === 0) continue;
    const part = partOf ? partOf(nearest[cell]) : true;
    const char = Math.min(DISC_CHARS.length - 1, Math.max(1, Math.floor(lum * (DISC_CHARS.length - 1))));
    if (part === "flash") discGrid.set(cell, char, IS_CREAM, 1);
    else if (!part) continue;
    else if (lum > 0.78) discGrid.set(cell, char, IS_CREAM, 0.82 + lum * 0.18);
    else if (lum > 0.52) discGrid.set(cell, char, IS_ACCENT, 0.65 + lum * 0.30);
    else discGrid.set(cell, char, IS_TEAL, 0.42 + lum * 0.48);
  }
  discGrid.draw(canvas);
  return view;
}

const eqCanvas = $<HTMLCanvasElement>("mini-eq-canvas");
const eqStrip = $<HTMLDivElement>("mini-cd-strip");
const meter = new SpectrumMeter();
/** Bars that light up with the bass drum. */
const KICK_BARS = 7;
let eqMs = 0;
/** The picture that is on the canvas now. */
const eqLit = new Int16Array(EQ_BANDS);
const eqCaps = new Int16Array(EQ_BANDS);
let eqKick = -1;
/** Fill and places of the bars, made again only for another size. */
let eqLook: { w: number; h: number; dpr: number; fill: CanvasGradient; slots: ReturnType<typeof barSlots> } | null = null;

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
  const capH = Math.round(2 * dpr);
  const floor = h - 2 * line;
  const lamps = Math.max(1, Math.floor((floor - capH) / lamp));
  const isResized = !eqLook || eqLook.w !== w || eqLook.h !== h || eqLook.dpr !== dpr;
  if (!eqLook || isResized) {
    const fill = ctx.createLinearGradient(0, floor, 0, floor - lamps * lamp);
    fill.addColorStop(0, "#5f8787");
    fill.addColorStop(0.25, "#5f8787");
    const { primary, tint } = activeAccent();
    fill.addColorStop(0.6, primary);
    fill.addColorStop(0.85, primary);
    fill.addColorStop(0.9, primary === DEFAULT_ACCENT ? "#ffb07c" : tint);
    eqLook = { w, h, dpr, fill, slots: barSlots(w, dpr, EQ_BANDS) };
  }
  let isChanged = isResized;
  for (let i = 0; i < EQ_BANDS; i++) {
    const lit = Math.round(levels[i] * lamps);
    const cap = peaks[i] > 0 ? Math.max(lit * lamp, Math.round(peaks[i] * lamps * lamp)) : 0;
    if (lit !== eqLit[i] || cap !== eqCaps[i]) isChanged = true;
    eqLit[i] = lit;
    eqCaps[i] = cap;
  }
  const kickStep = Math.round(kick * 100);
  if (!isChanged && kickStep === eqKick) return isMoving;
  if (kickStep !== eqKick) eqStrip.style.setProperty("--kick", kick.toFixed(2));
  eqKick = kickStep;

  const { fill, slots } = eqLook;
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = fill;
  for (let i = 0; i < EQ_BANDS; i++) ctx.fillRect(slots[i].x, floor - eqLit[i] * lamp, slots[i].width, eqLit[i] * lamp);
  if (kick > 0) {
    ctx.fillStyle = `rgba(255, 232, 214, ${kick * 0.4})`;
    for (let i = 0; i < KICK_BARS; i++) ctx.fillRect(slots[i].x, floor - eqLit[i] * lamp, slots[i].width, eqLit[i] * lamp);
  }
  for (let i = 1; i <= lamps; i++) ctx.clearRect(0, floor - i * lamp, w, line);
  ctx.fillStyle = "#ffe8d6";
  for (let i = 0; i < EQ_BANDS; i++) if (eqCaps[i] > 0) ctx.fillRect(slots[i].x, floor - eqCaps[i] - capH + line, slots[i].width, capH);
  ctx.fillStyle = "rgba(95, 135, 135, 0.45)";
  ctx.fillRect(0, h - line, w, line);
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
/** The listening mode lies over the whole window. */
let isCovered = false;
let isBoosted = false;
let start = () => {};
let drawStill = () => {};

/** Brings the pictures to the accent of the app; those that stand still are drawn once. */
export function syncAsciiAccent() {
  COLORS[IS_ACCENT] = accentRgb();
  COLOR_CSS[IS_ACCENT] = `rgb(${COLORS[IS_ACCENT].join()})`;
  ambientGrid.forget();
  discGrid.forget();
  eqLook = null;
  drawStill();
}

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
  let nextFrame = 0;
  let restTimer: number | undefined;

  // Windows' "no animations" setting is not asked on purpose: the CD of the empty deck always spins
  const isStill = () => document.hidden || !isWindowShown || !isStageShown || isCovered;
  /** One picture without movement, for a new size while nothing moves. */
  drawStill = () => {
    if (isRunning || document.hidden || !isWindowShown) return;
    drawAmbient(0);
    if (idleStage.offsetParent !== null && !isDiscTaken) drawDisc();
    if (!eqStrip.classList.contains("hidden") && eqStrip.offsetParent !== null) drawEqualizer(0, false, false, null);
  };

  const frame = (now: number) => {
    if (now - lastMs < EQ_MS) {
      nextFrame = requestAnimationFrame(frame);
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
      nextFrame = requestAnimationFrame(frame);
    } else {
      restTimer = window.setTimeout(() => { nextFrame = requestAnimationFrame(frame); }, isIdle ? DISC_MS : AMBIENT_MS);
    }
  };
  // Everything that `isStill` asks about calls this when it changes
  start = () => {
    if (isRunning) {
      if (!isStill()) return;
      isRunning = false; // the last picture stays
      window.clearTimeout(restTimer);
      cancelAnimationFrame(nextFrame);
      return;
    }
    if (isStill()) return drawStill();
    isRunning = true;
    lastMs = performance.now();
    nextFrame = requestAnimationFrame(frame);
  };
  window.addEventListener("phazmo:listening-mode", (e) => {
    isCovered = (e as CustomEvent<{ open: boolean }>).detail.open;
    start();
  });
  document.addEventListener("visibilitychange", start);
  const resized = new ResizeObserver(() => drawStill());
  [document.body, idleStage, eqStrip].forEach((el) => resized.observe(el));
  start();
}
