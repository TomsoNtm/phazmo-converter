/** Listening mode: the playing song over the whole window or screen, as song card only, song card and lyrics, song card and equalizer, or lyrics only. */
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { fitCanvas, type SharpCanvas } from "./canvas";
import { accentOf, DEFAULT_ACCENT } from "./coverAccent";
import { $, setText, setTip } from "./dom";
import { LyricsList, type LyricsHost } from "./lyrics";
import type { LoopMode } from "./playQueue";
import { SpectrumMeter, type Spectrum } from "./spectrum";
import { formatSec } from "./text";
import type { LibraryTrack } from "./types";
import { isUpNextOpen } from "./upNext";
import { barSlots } from "./waveform";

interface ListeningHost extends LyricsHost {
  durationSec(): number;
  shuffle(): boolean;
  loop(): LoopMode;
  volume(): number;
  setVolume(volume: number): void;
  toggleMute(): void;
  /** Small cover, here at once; the big one is read from the file. */
  cover(track: LibraryTrack): Promise<string | null>;
  spectrum(): Spectrum | null;
  /** Buttons of the player at the bottom, which this window only repeats. */
  buttons: Record<"play" | "prev" | "next" | "shuffle" | "loop", HTMLButtonElement>;
}
let host: ListeningHost;
let lyrics: LyricsList;

type Mode = "cover" | "showcase" | "spectrum" | "lyrics";
const MODES: Mode[] = ["cover", "showcase", "spectrum", "lyrics"];
const MODE_KEY = "phazmo_listening_mode";
let mode: Mode = MODES.find((m) => m === localStorage.getItem(MODE_KEY)) ?? "showcase";

const root = $<HTMLElement>("listening");
/** It lies beside this mode and not in it, so it is told about its look. */
const upNextDrawer = $<HTMLElement>("up-next-drawer");
const titleEl = $<HTMLHeadingElement>("ls-title");
const artistEl = $<HTMLParagraphElement>("ls-artist");
const topTitle = $<HTMLSpanElement>("ls-top-title");
const btnEqMirror = document.getElementById("lm-eq-mirror-btn");
const eqCanvas = $<HTMLCanvasElement>("ls-eq");
const btnPlay = $<HTMLButtonElement>("btn-ls-play");
const btnShuffle = $<HTMLButtonElement>("btn-ls-shuffle");
const btnLoop = $<HTMLButtonElement>("btn-ls-loop");
const btnFullscreen = $<HTMLButtonElement>("btn-ls-fullscreen");
/** The window is moved by them, but only while it does not fill the screen. */
const dragRegions = root.querySelectorAll("[data-tauri-drag-region]");
const loopOne = $<HTMLSpanElement>("ls-loop-one");
const btnMute = $<HTMLButtonElement>("btn-ls-mute");
const volume = $<HTMLInputElement>("ls-vol");
const seekTrack = $<HTMLDivElement>("ls-seek");
const seekFill = $<HTMLDivElement>("ls-seek-fill");
/** The dot and the time under the mouse. */
const seekThumb = document.getElementById("ls-seek-thumb");
const seekTip = document.getElementById("ls-seek-tip");
const timeNow = $<HTMLSpanElement>("ls-time-cur");
const timeAll = $<HTMLSpanElement>("ls-time-dur");
const modeButtons = [...document.querySelectorAll<HTMLButtonElement>("#ls-modes button")];

/** A picture in two layers: the new one fades in over the old one. library.css has the fade. */
class FadingPicture {
  private front: HTMLImageElement;
  private back: HTMLImageElement;
  constructor(img: HTMLImageElement) {
    this.front = img;
    this.back = img.cloneNode() as HTMLImageElement;
    this.back.removeAttribute("id");
    this.back.classList.add("is-back");
    img.after(this.back);
  }
  /** `src` has to be decoded, or the old picture would leave too early. */
  show(src: string) {
    if (this.front.getAttribute("src") === src) return;
    [this.front, this.back] = [this.back, this.front];
    this.front.src = src;
    this.front.classList.remove("is-back");
    this.back.classList.add("is-back");
  }
}
const pictures = ["ls-backdrop", "ls-cover"].map((id) => new FadingPicture($<HTMLImageElement>(id)));
/** The names of the next song wait this long for its cover, so both change together. */
const COVER_WAIT_MS = 250;
/** The song whose cover the pictures hold. */
let coverKey: string | null = null;

