/** Quick Trim window: cuts one Library file, as a copy or in place. */
import { invoke } from "@tauri-apps/api/core";
import { activeAccent } from "./accentTheme";
import { fitCanvas, type SharpCanvas } from "./canvas";
import { openMenu } from "./contextMenu";
import { syncCustomSelects } from "./customSelect";
import { $, setText } from "./dom";
import { friendlyError } from "./errors";
import { createAudioBlobUrl, createStreamedAudio, decodePeaks, shouldStream } from "./localAudio";
import { formatMs, formatTrimTime } from "./text";
import { applyTrimEdge, bindTimeEdit, clampEnd, clampStart, createEndWatch, cursorAt, fadeGain, fadeHandlePlaces, fadeLengths, isTrimmed, longestFade, nudgeSeconds, playFrom, setFadeValue, stepCursor } from "./trim";
import type { LibraryTrack, SpectralWave, TrackStructure } from "./types";
import { beatGrid, checkSpectral, clipText, drawBeatGrid, drawFade, drawPlayhead, drawTimeAxis, drawWave, playedEdge, snapReachSec, snapToBeat, withoutSilence, type WaveView } from "./waveform";
import { createWaveDetail, createWaveZoom, WHOLE_WAVE_BINS, ZOOM_TRACK_PX } from "./waveZoom";

interface TrimHost {
  confirmDialog(opts: { title: string; detail: string; confirmLabel?: string; cancelLabel?: string; danger?: boolean }): Promise<boolean>;
  showToast(msg: string, opts?: { type?: "error"; key?: string; actionLabel?: string; onAction?: () => void; durationMs?: number }): void;
  showUndoToast(msg: string, paths: string[]): void;
  /** Gain for an audio element, 0-1 */
  volume(): number;
  pauseOtherPlayers(): void;
  /** Beat Tools are on: the beats are drawn too. */
  isDj(): boolean;
  /** The file is going to be replaced. */
  releaseFile(path: string): void;
  /** `newStartSec` is what was cut off at the start of a file that was overwritten; null for a copy. */
  onSaved(path: string, newStartSec: number | null, lengthSec: number): Promise<void>;
  /** The window was closed with unsaved work. Without this a message with Undo is shown here. */
  onClosedWithUndo?(title: string, reopen: () => void): void;
  /** Snap to Beat of the deck, so both have one switch. Without these the window reads and writes the same setting itself. */
  isSnapOn?(): boolean;
  toggleSnap?(): void;
}
let host: TrimHost;

const modal = $<HTMLDivElement>("trim-modal");
const title = $<HTMLDivElement>("lt-title");
const sub = $<HTMLDivElement>("lt-sub");
const btnPlay = $<HTMLButtonElement>("btn-lt-play");
const iconPlay = $<SVGElement>("lt-icon-play");
const iconPause = $<SVGElement>("lt-icon-pause");
const playhead = $<HTMLSpanElement>("lt-playhead");
const fadeIn = $<HTMLSelectElement>("lt-fade-in");
const fadeOut = $<HTMLSelectElement>("lt-fade-out");
const btnLoop = $<HTMLButtonElement>("btn-lt-loop");
const btnReset = $<HTMLButtonElement>("btn-lt-reset");
const waveWrap = $<HTMLDivElement>("lt-wave-wrap");
const waveCanvas = $<HTMLCanvasElement>("lt-wave-canvas");
const handleStart = $<HTMLDivElement>("lt-handle-start");
const handleEnd = $<HTMLDivElement>("lt-handle-end");
/** The diamonds at the ends of the fades, the same as on the deck. */
const [fadeHandleIn, fadeHandleOut] = ["lt-fade-handle-in", "lt-fade-handle-out"].map((id) => {
  const el = document.createElement("div");
  el.id = id;
  el.className = "fade-handle";
  return el;
});
handleEnd.after(fadeHandleIn, fadeHandleOut);
const volumeSlider = $<HTMLInputElement>("mini-vol");
const btnMute = $<HTMLButtonElement>("btn-mini-mute");
const startLabel = $<HTMLElement>("lt-start-lbl");
const endLabel = $<HTMLElement>("lt-end-lbl");
const clipDuration = $<HTMLSpanElement>("lt-clip-duration");
const btnCopy = $<HTMLButtonElement>("btn-lt-copy");
const btnOverwrite = $<HTMLButtonElement>("btn-lt-overwrite");
/** Only there when the page has it; the S key works without it. */
const btnSnap = document.getElementById("btn-lt-snap") as HTMLButtonElement | null;
const SNAP_KEY = "phazmo_snap";
const UNDO_CLOSE_MS = 10_000;

