/** Zooming into a waveform, shared by the deck and the Quick Trim window: the wheel, the bar that moves the view, and the finer picture up close. */
import { invoke } from "@tauri-apps/api/core";
import { setText } from "./dom";
import type { SpectralWave } from "./types";
import { centerFromThumb, clampCenter, clampZoom, isZoomSettled, sliceFor, stepZoom, waveView, wheelZoom, zoomThumb, type WaveSlice, type WaveView } from "./waveform";

/** Height of the bar that moves a zoomed view; the times stand over it. */
export const ZOOM_TRACK_PX = 9;
/** Bins of a whole recording; the engine allows no more. Closer views load their own part, see `createWaveDetail`. */
export const WHOLE_WAVE_BINS = 12000;

const FRAME_MS = 1000 / 60;
/** The playhead stands near the left edge of a new page. */
const PAGE_LEAD = 0.45;
/** After a longer break, like a hidden window, the animation goes on from where it was. */
const MAX_STEP_MS = 100;

interface ZoomParts { wrap: HTMLElement; badge: HTMLElement; track: HTMLElement; thumb: HTMLElement }
interface ZoomHost {
  total(): number;
  redraw(): void;
  onPanStart?(): void;
}

export function createWaveZoom({ wrap, badge, track, thumb }: ZoomParts, host: ZoomHost) {
  let zoom = 1, targetZoom = 1;
  let center = 0, targetCenter = 0;
  let frame: number | null = null;
  let shown: WaveView | null = null;

  const view = () => waveView(host.total(), zoom, center);
  const isZoomed = () => zoom > 1.05;
  const stop = () => { if (frame !== null) cancelAnimationFrame(frame); frame = null; };
  /** Off after the view was moved by hand, until the next Play. */
  let isFollowing = false;
  let wasInView = false;

  /** Call at Play: the view goes along with the playhead. */
  function startFollowing() {
    isFollowing = wasInView = true;
  }

  /** Call for every frame of the playback: turns the page when the playhead leaves a zoomed view. */
  function follow(sec: number) {
    if (!isFollowing || !isZoomed()) return;
    const { start, end } = view();
    const isInView = sec >= start && sec <= end;
    // Zooming in on another place is no reason to go back
    if (isInView || !wasInView || frame !== null) {
      wasInView = isInView;
      return;
    }
    center = targetCenter = clampCenter(sec + (end - start) * PAGE_LEAD, zoom, host.total());
    host.redraw();
  }

  function animateTo(newZoom: number, newCenter: number) {
    const total = host.total();
    if (total <= 0) return;
    targetZoom = clampZoom(newZoom, total);
    targetCenter = clampCenter(newCenter, targetZoom, total);
    if (frame !== null) return;
    // The length of the track may have changed since the last zoom
    const { start, end } = view();
    center = (start + end) / 2;
    let lastMs = performance.now();
    const step = (nowMs: number) => {
      // The time of a frame may lie a little before the event that started the animation
      const frames = Math.max(0, Math.min(MAX_STEP_MS, nowMs - lastMs)) / FRAME_MS;
      lastMs = Math.max(lastMs, nowMs);
      ({ zoom, center } = stepZoom(zoom, center, targetZoom, targetCenter, frames));
      frame = null;
      if (isZoomSettled(zoom, targetZoom, center, targetCenter, host.total())) {
        zoom = targetZoom;
        center = targetCenter;
      } else frame = requestAnimationFrame(step);
      host.redraw();
    };
    frame = requestAnimationFrame(step);
  }

  function reset() {
    stop();
    zoom = targetZoom = 1;
    center = targetCenter = host.total() / 2;
  }

  /** The badge and the bar under the waveform. */
  function syncParts() {
    const now = view();
    if (shown && shown.start === now.start && shown.end === now.end && shown.total === now.total) return;
    shown = now;
    const zoomed = isZoomed();
    wrap.classList.toggle("is-zoomed", zoomed);
    badge.classList.toggle("hidden", !zoomed);
    track.classList.toggle("hidden", !zoomed);
    if (!zoomed) return;
    setText(badge, `${zoom.toFixed(1)}× ZOOM`);
    const { left, width } = zoomThumb(now);
    thumb.style.left = `${left}%`;
    thumb.style.width = `${width}%`;
  }

  wrap.addEventListener("wheel", (e) => {
    const total = host.total();
    if (total <= 0) return;
    e.preventDefault();
    // With Shift the wheel reports a sideways move
    const delta = e.deltaY || e.deltaX;
    if (delta === 0) return;
    if (e.shiftKey && isZoomed()) {
      isFollowing = false;
      animateTo(targetZoom, targetCenter + Math.sign(delta) * (total / targetZoom) * 0.18);
      return;
    }
    const rect = wrap.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
    const next = wheelZoom(view(), targetZoom, ratio, delta < 0);
    animateTo(next.zoom, next.center);
  }, { passive: false });
  wrap.addEventListener("dblclick", () => animateTo(1, host.total() / 2));

  track.addEventListener("dblclick", (e) => e.stopPropagation());
  track.addEventListener("pointermove", (e) => e.stopPropagation());
  track.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || host.total() <= 0) return;
    e.stopPropagation();
    track.setPointerCapture(e.pointerId);
    track.classList.add("is-panning");
    isFollowing = false;
    host.onPanStart?.();
    if (frame !== null) {
      stop();
      zoom = targetZoom;
      center = targetCenter;
    }
    const placeAt = (clientX: number) => {
      const rect = track.getBoundingClientRect();
      return ((clientX - rect.left) / Math.max(1, rect.width)) * 100;
    };
    const { left, width } = zoomThumb(view());
    const grabbed = placeAt(e.clientX);
    // A click next to the thumb brings it there; on the thumb it stays under the pointer
    const offset = grabbed >= left && grabbed <= left + width ? grabbed - left : width / 2;
    const pan = (clientX: number) => {
      center = targetCenter = centerFromThumb(placeAt(clientX) - offset, view());
      host.redraw();
    };
    pan(e.clientX);
    const drag = new AbortController();
    track.addEventListener("pointermove", (ev) => pan(ev.clientX), drag);
    const finish = () => { drag.abort(); track.classList.remove("is-panning"); };
    track.addEventListener("pointerup", finish, drag);
    track.addEventListener("pointercancel", finish, drag);
  });

  return { view, isZoomed, animateTo, reset, syncParts, startFollowing, follow };
}

