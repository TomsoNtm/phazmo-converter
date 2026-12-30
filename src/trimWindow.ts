/** Quick Trim window: cuts one Library file, as a copy or in place. */
import { invoke } from "@tauri-apps/api/core";
import { fitCanvas, type SharpCanvas } from "./canvas";
import { syncCustomSelects } from "./customSelect";
import { $, setText } from "./dom";
import { friendlyError } from "./errors";
import { createAudioBlobUrl, createStreamedAudio, decodePeaks, PLAY_AGAIN_SEC, shouldStream } from "./localAudio";
import { formatTrimTime } from "./text";
import { bindTimeEdit, clampEnd, clampStart, fadeGain, fadeLengths, isTrimmed, nudgeSeconds } from "./trim";
import type { LibraryTrack, SpectralWave, TrackStructure } from "./types";
import { beatGrid, checkSpectral, clipText, drawBeatGrid, drawFade, drawPlayhead, drawTimeAxis, drawWave, playedEdge, withoutSilence } from "./waveform";

interface TrimHost {
  showToast(msg: string, opts?: { type?: "error" }): void;
  showUndoToast(msg: string, paths: string[]): void;
  /** Gain for an audio element, 0-1 */
  volume(): number;
  pauseOtherPlayers(): void;
  /** DJ Tools are on: the beats are drawn too. */
  isDj(): boolean;
  /** The file is going to be replaced. */
  releaseFile(path: string): void;
  /** `newStartSec` is what was cut off at the start of a file that was overwritten; null for a copy. */
  onSaved(path: string, newStartSec: number | null, lengthSec: number): Promise<void>;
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
const startLabel = $<HTMLElement>("lt-start-lbl");
const endLabel = $<HTMLElement>("lt-end-lbl");
const clipDuration = $<HTMLSpanElement>("lt-clip-duration");
const btnCopy = $<HTMLButtonElement>("btn-lt-copy");
const btnOverwrite = $<HTMLButtonElement>("btn-lt-overwrite");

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
let scrubSec: number | null = null;
let loadSeq = 0;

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
  syncPlayIcon();
}

export function closeTrimWindow() {
  stopAudio();
  openPath = null;
  modal.classList.add("hidden");
}

const NO_BARS = Array<number>(120).fill(32);
/** The picture without the playhead, once with all bars played and once with none, so a playing song only copies them. */
const playedLayer = document.createElement("canvas").getContext("2d")!;
const restLayer = document.createElement("canvas").getContext("2d")!;
let layersOf: readonly unknown[] = [];

function syncLayers({ w, h, dpr }: SharpCanvas, dur: number) {
  const grid = host.isDj() ? beats : null;
  const wanted = [w, h, dpr, dur, start, end, bars, spectral, grid, fadeIn.value, fadeOut.value];
  if (wanted.every((value, i) => value === layersOf[i])) return;
  layersOf = wanted;
  const view = { start: 0, end: dur, total: dur };
  const fades = fadeLengths(start, end, Number(fadeIn.value), Number(fadeOut.value));
  for (const [ctx, now] of [[playedLayer, dur], [restLayer, -1]] as const) {
    Object.assign(ctx.canvas, { width: w, height: h }); // also clears it
    const layer = { ctx, w, h, dpr };
    drawWave(layer, { bars: bars.length > 0 ? bars : NO_BARS, spectral }, view, { start, end, now });
    if (grid) drawBeatGrid(layer, grid, view);
    drawTimeAxis(layer, view);
    if (fades.fadeIn) drawFade(layer, (start / dur) * w, ((start + fades.fadeIn) / dur) * w, true);
    if (fades.fadeOut) drawFade(layer, ((end - fades.fadeOut) / dur) * w, (end / dur) * w, false);
  }
}