let shownKey: string | null = null;
let isSeeking = false;
let frame: number | null = null;
let currentAccent = DEFAULT_ACCENT;
const MIRROR_KEY = "phazmo_lm_eq_mirror";
/** The bars of the equalizer grow both ways from the middle; otherwise up from the lower edge. */
let isEqMirrored = localStorage.getItem(MIRROR_KEY) !== "0";
/** WebView2 calls the page visible even in the tray, so the window tells it. */
let isWindowShown = true;

function setAccent(color: string) {
  currentAccent = color;
  for (const el of [root, upNextDrawer]) el.style.setProperty("--ls-accent", color);
}

export const isListeningOpen = () => !root.classList.contains("hidden");

/** What lies under this mode rests while it is open. */
const tellOpen = (open: boolean) => window.dispatchEvent(new CustomEvent("phazmo:listening-mode", { detail: { open } }));

/** Opens inside the window of Phazmo; with `fullscreen` it also takes the whole screen. */
export function openListening(options?: { fullscreen?: boolean }): void {
  if (isListeningOpen() || !host.track()) return;
  root.classList.remove("hidden");
  upNextDrawer.classList.add("is-listening");
  setInert(true);
  tellOpen(true);
  setFullscreenWanted(options?.fullscreen === true);
  hasMoved = false;
  wakeControls();
  lyrics.forget();
  shownKey = null;
  syncListening();
}

export function closeListening() {
  if (!isListeningOpen()) return;
  root.classList.add("hidden");
  upNextDrawer.classList.remove("is-listening");
  setInert(false);
  tellOpen(false);
  setFullscreenWanted(false);
  lyrics.stop();
  clearTimeout(idleTimer);
  isHeld = false;
  if (frame !== null) cancelAnimationFrame(frame);
  frame = null;
}

/** Opens straight on the whole screen; while open, switches between the screen and the window. */
export function toggleListeningFullscreen(): void {
  if (isListeningOpen()) setFullscreenWanted(!wantsFullscreen);
  else openListening({ fullscreen: true });
}

function setFullscreenWanted(isWanted: boolean) {
  wantsFullscreen = isWanted;
  syncFullscreenButton();
  syncFullscreen();
}

function syncFullscreenButton() {
  btnFullscreen.classList.toggle("active", wantsFullscreen);
  btnFullscreen.setAttribute("aria-pressed", String(wantsFullscreen));
  setTip(btnFullscreen, wantsFullscreen ? "Back to the window" : "Full screen");
  dragRegions.forEach((el) => el.toggleAttribute("data-tauri-drag-region", !wantsFullscreen));
}

let wantsFullscreen = false;
let fullscreenChain: Promise<void> = Promise.resolve();
let ownsFullscreen = false;
/**
 * The window fills the screen while this mode asks for it. Not requestFullscreen(): WebView2 shows a banner for it.
 * One change at a time, so switching quickly cannot leave the window in the wrong state.
 */
function syncFullscreen() {
  fullscreenChain = fullscreenChain.then(async () => {
    const appWindow = getCurrentWindow();
    let isFullscreen = await appWindow.isFullscreen();
    if (wantsFullscreen && !isFullscreen) {
      await appWindow.setFullscreen(true);
      ownsFullscreen = isFullscreen = true;
    } else if (!wantsFullscreen && ownsFullscreen) {
      await appWindow.setFullscreen(false);
      ownsFullscreen = isFullscreen = false;
    }
    showFullscreen(isFullscreen);
  }).catch(() => {}); // in a plain browser there is no window to change
}