type Handle = "start" | "end";
let openPath: string | null = null;
let audio: HTMLAudioElement | null = null;
let audioUrl: string | null = null;
let bars: number[] = [];
let spectral: SpectralWave | null = null;
let bpm: number | null = null;
let beats: number[] = [];
let isLooping = false;
let total = 0;
let start = 0;
let end = 0;
let lastHandle: Handle = "start";
let frame: number | null = null;
/** The playhead while it is dragged, and until the audio is loaded. */
let scrubSec: number | null = null;
let isScrubbing = false;
const endWatch = createEndWatch();
let loadSeq = 0;
let openItem: LibraryTrack | null = null;
let isSaving = false;
/** The work that was dropped when the window was closed, for Undo. */
let lastClosed: { item: LibraryTrack; start: number; end: number; total: number; fadeIn: number; fadeOut: number } | null = null;

const zoom = createWaveZoom({
  wrap: waveWrap,
  badge: $<HTMLSpanElement>("lt-zoom-badge"),
  track: $<HTMLDivElement>("lt-zoom-track"),
  thumb: $<HTMLDivElement>("lt-zoom-thumb"),
}, { total: () => total, redraw: () => draw() });
const detail = createWaveDetail(() => draw());

export const isTrimWindowOpen = () => !modal.classList.contains("hidden");
export const isTrimmingFile = (path: string) => openPath === path;
export const setTrimWindowVolume = (gain: number) => { if (audio) audio.volume = gain; };

function syncPlayIcon() {
  const isPlaying = audio !== null && !audio.paused;
  iconPlay.classList.toggle("hidden", isPlaying);
  iconPause.classList.toggle("hidden", !isPlaying);
}

export function pauseTrimWindow() {
  audio?.pause();
  syncPlayIcon();
}

/** An empty `src` would be loaded as the address of the page. */
function unload(el: HTMLAudioElement) {
  el.pause();
  el.removeAttribute("src");
  el.load();
}

function stopAudio() {
  if (frame !== null) { cancelAnimationFrame(frame); frame = null; }
  if (audio) { unload(audio); audio = null; }
  if (audioUrl) { URL.revokeObjectURL(audioUrl); audioUrl = null; }
  scrubSec = null;
  syncPlayIcon();
}

/** Anything that a save would change in the file. */
const hasChanges = () => isTrimmed(start, end, total) || Number(fadeIn.value) > 0 || Number(fadeOut.value) > 0;

function syncSaveButtons() {
  // Saving an unchanged file would only encode it again
  btnCopy.disabled = btnOverwrite.disabled = isSaving || !hasChanges();
}

/** Closes without a word, for a file that is saved, gone or changed by something else. */
export function closeTrimWindow() {
  stopAudio();
  zoom.reset();
  detail.clear();
  openPath = null;
  openItem = null;
  modal.classList.add("hidden");
}

