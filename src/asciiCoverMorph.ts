/** ASCII Cover Morph: a new cover on the deck gathers from loose characters, turns into a mosaic of itself and sharpens. */
import "./asciiCoverMorph.css";
import { activeAccent } from "./accentTheme";
import { boostSpin, MONO } from "./asciiArt";
import { fitCanvas, type SharpCanvas } from "./canvas";
import { $ } from "./dom";

const CHARS = " .:-=+*#%@";
const TEAL = "#5f8787";
const BACKDROP = "#0c0b0e";

const GATHER_MS = 220;
const MOSAIC_MS = 340;
const SHARPEN_MS = 290;
/** A cover that takes longer than this shows up by itself, without the effect. */
const MAX_WAIT_MS = 6000;

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

function createLayer(w: number, h: number): CanvasRenderingContext2D {
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  // In plain memory: a few tiny pictures are ready there sooner than on the GPU
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  ctx.fillStyle = "#000";
  ctx.fillRect(0, 0, w, h);
  return ctx;
}

/** Characters shrink with the cover only as far as they can still be told apart. */
const gridSize = (w: number) => Math.min(22, Math.max(11, Math.round(w / 5.5)));
const cellFont = (cell: number) => `700 ${Math.round(cell * 1.35)}px ${MONO}`;

/**
 * The cover as n × n coloured characters, a brighter spot gets a denser one. Covers come from servers that forbid
 * reading their pixels, so nothing is read: filters and blend modes choose the characters, and drawing is always allowed.
 */
function coverMosaic(img: HTMLImageElement, w: number, h: number, n: number): HTMLCanvasElement {
  const side = Math.min(img.naturalWidth, img.naturalHeight);
  const colors = createLayer(n, n);
  colors.imageSmoothingQuality = "high";
  colors.drawImage(img, (img.naturalWidth - side) / 2, (img.naturalHeight - side) / 2, side, side, 0, 0, n, n);

  const brighter = createLayer(n, n);
  const glyphs = createLayer(w, h);
  const mosaic = createLayer(w, h);
  glyphs.imageSmoothingEnabled = mosaic.imageSmoothingEnabled = false;
  Object.assign(glyphs, { font: cellFont(w / n), textAlign: "center", textBaseline: "middle" });
  for (let level = 1; level < CHARS.length; level++) {
    // White where the cover is brighter than this level, black elsewhere
    const threshold = Math.pow(level / CHARS.length, 1.5);
    brighter.filter = `grayscale(1) brightness(${0.5 / threshold}) contrast(1000)`;
    brighter.drawImage(colors.canvas, 0, 0);

    glyphs.globalCompositeOperation = "source-over";
    glyphs.fillStyle = "#000";
    glyphs.fillRect(0, 0, w, h);
    glyphs.fillStyle = "#fff";
    for (let cell = 0; cell < n * n; cell++) {
      glyphs.fillText(CHARS[level], ((cell % n) + 0.5) * (w / n), (Math.floor(cell / n) + 0.5) * (h / n));
    }
    glyphs.globalCompositeOperation = "multiply";
    glyphs.drawImage(brighter.canvas, 0, 0, w, h);

    // The denser character replaces the one of the level below
    mosaic.globalCompositeOperation = "multiply";
    mosaic.filter = "invert(1)";
    mosaic.drawImage(brighter.canvas, 0, 0, w, h);
    mosaic.globalCompositeOperation = "lighter";
    mosaic.filter = "none";
    mosaic.drawImage(glyphs.canvas, 0, 0);
  }
  mosaic.globalCompositeOperation = "multiply";
  mosaic.filter = "brightness(1.4) saturate(1.25)";
  mosaic.drawImage(colors.canvas, 0, 0, w, h);
  // A faint glow of its colour behind every character
  mosaic.globalCompositeOperation = "lighter";
  mosaic.filter = "none";
  mosaic.globalAlpha = 0.38;
  mosaic.drawImage(colors.canvas, 0, 0, w, h);
  return mosaic.canvas;
}