/** The look of the window follows what it really is, also when somebody else made it fill the screen. */
const showFullscreen = (isFullscreen: boolean) => document.body.classList.toggle("win-fullscreen", isFullscreen);

function followWindowFullscreen() {
  try {
    const appWindow = getCurrentWindow();
    appWindow.onResized(async () => showFullscreen(await appWindow.isFullscreen())).catch(() => {});
  } catch {} // in a plain browser there is no window to ask
}

/** The controls hide when the mouse rests this long. */
const IDLE_MS = 2500;
/** The same when the mouse or the focus went elsewhere, for example to the other monitor. */
const AWAY_MS = 150;
let idleTimer: number | undefined;
/** A mouse button is down on the controls, for example on the volume slider. */
let isHeld = false;
/** Opened with a click, the mouse can rest over the controls without meaning them. */
let hasMoved = false;

function wakeControls() {
  root.classList.remove("is-idle");
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    const isOnControls = hasMoved && document.hasFocus() && root.querySelector(":is(.ls-top, .ls-bottom):hover") !== null;
    if (!isHeld && !isOnControls) hideControls();
  }, IDLE_MS);
}

/** The controls stay beside the open Up Next, which is closed with one of them. */
function hideControls() {
  if (!isUpNextOpen()) root.classList.add("is-idle");
}

function leaveControls() {
  if (!isListeningOpen() || isHeld) return;
  clearTimeout(idleTimer);
  idleTimer = setTimeout(hideControls, AWAY_MS);
}

/** Space pauses the song without a control. On one reached with Tab it presses that one, which then has to be seen. */
const isOnlyPlayPause = (e: KeyboardEvent) =>
  e.code === "Space" && !(document.body.classList.contains("keyboard-nav") && root.contains(document.activeElement));

/** Only the controls react to the focus; lyrics and equalizer go on while the user works on another monitor. */
function bindIdleControls() {
  let lastPlace = "";
  window.addEventListener("pointermove", (e) => {
    // The browser may repeat the last move when something scrolls under a resting mouse
    const place = `${e.screenX},${e.screenY}`;
    if (!isListeningOpen() || place === lastPlace) return;
    lastPlace = place;
    hasMoved = true;
    wakeControls();
  }, true);
  window.addEventListener("pointerdown", (e) => {
    if (!isListeningOpen()) return;
    isHeld = (e.target as Element).closest(".ls-top, .ls-bottom") !== null;
    wakeControls();
  }, true);
  const release = (e: PointerEvent) => {
    if (!isListeningOpen()) return;
    isHeld = false;
    wakeControls();
    const isOutside = e.clientX < 0 || e.clientY < 0 || e.clientX >= innerWidth || e.clientY >= innerHeight;
    if (isOutside || !document.hasFocus()) leaveControls();
  };
  window.addEventListener("pointerup", release, true);
  window.addEventListener("pointercancel", release, true);
  window.addEventListener("keydown", (e) => { if (isListeningOpen() && !isOnlyPlayPause(e)) wakeControls(); }, true);
  window.addEventListener("blur", leaveControls);
  document.documentElement.addEventListener("mouseleave", leaveControls);
}

/** Tab must not reach the window underneath. Up Next opens over this mode too. */
function setInert(isInert: boolean) {
  for (const el of root.parentElement!.children) if (el !== root && el.id !== "up-next-drawer") (el as HTMLElement).inert = isInert;
}

function setMode(next: Mode) {
  mode = next;
  localStorage.setItem(MODE_KEY, mode);
  syncMode();
}