/** Escape and ×: unsaved work can be brought back with Undo. */
export function requestCloseTrimWindow() {
  const item = openItem;
  const dropped = item && isTrimWindowOpen() && !isSaving && hasChanges()
    ? { item, start, end, total, fadeIn: Number(fadeIn.value), fadeOut: Number(fadeOut.value) }
    : null;
  closeTrimWindow();
  if (!dropped) return;
  lastClosed = dropped;
  // The message of an older close must not bring back the newer one
  const reopen = () => { if (lastClosed === dropped) reopenLastClosed(); };
  if (host.onClosedWithUndo) host.onClosedWithUndo(dropped.item.title, reopen);
  else host.showToast("Trim closed without saving", { key: "trim-closed", actionLabel: "Undo", onAction: reopen, durationMs: UNDO_CLOSE_MS });
}

/** Opens the last closed work again; false when there is none, or when other unsaved work is open. */
export function reopenLastClosed(): boolean {
  const work = lastClosed;
  if (!work || (isTrimWindowOpen() && hasChanges())) return false;
  lastClosed = null;
  // Sets everything up to the loading of the audio before it returns
  openTrimWindow(work.item);
  total = work.total;
  start = work.start;
  end = work.end;
  setFadeValue(fadeIn, work.fadeIn);
  setFadeValue(fadeOut, work.fadeOut);
  syncCustomSelects();
  syncSaveButtons();
  draw();
  return true;
}

const isSnapOn = () => (host.isSnapOn ? host.isSnapOn() : localStorage.getItem(SNAP_KEY) === "1");

function syncSnapButton() {
  if (!btnSnap) return;
  const isOn = isSnapOn();
  btnSnap.classList.toggle("hidden", !host.isDj());
  btnSnap.classList.toggle("active", isOn);
  btnSnap.setAttribute("aria-pressed", String(isOn));
}

function toggleSnap() {
  if (host.toggleSnap) host.toggleSnap();
  else {
    const isOn = !isSnapOn();
    localStorage.setItem(SNAP_KEY, isOn ? "1" : "0");
    host.showToast(`Snap to Beat is ${isOn ? "on" : "off"}`, { key: "snap" });
  }
  syncSnapButton();
}

/** The nearest beat, when Snap to Beat is on and the beats are known. `reachSec`: how near it has to be. */
const snapSec = (sec: number, reachSec?: number) => (host.isDj() && isSnapOn() ? Math.min(snapToBeat(beats, sec, reachSec), total) : sec);
/** Under the pointer only a beat close to it counts. */
const snapPointed = (sec: number) => {
  const view = zoom.view();
  return snapSec(sec, snapReachSec(view.end - view.start, waveWrap.clientWidth));
};

const cursorSec = () => scrubSec ?? audio?.currentTime ?? start;

function placeCursor(sec: number) {
  if (audio) audio.currentTime = sec;
  else scrubSec = sec;
}

const shownFades = () => fadeLengths(start, end, Number(fadeIn.value), Number(fadeOut.value));

const NO_BARS = Array<number>(120).fill(32);
/** The picture without the playhead, once with all bars played and once with none, so a playing song only copies them. */
const playedLayer = document.createElement("canvas").getContext("2d")!;
const restLayer = document.createElement("canvas").getContext("2d")!;
let layersOf: readonly unknown[] = [];

function syncLayers({ w, h, dpr }: SharpCanvas, view: WaveView) {
  const grid = host.isDj() ? beats : null;
  const fine = detail.pick(openPath, spectral, view, w / dpr);
  const wanted = [w, h, dpr, view.start, view.end, view.total, start, end, bars, spectral, fine, grid, fadeIn.value, fadeOut.value, activeAccent().primary];
  if (wanted.every((value, i) => value === layersOf[i])) return;
  layersOf = wanted;
  const xOf = (sec: number) => ((sec - view.start) / (view.end - view.start)) * w;
  const fades = shownFades();
  for (const [ctx, now] of [[playedLayer, Infinity], [restLayer, -Infinity]] as const) {
    Object.assign(ctx.canvas, { width: w, height: h }); // also clears it
    const layer = { ctx, w, h, dpr };
    drawWave(layer, { bars: bars.length > 0 ? bars : NO_BARS, spectral, detail: fine }, view, { start, end, now });
    if (grid) drawBeatGrid(layer, grid, view);
    drawTimeAxis(layer, view, zoom.isZoomed() ? ZOOM_TRACK_PX : 0);
    if (fades.fadeIn) drawFade(layer, xOf(start), xOf(start + fades.fadeIn), true);
    if (fades.fadeOut) drawFade(layer, xOf(end - fades.fadeOut), xOf(end), false);
  }
}