/** Where a loose character comes from, in widths of the cover, and how much later than its neighbours it locks. */
interface Cell { dx: number; dy: number; late: number }

function drawLoose({ ctx, w, h }: SharpCanvas, n: number, cells: Cell[], elapsed: number, isLoose: (index: number) => boolean) {
  const spread = Math.pow(1 - clamp01(elapsed / GATHER_MS), 3);
  const tick = Math.floor(elapsed / 45);
  const scan = (elapsed / 260) % 1.4;
  Object.assign(ctx, { font: cellFont(w / n), textAlign: "center", textBaseline: "middle" });
  const { primary, tint } = activeAccent();
  cells.forEach(({ dx, dy, late }, i) => {
    if (!isLoose(i)) return;
    const col = i % n;
    const row = Math.floor(i / n);
    const wave = 0.5 + 0.5 * Math.sin((col + row) * 0.55 - elapsed * 0.014 + late * 2);
    const isScanned = Math.abs(row / n - scan) < 0.09;
    ctx.globalAlpha = (1 - spread) * (isScanned ? 1 : 0.35 + wave * 0.6);
    ctx.fillStyle = isScanned ? tint : wave > 0.55 ? primary : TEAL;
    const char = CHARS[1 + (Math.floor(late * 97) + tick * (1 + (i % 3))) % (CHARS.length - 1)];
    ctx.fillText(char, ((col + 0.5) / n + dx * spread) * w, ((row + 0.5) / n + dy * spread) * h);
  });
  ctx.globalAlpha = 1;
}

/** Lets the deck transition choose the moment when the new cover forms. */
export interface CoverMorph {
  /** The next cover waits, and a running effect ends. */
  hold(): void;
  /** Plays for the waiting cover, if there is one. `skipGather`: its characters have already flown there. `pace`: 2 is twice as slow. */
  release(skipGather?: boolean, pace?: number): void;
}