function syncMode() {
  root.dataset.mode = mode;
  modeButtons.forEach((b) => {
    b.classList.toggle("active", b.dataset.mode === mode);
    b.setAttribute("aria-pressed", String(b.dataset.mode === mode));
  });
  // Without lyrics the showcase keeps its second column, which then offers to find them
  root.classList.toggle("is-cover-only", mode === "cover");
  if (mode === "spectrum") startEqualizer();
  else lyrics.center();
}

function syncEqMirror() {
  btnEqMirror?.classList.toggle("active", isEqMirrored);
  btnEqMirror?.setAttribute("aria-pressed", String(isEqMirrored));
}

/** Everything of the player that is not the time: another song, play, shuffle, loop and the volume. */
export function syncListening() {
  if (!isListeningOpen()) return;
  const track = host.track();
  if (!track) return closeListening();
  const key = [track.path, track.modifiedMs, track.title, track.artist].join("|");
  if (key !== shownKey) {
    const isOpening = shownKey === null;
    shownKey = key;
    showTrack(track, key, isOpening);
  }
  root.classList.toggle("is-playing", host.isPlaying());
  btnPlay.querySelector(".ls-icon-play")!.classList.toggle("hidden", host.isPlaying());
  btnPlay.querySelector(".ls-icon-pause")!.classList.toggle("hidden", !host.isPlaying());
  for (const [btn, isOn, source] of [
    [btnShuffle, host.shuffle(), host.buttons.shuffle], [btnLoop, host.loop() !== "off", host.buttons.loop],
  ] as const) {
    btn.classList.toggle("active", isOn);
    btn.setAttribute("aria-pressed", String(isOn));
    setTip(btn, source.getAttribute("aria-label")!);
  }
  loopOne.classList.toggle("hidden", host.loop() !== "one");
  volume.value = String(host.volume());
  volume.style.setProperty("--vol-pct", `${Math.round(host.volume() * 100)}%`);
  const isMuted = host.volume() <= 0.005;
  btnMute.classList.toggle("is-muted", isMuted);
  btnMute.querySelector(".vol-icon-on")!.classList.toggle("hidden", isMuted);
  btnMute.querySelector(".vol-icon-off")!.classList.toggle("hidden", !isMuted);
  syncListeningTime(host.positionSec());
  if (mode === "spectrum") startEqualizer();
}

function showTrack(track: LibraryTrack, key: string, isOpening: boolean) {
  const isCurrent = () => shownKey === key && isListeningOpen();
  let hasNames = false;
  const showNames = () => {
    if (hasNames) return;
    hasNames = true;
    titleEl.textContent = track.title;
    artistEl.textContent = track.artist || track.ext.toUpperCase();
    topTitle.textContent = [track.title, track.artist].filter(Boolean).join(" — ");
    // The cover of another song never stands beside these names
    if (coverKey !== key) root.classList.remove("has-cover");
  };
  if (isOpening) showNames();
  else setTimeout(() => { if (isCurrent()) showNames(); }, COVER_WAIT_MS);
  let accent = Promise.resolve<string | null>(null);
  const showCover = (src: string | null) => {
    coverKey = src ? key : null;
    showNames();
    root.classList.toggle("has-cover", Boolean(src));
    if (!src) return void setAccent(DEFAULT_ACCENT);
    for (const picture of pictures) picture.show(src);
    // The thumbnail and the real cover have the same color, so the second one is read only when the first could not be
    accent = accent.then((color) => color ?? readAccent(src));
    accent.then((color) => { if (isCurrent()) setAccent(color ?? DEFAULT_ACCENT); });
  };
  // The thumbnail of the list is too small for a picture of this size, so it only stands in for the real one
  let hasBig = false;
  host.cover(track).then(async (src) => {
    if (src) await decoded(src);
    if (isCurrent() && !hasBig) showCover(src);
  });
  invoke<{ artworkDataUrl?: string } | null>("read_file_tags", { path: track.path })
    .then(async (tags) => {
      if (!isCurrent() || !tags?.artworkDataUrl) return;
      await decoded(tags.artworkDataUrl);
      if (!isCurrent()) return;
      hasBig = true;
      showCover(tags.artworkDataUrl);
    })
    .catch(() => {}); // the thumbnail stays
  lyrics.show();
  syncMode();
}