function draw() {
  syncSaveButtons();
  const canvas = fitCanvas(waveCanvas, waveWrap);
  if (!canvas) return;
  const { ctx, w, h } = canvas;
  ctx.clearRect(0, 0, w, h);
  const now = cursorSec();
  const dur = Math.max(0.1, total);
  const view = zoom.view();
  const placeOf = (sec: number) => (sec - view.start) / (view.end - view.start);
  syncLayers(canvas, view);
  zoom.syncParts();
  const edge = playedEdge(canvas, spectral !== null, now, view);
  if (edge > 0) ctx.drawImage(playedLayer.canvas, 0, 0, edge, h, 0, 0, edge, h);
  if (edge < w) ctx.drawImage(restLayer.canvas, edge, 0, w - edge, h, edge, 0, w - edge, h);
  if (now >= view.start && now <= view.end) drawPlayhead(canvas, placeOf(now) * w);

  for (const [handle, sec] of [[handleStart, start], [handleEnd, end]] as const) {
    const place = placeOf(sec);
    handle.classList.toggle("hidden", place < -0.01 || place > 1.01);
    handle.style.left = `${Math.max(0, Math.min(1, place)) * 100}%`;
  }
  const cssW = w / canvas.dpr;
  const fades = shownFades();
  const [xIn, xOut] = [placeOf(start + fades.fadeIn) * cssW, placeOf(end - fades.fadeOut) * cssW];
  const [leftIn, leftOut] = fadeHandlePlaces(xIn, xOut, cssW);
  for (const [el, x, length, left] of [[fadeHandleIn, xIn, fades.fadeIn, leftIn], [fadeHandleOut, xOut, fades.fadeOut, leftOut]] as const) {
    el.classList.toggle("hidden", x < -1 || x > cssW + 1);
    el.classList.toggle("is-set", length > 0);
    el.style.left = `${left}px`;
  }
  const trimmed = isTrimmed(start, end, dur);
  const precise = zoom.isZoomed() || trimmed;
  // Do not remove the input of a time that is being typed
  if (!startLabel.querySelector("input")) setText(startLabel, formatTrimTime(start, precise));
  if (!endLabel.querySelector("input")) setText(endLabel, formatTrimTime(end, precise));
  setText(playhead, formatTrimTime(now, precise));
  playhead.style.minWidth = `${formatMs(total).length}ch`;
  setText(clipDuration, clipText(Math.max(0, end - start), bpm));
  clipDuration.classList.toggle("hidden", !trimmed);
  btnReset.classList.toggle("is-off", !trimmed && !zoom.isZoomed() && fadeIn.value === "0" && fadeOut.value === "0");
}

/** Loudness at the current place, with the fades. */
const volumeNow = () =>
  host.volume() * (audio ? fadeGain(audio.currentTime, start, end, Number(fadeIn.value), Number(fadeOut.value)) : 1);

function toggleLoop() {
  isLooping = !isLooping;
  btnLoop.classList.toggle("active", isLooping);
  btnLoop.setAttribute("aria-pressed", String(isLooping));
}

function moveHandle(which: Handle, sec: number) {
  lastHandle = which;
  if (which === "start") {
    start = clampStart(sec, end);
    if (audio) audio.currentTime = start;
    else scrubSec = null;
  } else {
    end = clampEnd(sec, start, total);
    // The last second before the new end can be heard at once
    if (cursorSec() > end) placeCursor(Math.max(start, end - 1));
  }
  draw();
}