function draw() {
  const canvas = fitCanvas(waveCanvas, waveWrap);
  if (!canvas) return;
  const { ctx, w, h } = canvas;
  ctx.clearRect(0, 0, w, h);
  const now = scrubSec ?? audio?.currentTime ?? start;
  const dur = Math.max(0.1, total);
  syncLayers(canvas, dur);
  const edge = playedEdge(canvas, spectral !== null, now, dur);
  if (edge > 0) ctx.drawImage(playedLayer.canvas, 0, 0, edge, h, 0, 0, edge, h);
  if (edge < w) ctx.drawImage(restLayer.canvas, edge, 0, w - edge, h, edge, 0, w - edge, h);
  drawPlayhead(canvas, (now / dur) * w);

  handleStart.style.left = `${(start / dur) * 100}%`;
  handleEnd.style.left = `${(end / dur) * 100}%`;
  // Do not remove the input of a time that is being typed
  if (!startLabel.querySelector("input")) setText(startLabel, formatTrimTime(start, true));
  if (!endLabel.querySelector("input")) setText(endLabel, formatTrimTime(end, true));
  setText(playhead, formatTrimTime(now, true));
  setText(clipDuration, clipText(Math.max(0, end - start), bpm));
  const trimmed = isTrimmed(start, end, dur);
  clipDuration.classList.toggle("hidden", !trimmed);
  btnReset.classList.toggle("is-off", !trimmed && fadeIn.value === "0" && fadeOut.value === "0");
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
  } else {
    end = clampEnd(sec, start, total);
  }
  draw();
}

function followPlayback() {
  if (frame !== null) cancelAnimationFrame(frame);
  const tick = () => {
    frame = null;
    if (!audio || audio.paused) return;
    // Near the end of the file `ended` may come before the next frame
    if (audio.currentTime >= end && isLooping) audio.currentTime = start;
    audio.volume = volumeNow();
    if (audio.currentTime >= end) {
      audio.pause();
      audio.currentTime = start;
      syncPlayIcon();
    } else frame = requestAnimationFrame(tick);
    draw();
  };
  frame = requestAnimationFrame(tick);
}

export async function openTrimWindow(item: LibraryTrack) {
  const mySeq = ++loadSeq;
  const isStale = () => mySeq !== loadSeq || openPath !== item.path;
  stopAudio();
  openPath = item.path;
  title.textContent = item.title;
  sub.textContent = item.filename;
  fadeIn.value = "0";
  fadeOut.value = "0";
  syncCustomSelects();
  total = Math.max(1, item.durationSec || 1);
  start = 0;
  end = total;
  lastHandle = "start";
  bars = [];
  spectral = null;
  bpm = item.bpm ?? null;
  beats = [];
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
          if (!isStale()) host.showToast(`Trim load failed: ${err}`);
        }
      };
    }
    if (opened.duration && Number.isFinite(opened.duration)) {
      const wasFull = !isTrimmed(0, end, total);
      total = opened.duration;
      end = wasFull ? total : Math.min(end, total);
    }
    draw();

    invoke<SpectralWave>("compute_spectral_waveform", { path: item.path, bins: 2000 })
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
    if (mySeq === loadSeq) host.showToast(`Trim load failed: ${err}`);
  }
}

/** Space, arrows, I and O belong to this window while it is open. */
export function handleTrimWindowKey(e: KeyboardEvent) {
  const nudge = nudgeSeconds(e);
  const key = e.key.toLowerCase();
  if (e.code === "Space") {
    btnPlay.click();
  } else if (nudge !== null) {
    moveHandle(lastHandle, (lastHandle === "start" ? start : end) + nudge);
  } else if (key === "l" && !e.ctrlKey && !e.metaKey && !e.altKey) {
    toggleLoop();
  } else if (!audio) {
    return;
  } else if (key === "arrowleft" || key === "arrowright") {
    const step = e.shiftKey ? 10 : 2;
    audio.currentTime = key === "arrowleft" ? Math.max(start, audio.currentTime - step) : Math.min(end, audio.currentTime + step);
    draw();
  } else if ((key === "i" || key === "o") && total > 0) {
    moveHandle(key === "i" ? "start" : "end", audio.currentTime);
    host.showToast(key === "i" ? `START set to ${formatTrimTime(start, true)}` : `END set to ${formatTrimTime(end, true)}`);
  } else return;
  e.preventDefault();
}