/** Follows the deck by itself: the cover, its panel and the ANALYZE button only have to be in the page. */
export function initAsciiCoverMorph(): CoverMorph {
  const section = $<HTMLDivElement>("preview-section");
  const frameEl = $<HTMLDivElement>("preview-art-wrap");
  const art = $<HTMLImageElement>("preview-art");
  const btnResolve = $<HTMLButtonElement>("btn-resolve");
  const canvas = document.createElement("canvas");
  canvas.className = "ascii-cover-morph";
  canvas.setAttribute("aria-hidden", "true");
  art.after(canvas); // Under the EDIT label

  let seq = 0;
  let shownSrc = "";
  let isHeld = false;
  let flash: Animation | undefined;

  const stop = () => {
    seq++;
    flash?.cancel();
    flash = undefined;
    canvas.classList.remove("is-running");
  };

  // Windows' "no animations" setting is not asked on purpose, like for the CD of the empty deck
  const play = (skipGather = false, pace = 1) => {
    stop();
    const mySeq = seq;
    canvas.classList.add("is-running");
    const first = fitCanvas(canvas);
    if (!first) return stop(); // Another tab is open
    const n = gridSize(first.w);
    const cells = Array.from({ length: n * n }, (): Cell => ({ dx: (Math.random() - 0.5) * 1.3, dy: (Math.random() - 0.5) * 1.3, late: Math.random() }));
    let startMs = 0;
    /** When the characters start to lock; the loose ones wait for the cover until then. */
    let lockMs = Infinity;
    let mosaic: HTMLCanvasElement | null = null;
    let isSettled = false;
    art.decode().then(() => {
      if (mySeq === seq && lockMs === Infinity) mosaic = coverMosaic(art, first.w, first.h, n);
    }).catch(() => {}).then(() => { isSettled = true; }); // A broken cover has no mosaic

    const draw = (now: number) => {
      if (mySeq !== seq) return;
      const screen = fitCanvas(canvas);
      if (!screen) return stop();
      const { ctx, w, h } = screen;
      startMs ||= now - (skipGather ? GATHER_MS * pace : 0);
      const elapsed = (now - startMs) / pace;
      if (lockMs === Infinity && (isSettled || elapsed > MAX_WAIT_MS) && elapsed >= GATHER_MS) lockMs = elapsed;
      // Without a picture there is nothing to lock on, the characters only go away
      const sharpenMs = lockMs + (mosaic ? MOSAIC_MS : 0);
      if (elapsed >= sharpenMs + SHARPEN_MS) return stop();

      ctx.globalCompositeOperation = "source-over";
      ctx.fillStyle = BACKDROP;
      ctx.fillRect(0, 0, w, h);
      /** Milliseconds since a cell locked, from the top down with ragged edges. */
      const lockedFor = (i: number) => elapsed - lockMs - (Math.floor(i / n) / n * 0.6 + cells[i].late * 0.4) * (MOSAIC_MS - 120);
      if (mosaic) {
        const cover = mosaic;
        cells.forEach((_, i) => {
          const age = lockedFor(i);
          if (age < 0) return;
          const x = Math.round((i % n) * w / n), y = Math.round(Math.floor(i / n) * h / n);
          const cellW = Math.round(((i % n) + 1) * w / n) - x, cellH = Math.round((Math.floor(i / n) + 1) * h / n) - y;
          ctx.drawImage(cover, x, y, cellW, cellH, x, y, cellW, cellH);
          if (age > 110) return;
          ctx.globalAlpha = 0.6 * (1 - age / 110);
          ctx.fillStyle = activeAccent().tint;
          ctx.fillRect(x, y, cellW, cellH);
          ctx.globalAlpha = 1;
        });
      }
      drawLoose(screen, n, cells, elapsed, (i) => !mosaic || lockedFor(i) < 0);

      if (elapsed >= sharpenMs) {
        const progress = (elapsed - sharpenMs) / SHARPEN_MS;
        // The real cover lies below: a wave from the middle opens the view on it
        ctx.globalCompositeOperation = "destination-out";
        const reach = progress * 1.6;
        const radius = Math.hypot(w, h) / 2;
        const hole = ctx.createRadialGradient(w / 2, h / 2, Math.max(0, reach - 0.6) * radius, w / 2, h / 2, Math.max(0.01, reach) * radius);
        hole.addColorStop(0, "rgba(0, 0, 0, 1)");
        hole.addColorStop(1, "rgba(0, 0, 0, 0)");
        ctx.fillStyle = hole;
        ctx.fillRect(0, 0, w, h);
        if (mosaic && !flash) {
          flash = frameEl.animate(
            [{ borderColor: activeAccent().primary, boxShadow: `0 0 16px 1px rgba(${activeAccent().rgb}, 0.6)` }, { boxShadow: `0 0 16px 1px rgba(${activeAccent().rgb}, 0)` }],
            { duration: SHARPEN_MS, easing: "ease-out" },
          );
        }
      }
      requestAnimationFrame(draw);
    };
    draw(performance.now()); // Before the first paint, so the new cover does not blink
  };

  const syncCover = (skipGather?: boolean, pace?: number) => {
    if (isHeld) return;
    const src = section.classList.contains("hidden") ? "" : art.getAttribute("src") ?? "";
    if (src === shownSrc) return; // The deck sets the same cover again on every change of a setting
    shownSrc = src;
    if (src) play(skipGather, pace);
    else stop();
  };
  const coverObserver = new MutationObserver(() => syncCover());
  coverObserver.observe(section, { attributeFilter: ["class"] });
  coverObserver.observe(art, { attributeFilter: ["src"] });
  new MutationObserver(() => boostSpin(btnResolve.disabled)).observe(btnResolve, { attributeFilter: ["disabled"] });

  return {
    hold() {
      isHeld = true;
      shownSrc = "";
      stop();
    },
    release(skipGather, pace) {
      if (!isHeld) return;
      isHeld = false;
      syncCover(skipGather, pace);
    },
  };
}