/** Sets START or END at `sec`; `refusal` says why when no clip would be left. */
function setEdge(which: Handle, sec: number, refusal = `Click the waveform where the clip should ${which} first`): boolean {
  const next = applyTrimEdge({ start, end }, which, sec, total, cursorSec());
  if (!next) {
    host.showToast(refusal);
    return false;
  }
  lastHandle = which;
  ({ start, end } = next);
  if (next.cursor !== null) placeCursor(next.cursor);
  endWatch.reset();
  draw();
  return true;
}

/** Set Start and Set End at the playhead. */
const setEdgeAtCursor = (which: Handle) => setEdge(which, snapSec(cursorSec()));

const setTypedEdge = (which: Handle, sec: number) =>
  setEdge(which, sec, which === "start" ? "START has to be before the end of the file" : "END has to be after the start of the file");

function followPlayback() {
  if (frame !== null) cancelAnimationFrame(frame);
  const tick = () => {
    frame = null;
    if (!audio || audio.paused) return;
    // Near the end of the file `ended` may come before the next frame. While it seeks, `seeking` has not told the new place yet
    if (!audio.seeking && endWatch.isReached(audio.currentTime, end)) {
      if (!isLooping) audio.pause();
      audio.currentTime = start;
    }
    if (!isScrubbing) zoom.follow(audio.currentTime);
    audio.volume = volumeNow();
    if (audio.paused) syncPlayIcon();
    else frame = requestAnimationFrame(tick);
    draw();
  };
  frame = requestAnimationFrame(tick);
}

export async function openTrimWindow(item: LibraryTrack) {
  const mySeq = ++loadSeq;
  const isStale = () => mySeq !== loadSeq || openPath !== item.path;
  stopAudio();
  openPath = item.path;
  openItem = item;
  title.textContent = item.title;
  sub.textContent = item.filename;
  fadeIn.value = "0";
  fadeOut.value = "0";
  syncCustomSelects();
  total = Math.max(1, item.durationSec || 1);
  start = 0;
  end = total;
  zoom.reset();
  lastHandle = "start";
  bars = [];
  spectral = null;
  bpm = item.bpm ?? null;
  beats = [];
  syncSaveButtons();
  syncSnapButton();
  modal.classList.remove("hidden");
  requestAnimationFrame(draw);

  try {
    let buf: ArrayBuffer | null = null;
    const readBuf = async () => (buf ??= await invoke<ArrayBuffer>("read_local_audio", { path: item.path }));
    const load = async (streamed: boolean): Promise<HTMLAudioElement | null> => {
      const blobUrl = streamed ? null : createAudioBlobUrl(await readBuf(), item.ext);
      const el = blobUrl ? new Audio(blobUrl) : createStreamedAudio(item);
      el.volume = host.volume();
      try {
        await new Promise<void>((res, rej) => {
          el.onloadedmetadata = () => res();
          el.onerror = () => rej(new Error("Audio load failed"));
        });
      } catch (e) {
        if (blobUrl) URL.revokeObjectURL(blobUrl);
        throw e;
      }
      if (isStale()) {
        unload(el);
        if (blobUrl) URL.revokeObjectURL(blobUrl);
        return null;
      }
      audioUrl = blobUrl;
      audio = el;
      el.addEventListener("seeking", () => { if (audio === el) endWatch.place(el.currentTime, end); });
      el.addEventListener("ended", () => {
        if (audio !== el) return;
        el.currentTime = start;
        if (isLooping) el.play().then(followPlayback).catch(() => {});
        else { syncPlayIcon(); draw(); }
      });
      return el;
    };
    const opened = shouldStream(item) ? await load(true).catch(() => load(false)) : await load(false);
    if (!opened) return;
    if (!audioUrl) {
      // The file changed under a running stream: continue from a Blob at the same position
      opened.onerror = async () => {
        if (audio !== opened) return;
        const sec = opened.currentTime;
        const wasPlaying = !opened.paused;
        try {
          const el = await load(false);
          if (!el) return;
          el.currentTime = sec;
          if (wasPlaying) { await el.play(); followPlayback(); }
        } catch (err) {
          if (!isStale()) host.showToast(`Trim load failed: ${friendlyError(err).text}`, { type: "error" });
        }
      };
    }
    if (opened.duration && Number.isFinite(opened.duration)) {
      const wasFull = !isTrimmed(0, end, total);
      total = opened.duration;
      end = wasFull ? total : Math.min(end, total);
    }
    // The playhead may have been placed before the audio was there
    if (scrubSec !== null) {
      opened.currentTime = cursorAt(scrubSec, total);
      if (!isScrubbing) scrubSec = null;
    }
    draw();

    invoke<SpectralWave>("compute_spectral_waveform", { path: item.path, bins: WHOLE_WAVE_BINS })
      .then((wave) => {
        if (isStale()) return;
        spectral = checkSpectral(wave);
        draw();
      })
      .catch(() => {}); // the plain bars stay
    if (host.isDj()) {
      invoke<TrackStructure>("analyze_track_structure", { path: item.path })
        .then((structure) => {
          if (isStale() || !structure) return;
          bpm = structure.bpm || bpm;
          beats = beatGrid(structure.beatTimesSec ?? [], structure.bpm, structure.firstBeatSec, total);
          draw();
        })
        .catch(() => {}); // only the lines are missing then
    }
    let peaks = await invoke<number[]>("compute_waveform_peaks", { path: item.path, trackId: null }).catch(() => []);
    if (isStale()) return;
    if (peaks.length === 0) peaks = await decodePeaks((await readBuf()).slice(0), 140);
    if (isStale()) return;
    bars = peaks;
    draw();
  } catch (err) {
    if (mySeq === loadSeq) host.showToast(`Trim load failed: ${friendlyError(err).text}`, { type: "error" });
  }
}