/** Resolves when the browser can paint the picture at once, or cannot read it at all. */
function decoded(src: string): Promise<void> {
  const image = new Image();
  image.src = src;
  return image.decode().catch(() => {});
}

/** The color of a cover, read from a tiny copy of it. Null when it is not a picture that can be read. */
async function readAccent(src: string): Promise<string | null> {
  try {
    const image = new Image();
    image.src = src;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 16;
    const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(image, 0, 0, 16, 16);
    return accentOf(ctx.getImageData(0, 0, 16, 16).data);
  } catch {
    return null;
  }
}

/** Called a few times a second while a song plays. */
export function syncListeningTime(sec: number) {
  if (!isListeningOpen()) return;
  if (!isSeeking) showTime(sec);
  lyrics.sync(sec);
}

function showTime(sec: number) {
  const total = host.durationSec();
  const percent = total > 0 ? Math.min(100, (sec / total) * 100) : 0;
  seekFill.style.width = `${percent}%`;
  setText(timeNow, formatSec(sec));
  setText(timeAll, formatSec(total));
  seekTrack.setAttribute("aria-valuenow", String(Math.round(percent)));
  seekTrack.setAttribute("aria-valuetext", formatSec(sec));
}

const meter = new SpectrumMeter();
let meterMs = 0;
/** Fill and places of the bars, made again only for another size, color or direction. */
let eqLook: { w: number; h: number; dpr: number; accent: string; isMirrored: boolean; fill: CanvasGradient; slots: ReturnType<typeof barSlots> } | null = null;
function eqLookFor({ ctx, w, h, dpr }: SharpCanvas) {
  const was = eqLook;
  if (was && was.w === w && was.h === h && was.dpr === dpr && was.accent === currentAccent && was.isMirrored === isEqMirrored) return was;
  const fill = ctx.createLinearGradient(0, 0, 0, h);
  // Not white, which would glare in a dark room
  const tip = `color-mix(in srgb, ${currentAccent} 68%, white)`;
  const stops: [number, string][] = isEqMirrored
    ? [[0, tip], [0.22, currentAccent], [0.5, "rgba(255, 255, 255, 0.28)"], [0.78, currentAccent], [1, tip]]
    : [[0, tip], [0.44, currentAccent], [1, "rgba(255, 255, 255, 0.28)"]];
  for (const [at, color] of stops) fill.addColorStop(at, color);
  return (eqLook = { w, h, dpr, accent: currentAccent, isMirrored: isEqMirrored, fill, slots: barSlots(w, dpr, meter.levels.length) });
}

const canDrawEqualizer = () => isListeningOpen() && mode === "spectrum" && isWindowShown && !document.hidden;

/** The loop ends when the bars have come to rest or cannot be seen. */
function startEqualizer() {
  if (frame !== null || !canDrawEqualizer()) return;
  const draw = (now: number) => {
    frame = null;
    if (!canDrawEqualizer()) return;
    meter.update(host.isPlaying() ? host.spectrum() : null, Math.min(0.1, Math.max(0, now - meterMs) / 1000));
    meterMs = now;
    const canvas = fitCanvas(eqCanvas);
    if (canvas) {
      const { ctx, w, h, dpr } = canvas;
      const { fill, slots } = eqLookFor(canvas);
      ctx.clearRect(0, 0, w, h);
      ctx.fillStyle = fill;
      for (let i = 0; i < slots.length; i++) {
        const height = Math.max(2 * dpr, meter.levels[i] * h);
        ctx.fillRect(slots[i].x, isEqMirrored ? (h - height) / 2 : h - height, slots[i].width, height);
      }
    }
    if (host.isPlaying() || meter.isMoving) frame = requestAnimationFrame(draw);
  };
  frame = requestAnimationFrame(draw);
}