/** The view has to rest this long before its finer picture is loaded. */
const DETAIL_WAIT_MS = 100;

/** Up close the bins of the whole recording become wide blocks. This loads finer ones for what is on the screen. */
export function createWaveDetail(redraw: () => void) {
  let slice: WaveSlice | null = null;
  let base: SpectralWave | null = null;
  let timer: number | undefined;
  /** The part that is on its way or could not be loaded. An answer to any other one comes too late. */
  let asked = "";

  function clear() {
    clearTimeout(timer);
    slice = null;
    base = null;
    asked = "";
  }

  /** The finer picture to draw over `whole`, or null. Call it for every drawn view: it also asks for a missing one. */
  function pick(path: string | null, whole: SpectralWave | null, view: WaveView, widthPx: number): SpectralWave | null {
    if (whole !== base) clear();
    base = whole;
    if (!path || !whole) return null;
    const { isNeeded, wanted } = sliceFor(whole, slice, view, widthPx);
    const key = wanted ? `${wanted.start} ${wanted.end} ${wanted.bins}` : "";
    if (key !== asked) {
      asked = key;
      clearTimeout(timer);
      if (wanted) timer = window.setTimeout(() => load(path, whole, wanted, key), DETAIL_WAIT_MS);
    }
    return isNeeded && slice ? slice.wave : null;
  }

  async function load(path: string, whole: SpectralWave, { start, end, bins }: { start: number; end: number; bins: number }, key: string) {
    const wave = await invoke<SpectralWave>("compute_waveform_slice", {
      path, startSec: start, lengthSec: end - start, bins, loudest: whole.loudest,
    }).catch(() => null); // the coarse picture stays
    if (!wave || wave.peak.length < 2 || base !== whole || asked !== key) return;
    slice = { wave, start, end };
    redraw();
  }

  return { pick, clear };
}