const VOLUME_STEP = 0.05;
function changeVolume(step: number) {
  volumeSlider.value = String(Number(volumeSlider.value) + step);
  volumeSlider.dispatchEvent(new Event("input"));
}

/** Space, arrows, M, L, I and O belong to this window while it is open. */
export function handleTrimWindowKey(e: KeyboardEvent) {
  if (isAsking) return;
  const nudge = nudgeSeconds(e);
  const key = e.key.toLowerCase();
  const isPlain = !e.ctrlKey && !e.metaKey && !e.altKey;
  if (e.code === "Space") {
    btnPlay.click();
  } else if (nudge !== null) {
    moveHandle(lastHandle, (lastHandle === "start" ? start : end) + nudge);
  } else if (key === "s" && isPlain && host.isDj()) {
    toggleSnap();
  } else if (key === "l" && isPlain) {
    toggleLoop();
  } else if ((key === "arrowup" || key === "arrowdown") && isPlain) {
    changeVolume(key === "arrowup" ? VOLUME_STEP : -VOLUME_STEP);
  } else if (key === "m" && isPlain) {
    btnMute.click();
  } else if (audio && (key === "arrowleft" || key === "arrowright")) {
    const step = (e.shiftKey ? 10 : 2) * (key === "arrowleft" ? -1 : 1);
    audio.currentTime = stepCursor(audio.currentTime, step, start, end, total);
    draw();
  } else if ((key === "i" || key === "o") && isPlain) {
    setEdgeAtCursor(key === "i" ? "start" : "end");
  } else return;
  e.preventDefault();
}

/** The question about the original file is open. */
let isAsking = false;