export function bindListening(listeningHost: ListeningHost) {
  host = listeningHost;
  lyrics = new LyricsList($<HTMLDivElement>("ls-lyrics"), host, true);
  bindIdleControls();
  syncEqMirror();
  btnEqMirror?.addEventListener("click", () => {
    isEqMirrored = !isEqMirrored;
    localStorage.setItem(MIRROR_KEY, isEqMirrored ? "1" : "0");
    syncEqMirror();
    startEqualizer(); // paused, the bars would keep their old place
  });
  document.addEventListener("visibilitychange", startEqualizer);
  listen<boolean>("window-shown", (e) => {
    isWindowShown = e.payload;
    startEqualizer();
  }).catch(() => {}); // in a plain browser there is no window to ask
  $<HTMLButtonElement>("btn-mini-listening").addEventListener("click", () => openListening({ fullscreen: false }));
  for (const btn of [btnFullscreen, $<HTMLButtonElement>("btn-mini-fullscreen")]) btn.addEventListener("click", toggleListeningFullscreen);
  syncFullscreenButton();
  followWindowFullscreen();
  for (const id of ["btn-ls-close", "btn-ls-listening"]) $<HTMLButtonElement>(id).addEventListener("click", closeListening);
  modeButtons.forEach((b) => b.addEventListener("click", () => setMode(b.dataset.mode as Mode)));
  for (const [id, source] of [
    ["btn-ls-play", host.buttons.play], ["btn-ls-prev", host.buttons.prev], ["btn-ls-next", host.buttons.next],
    ["btn-ls-shuffle", host.buttons.shuffle], ["btn-ls-loop", host.buttons.loop],
  ] as const) {
    $<HTMLButtonElement>(id).addEventListener("click", () => source.click());
  }
  btnMute.addEventListener("click", () => host.toggleMute());
  volume.addEventListener("input", () => host.setVolume(Number(volume.value)));
  $<HTMLDivElement>("ls-vol-wrap").addEventListener("wheel", (e) => {
    e.preventDefault();
    host.setVolume(host.volume() + (e.deltaY < 0 ? 0.05 : -0.05));
  }, { passive: false });

  const ratioAt = (e: PointerEvent) => {
    const rect = seekTrack.getBoundingClientRect();
    return Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
  };
  const secAt = (e: PointerEvent) => ratioAt(e) * host.durationSec();
  const showPointer = (e: PointerEvent) => {
    const isKnown = host.durationSec() > 0;
    seekTip?.classList.toggle("hidden", !isKnown);
    if (!isKnown) return;
    for (const el of [seekThumb, seekTip]) if (el) el.style.left = `${ratioAt(e) * 100}%`;
    if (seekTip) setText(seekTip, formatSec(secAt(e)));
  };
  seekTrack.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || host.durationSec() <= 0) return;
    isSeeking = true;
    seekTrack.setPointerCapture(e.pointerId);
    seekTrack.classList.add("is-scrubbing");
    showTime(secAt(e));
  });
  seekTrack.addEventListener("pointermove", (e) => {
    showPointer(e);
    if (isSeeking) showTime(secAt(e));
  });
  seekTrack.addEventListener("pointerleave", () => seekTip?.classList.add("hidden"));
  const finish = (e: PointerEvent) => {
    if (!isSeeking) return;
    isSeeking = false;
    seekTrack.classList.remove("is-scrubbing");
    if (e.type === "pointerup") host.seek(secAt(e));
    syncListeningTime(host.positionSec());
  };
  seekTrack.addEventListener("pointerup", finish);
  seekTrack.addEventListener("pointercancel", finish);
  new ResizeObserver(() => {
    if (!isListeningOpen()) return;
    lyrics.center();
  }).observe(root);
  new ResizeObserver(startEqualizer).observe(eqCanvas); // at rest it would stay stretched after a change of size
}