async function save(overwrite: boolean) {
  const path = openPath;
  if (!path) return;
  if (overwrite) host.releaseFile(path);
  const cut = { start, length: end - start };
  stopAudio();
  btnCopy.disabled = btnOverwrite.disabled = true;
  btnOverwrite.textContent = "TRIMMING…";
  try {
    await invoke<string>("trim_local_file", {
      path,
      startSec: start,
      endSec: end,
      fadeInSec: Number(fadeIn.value) || null,
      fadeOutSec: Number(fadeOut.value) || null,
      overwrite,
    });
    if (openPath === path) closeTrimWindow(); // it may show another file by now
    if (overwrite) host.showUndoToast("Trimmed & overwritten", [path]);
    else host.showToast("Saved trimmed copy");
    await host.onSaved(path, overwrite ? cut.start : null, cut.length);
  } catch (err) {
    host.showToast(`Trim failed: ${friendlyError(err).text}`, { type: "error" });
  } finally {
    btnCopy.disabled = btnOverwrite.disabled = false;
    btnOverwrite.textContent = "OVERWRITE FILE";
  }
}

/** Follows the pointer from pointerdown to its release. */
function trackPointer(el: HTMLElement, e: PointerEvent, onMove: (sec: number) => void, onEnd?: () => void) {
  el.setPointerCapture(e.pointerId);
  const move = (ev: PointerEvent) => {
    const rect = waveWrap.getBoundingClientRect();
    onMove(Math.max(0, Math.min(1, (ev.clientX - rect.left) / Math.max(1, rect.width))) * total);
  };
  const stop = new AbortController();
  const finish = () => { stop.abort(); onEnd?.(); };
  el.addEventListener("pointermove", move, stop);
  el.addEventListener("pointerup", finish, stop);
  el.addEventListener("pointercancel", finish, stop);
  return move;
}

export function bindTrimWindow(h: TrimHost) {
  host = h;
  $<HTMLButtonElement>("btn-lt-close").addEventListener("click", closeTrimWindow);
  $<HTMLButtonElement>("btn-lt-cancel").addEventListener("click", closeTrimWindow);
  modal.addEventListener("click", (e) => { if (e.target === modal) closeTrimWindow(); });
  // The window opens a bit smaller, so the picture gets its real size at the end
  modal.addEventListener("transitionend", (e) => { if (e.target === modal.firstElementChild) draw(); });
  btnPlay.addEventListener("click", async () => {
    if (!audio) return;
    if (audio.paused) {
      host.pauseOtherPlayers();
      if (audio.currentTime < start || audio.currentTime >= end - PLAY_AGAIN_SEC) audio.currentTime = start;
      audio.volume = volumeNow();
      await audio.play();
      syncPlayIcon();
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
    ({ start, end } = loud);
    if (audio) audio.currentTime = start;
    draw();
  });
  btnReset.addEventListener("click", () => {
    start = 0;
    end = total;
    fadeIn.value = "0";
    fadeOut.value = "0";
    syncCustomSelects();
    if (audio) audio.currentTime = 0;
    draw();
  });
  btnLoop.addEventListener("click", toggleLoop);
  for (const el of [fadeIn, fadeOut]) el.addEventListener("change", draw);
  bindTimeEdit(startLabel, { get: () => (total > 0 ? start : null), set: (sec) => moveHandle("start", sec), redraw: draw });
  bindTimeEdit(endLabel, { get: () => (total > 0 ? end : null), set: (sec) => moveHandle("end", sec), redraw: draw });
  for (const [el, which] of [[handleStart, "start"], [handleEnd, "end"]] as const) {
    el.addEventListener("pointerdown", (e) => {
      e.stopPropagation();
      trackPointer(el, e, (sec) => moveHandle(which, sec));
    });
  }
  waveWrap.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || total <= 0) return;
    waveWrap.classList.add("is-scrubbing");
    trackPointer(waveWrap, e, (sec) => {
      scrubSec = sec;
      if (audio) audio.currentTime = sec;
      draw();
    }, () => {
      scrubSec = null;
      waveWrap.classList.remove("is-scrubbing");
      draw();
    })(e);
  });
  btnCopy.addEventListener("click", () => save(false));
  btnOverwrite.addEventListener("click", () => save(true));
}