async function save(overwrite: boolean) {
  const path = openPath;
  if (!path || isSaving || !hasChanges()) return;
  if (overwrite) host.releaseFile(path);
  const cut = { start, length: end - start };
  stopAudio();
  isSaving = true;
  syncSaveButtons();
  const pressed = overwrite ? btnOverwrite : btnCopy;
  const label = pressed.textContent;
  pressed.textContent = "Trimming…";
  try {
    await invoke<string>("trim_local_file", {
      path,
      startSec: start,
      endSec: end,
      fadeInSec: Number(fadeIn.value) || null,
      fadeOutSec: Number(fadeOut.value) || null,
      overwrite,
    });
    // The points of a dropped trim do not fit the new file
    if (overwrite && lastClosed?.item.path === path) lastClosed = null;
    if (openPath === path) closeTrimWindow(); // it may show another file by now
    if (overwrite) host.showUndoToast("Trimmed & overwritten", [path]);
    else host.showToast("Saved trimmed copy");
    await host.onSaved(path, overwrite ? cut.start : null, cut.length);
  } catch (err) {
    host.showToast(`Trim failed: ${friendlyError(err).text}`, { type: "error" });
  } finally {
    isSaving = false;
    syncSaveButtons();
    pressed.textContent = label;
  }
}

/** The copy is the safe way, so only this one asks first. */
async function overwriteOriginal() {
  const path = openPath;
  if (!path || isAsking || !hasChanges()) return;
  pauseTrimWindow();
  isAsking = true;
  const isSure = await host.confirmDialog({
    title: "Replace the original file?",
    detail: "The old version goes to the Recycle Bin. Save Copy keeps both.",
    confirmLabel: "Replace",
    cancelLabel: "Keep it",
    danger: true,
  });
  isAsking = false;
  if (isSure && openPath === path) await save(true);
}

/** The time under a place on the screen. */
function secAt(clientX: number): number {
  const rect = waveWrap.getBoundingClientRect();
  const view = zoom.view();
  return view.start + Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width))) * (view.end - view.start);
}

/** Follows the pointer from pointerdown to its release. */
function trackPointer(el: HTMLElement, e: PointerEvent, onMove: (sec: number, ev: PointerEvent) => void, onEnd?: () => void) {
  el.setPointerCapture(e.pointerId);
  const move = (ev: PointerEvent) => onMove(secAt(ev.clientX), ev);
  const stop = new AbortController();
  const finish = () => { stop.abort(); onEnd?.(); };
  el.addEventListener("pointermove", move, stop);
  el.addEventListener("pointerup", finish, stop);
  el.addEventListener("pointercancel", finish, stop);
  return move;
}

function bindFadeHandle(handle: HTMLElement, select: HTMLSelectElement, isIn: boolean) {
  handle.addEventListener("dblclick", (e) => e.stopPropagation());
  handle.addEventListener("pointerdown", (e) => {
    e.stopPropagation();
    if (e.button !== 0) return;
    handle.classList.add("is-dragging");
    const fades = shownFades();
    // The other fade keeps its length, and this one may take the rest of the clip
    const longest = longestFade(start, end, isIn ? fades.fadeOut : fades.fadeIn);
    const edgeSec = isIn ? start + fades.fadeIn : end - fades.fadeOut;
    const { left, width } = waveWrap.getBoundingClientRect();
    const view = zoom.view();
    // The diamond stands beside the end of its fade, so the distance counts and not the place
    const grabbedSec = view.start + ((e.clientX - left) / Math.max(1, width)) * (view.end - view.start);
    trackPointer(handle, e, (sec) => {
      const at = edgeSec + sec - grabbedSec;
      setFadeValue(select, Math.max(0, Math.min(longest, isIn ? at - start : end - at)));
      syncCustomSelects();
      draw();
    }, () => handle.classList.remove("is-dragging"));
  });
}

export function bindTrimWindow(h: TrimHost) {
  host = h;
  $<HTMLButtonElement>("btn-lt-close").addEventListener("click", requestCloseTrimWindow);
  // A click beside the window, also the end of a drag that left it, must not drop unsaved work
  modal.addEventListener("click", (e) => { if (e.target === modal && !hasChanges()) closeTrimWindow(); });
  btnSnap?.addEventListener("click", toggleSnap);
  // The window opens a bit smaller, so the picture gets its real size at the end
  modal.addEventListener("transitionend", (e) => { if (e.target === modal.firstElementChild) draw(); });
  btnPlay.addEventListener("click", async () => {
    if (!audio) return;
    if (audio.paused) {
      host.pauseOtherPlayers();
      const from = playFrom(audio.currentTime, start, end, total);
      if (from !== audio.currentTime) audio.currentTime = from;
      endWatch.place(from, end);
      audio.volume = volumeNow();
      await audio.play();
      syncPlayIcon();
      zoom.startFollowing();
      followPlayback();
    } else {
      pauseTrimWindow();
      draw();
    }
  });
  $<HTMLButtonElement>("btn-lt-silence").addEventListener("click", () => {
    if (bars.length === 0 || total <= 0) return;
    const loud = withoutSilence(bars, total);
    if (!loud) { host.showToast("No silence detected"); return; }
    if (loud.start < 0.5 && total - loud.end < 0.5) { host.showToast("Track has no leading or trailing silence"); return; }
    const [before, seq] = [{ start, end }, loadSeq];
    ({ start, end } = loud);
    placeCursor(start);
    draw();
    host.showToast("Silence trimmed", {
      key: "trim-silence",
      actionLabel: "Undo",
      onAction: () => {
        if (seq !== loadSeq || openPath === null) return;
        ({ start, end } = before);
        draw();
      },
    });
  });
  btnReset.addEventListener("click", () => {
    start = 0;
    end = total;
    fadeIn.value = "0";
    fadeOut.value = "0";
    syncCustomSelects();
    if (audio) audio.currentTime = 0;
    else scrubSec = null;
    zoom.animateTo(1, total / 2);
    draw();
  });
  btnLoop.addEventListener("click", toggleLoop);
  for (const el of [fadeIn, fadeOut]) el.addEventListener("change", draw);
  bindTimeEdit(startLabel, { get: () => (total > 0 ? start : null), set: (sec) => setTypedEdge("start", sec), redraw: draw });
  bindTimeEdit(endLabel, { get: () => (total > 0 ? end : null), set: (sec) => setTypedEdge("end", sec), redraw: draw });
  $<HTMLButtonElement>("btn-lt-set-start").addEventListener("click", () => setEdgeAtCursor("start"));
  $<HTMLButtonElement>("btn-lt-set-end").addEventListener("click", () => setEdgeAtCursor("end"));
  waveWrap.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    const path = openPath;
    const sec = secAt(e.clientX);
    const item = (label: string, which: Handle) => ({
      label: `${label} · ${formatTrimTime(sec, true)}`,
      run: () => { if (openPath === path) setEdge(which, snapPointed(sec)); },
    });
    openMenu(e, [item("Set Start Here", "start"), item("Set End Here", "end")]);
  });
  for (const [el, which] of [[handleStart, "start"], [handleEnd, "end"]] as const) {
    el.addEventListener("pointerdown", (e) => {
      e.stopPropagation();
      // Alt holds Snap to Beat off for as long as it is down
      trackPointer(el, e, (sec, ev) => moveHandle(which, ev.altKey ? sec : snapPointed(sec)));
    });
  }
  bindFadeHandle(fadeHandleIn, fadeIn, true);
  bindFadeHandle(fadeHandleOut, fadeOut, false);
  waveWrap.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || total <= 0) return;
    isScrubbing = true;
    waveWrap.classList.add("is-scrubbing");
    trackPointer(waveWrap, e, (sec) => {
      scrubSec = cursorAt(sec, total);
      if (audio) audio.currentTime = scrubSec;
      draw();
    }, () => {
      isScrubbing = false;
      if (audio) scrubSec = null;
      waveWrap.classList.remove("is-scrubbing");
      draw();
    })(e);
  });
  btnCopy.addEventListener("click", () => save(false));
  btnOverwrite.addEventListener("click", overwriteOriginal);
}
