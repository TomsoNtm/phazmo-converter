/** Lyrics of the playing song: the panel of the Library, and the list that the listening mode shows too. */
import { invoke } from "@tauri-apps/api/core";
import { $ } from "./dom";
import { friendlyError } from "./errors";
import { SPINNER } from "./icons";
import { lineSoonAt, parseLrc, wordProgress, type LrcWord, type LyricLine } from "./lrc";
import type { LibraryTrack } from "./types";

export interface LyricsHost {
  track(): LibraryTrack | null;
  positionSec(): number;
  isPlaying(): boolean;
  seek(sec: number): void;
}

/** One step of the correction of a song whose lyrics run early or late. */
export const LYRICS_OFFSET_STEP = 0.25;
const OFFSET_LIMIT_SEC = 30;
const OFFSETS_KEY = "phazmo_lyrics_offsets";
/** Seconds added to the player's time, by path. Both lists read them here. */
let offsets: Map<string, number> | null = null;

function lyricsOffsets(): Map<string, number> {
  if (offsets) return offsets;
  offsets = new Map();
  try {
    const saved = JSON.parse(localStorage.getItem(OFFSETS_KEY) ?? "{}") as Record<string, unknown>;
    for (const [path, sec] of Object.entries(saved)) if (typeof sec === "number" && Number.isFinite(sec)) offsets.set(path, sec);
  } catch {} // a broken storage: the lyrics run as they are written
  return offsets;
}

const offsetOf = (path: string) => lyricsOffsets().get(path) ?? 0;

/** Kept in steps of `LYRICS_OFFSET_STEP` and inside of the limit. */
function saveOffset(path: string, sec: number) {
  if (!Number.isFinite(sec)) return;
  const stepped = Math.round(sec / LYRICS_OFFSET_STEP) * LYRICS_OFFSET_STEP;
  const kept = Math.max(-OFFSET_LIMIT_SEC, Math.min(OFFSET_LIMIT_SEC, stepped));
  const all = lyricsOffsets();
  if (kept === 0) all.delete(path);
  else all.set(path, kept);
  try {
    localStorage.setItem(OFFSETS_KEY, JSON.stringify(Object.fromEntries(all)));
  } catch {}
}

/** The line stands out a moment before it is sung. */
const LEAD_SEC = 0.2;
/** After scrolling by hand the list waits this long, then it goes back to the sung line by itself. */
const READ_MS = 4000;
/** The same in the listening mode. */
const BROWSE_MS = 3500;
const GLIDE_MS = 520;

interface WordView {
  word: LrcWord;
  el: HTMLElement;
  /** What the element shows now, from 0 to 1. */
  progress: number;
}

/** Lines of one song in a scrolling element. */
export class LyricsList {
  private shownPath: string | null = null;
  /** Artist and title of the shown song: what the search for lyrics uses. */
  private shownName = "";
  private loadSeq = 0;
  private lines: LyricLine[] = [];
  private lineEls: HTMLElement[] = [];
  /** Words by line; empty when only the lines have times. */
  private words: WordView[][] = [];
  private active = -1;
  private scrolledAt = -Infinity;

  private browseTimer: number | undefined;
  private glideFrame = 0;
  private wordFrame: number | null = null;
  /** The list is laid out on the screen. Told by an observer, because asking on every frame would cost a layout. */
  private isVisible = false;
  /** The listening mode lies over the panel of the Library. */
  private isCovered = false;
  /** False once the shown song turned out to have no lyrics; while a song loads, the answer of the last one stays. */
  hasLyrics = true;
  private readonly observer: IntersectionObserver;
  /** Ends all event listeners at once. */
  private readonly listening = new AbortController();

  /** `onLyrics` is called when `hasLyrics` is known for a song, before the list is scrolled. */
  constructor(private readonly list: HTMLElement, private readonly host: LyricsHost, private readonly isListeningMode = false, private readonly onLyrics?: () => void) {
    const { signal } = this.listening;
    this.observer = new IntersectionObserver((entries) => {
      this.isVisible = entries[entries.length - 1].isIntersecting;
      this.runWords();
    });
    this.observer.observe(list);
    if (!isListeningMode) {
      window.addEventListener("phazmo:listening-mode", (e) => {
        this.isCovered = (e as CustomEvent<{ open: boolean }>).detail.open;
        this.runWords();
      }, { signal });
    }
    for (const type of ["wheel", "pointerdown"]) {
      list.addEventListener(type, () => {
        this.scrolledAt = performance.now();
        if (!isListeningMode) this.returnLater();
      }, { passive: true, signal });
    }
    if (isListeningMode) list.addEventListener("wheel", () => this.browse(), { passive: true, signal });
    // Dragging the scrollbar may take longer than the wait
    else list.addEventListener("scroll", () => {
      if (this.browseTimer === undefined) return;
      this.scrolledAt = performance.now();
      this.returnLater();
    }, { passive: true, signal });
  }

  /** While the list is scrolled by hand all its lines are sharp. */
  private browse() {
    cancelAnimationFrame(this.glideFrame);
    this.list.classList.add("is-browsing");
    this.returnLater();
  }

  private returnLater() {
    clearTimeout(this.browseTimer);
    this.browseTimer = window.setTimeout(() => {
      this.follow();
      this.center("smooth");
    }, this.waitMs);
  }

  private get waitMs() {
    return this.isListeningMode ? BROWSE_MS : READ_MS;
  }

  /** Ends the scrolling by hand. */
  private follow() {
    clearTimeout(this.browseTimer);
    this.browseTimer = undefined;
    this.list.classList.remove("is-browsing");
    this.scrolledAt = -Infinity;
  }

  /** Shows the playing song. Does nothing when it is already here, unless `isForced` or it has no lyrics and got another name. */
  async show(isForced = false) {
    const track = this.host.track();
    if (!track) return;
    const name = `${track.artist}\n${track.title}`;
    const isShown = track.path === this.shownPath && (this.hasLyrics || name === this.shownName);
    if (!isForced && isShown) return;
    const seq = ++this.loadSeq;
    this.shownPath = track.path;
    this.shownName = name;
    this.showBusy("Loading…");
    const text = await invoke<string | null>("read_lyrics", { path: track.path }).catch(() => null);
    if (seq !== this.loadSeq) return;
    if (text) this.showText(text);
    else this.showNone("No lyrics saved for this song.", { label: "Find Lyrics Online", run: () => this.find(track) });
  }

  /** The next `show` reads the lyrics again. */
  forget() {
    this.loadSeq++;
    this.shownPath = null;
  }

  private async find(track: LibraryTrack) {
    const seq = ++this.loadSeq;
    this.showBusy("Searching lrclib.net…");
    try {
      const { path, artist, title, durationSec } = track;
      const text = await invoke<string>("fetch_lyrics", { path, artist, title, durationSec });
      if (seq === this.loadSeq) this.showText(text);
    } catch (err) {
      if (seq === this.loadSeq) this.showNone(friendlyError(err).text, { label: "Try Again", run: () => this.find(this.host.track() ?? track) });
    }
  }

  private showNone(text: string, button?: { label: string; run: () => void }) {
    this.showMessage(text, button);
    this.tellLyrics(false);
  }

  private tellLyrics(hasLyrics: boolean) {
    this.hasLyrics = hasLyrics;
    this.onLyrics?.();
  }

  private showBusy(text: string) {
    const el = this.showMessage(text);
    el.classList.add("is-busy");
    el.insertAdjacentHTML("afterbegin", SPINNER);
  }

  private showMessage(text: string, button?: { label: string; run: () => void }) {
    const el = document.createElement("div");
    el.className = "lib-empty";
    el.textContent = text;
    if (button) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn-sec btn-xs";
      btn.textContent = button.label;
      btn.addEventListener("click", button.run);
      el.appendChild(btn);
    }
    this.lines = [];
    this.lineEls = [];
    this.words = [];
    this.follow();
    this.list.classList.remove("is-plain");
    this.list.classList.add("is-message");
    this.list.replaceChildren(el);
    return el;
  }

  private showText(text: string) {
    const { lines: found, hasWordSync } = parseLrc(text);
    if (!found.some((l) => l.text)) return this.showNone("The lyrics file of this song is empty.");
    this.lines = found;
    this.active = -1;
    this.follow();
    this.words = [];
    this.lineEls = found.map((line, i) => {
      const { sec } = line;
      const el = document.createElement(sec === null ? "p" : "button");
      el.className = "lyrics-line";
      el.classList.toggle("is-gap", !line.text);
      el.classList.toggle("is-verse", line.startsVerse === true);
      if (hasWordSync) this.words[i] = [];
      if (line.words) this.addWords(el, line.words, this.words[i]);
      else el.textContent = line.text || "♪";
      if (el instanceof HTMLButtonElement && sec !== null) {
        el.type = "button";
        el.addEventListener("click", (e) => {
          const wordEl = (e.target as Element).closest<HTMLElement>(".lrc-word");
          const to = Math.max(0, (wordEl ? Number(wordEl.dataset.time) : sec) - this.getOffset());
          this.follow();
          this.host.seek(to);
          this.sync(to);
          this.center("smooth");
        });
      }
      return el;
    });
    this.list.classList.remove("is-message");
    this.list.replaceChildren(...this.lineEls);
    this.list.classList.toggle("is-plain", found[0].sec === null);
    cancelAnimationFrame(this.glideFrame);
    this.tellLyrics(true); // a hidden list cannot be scrolled
    this.list.scrollTop = 0;
    this.sync(this.host.positionSec());
    if (this.isListeningMode) this.center(); // opened in the middle of a song: no ride through all the lines
  }

  private addWords(line: HTMLElement, words: LrcWord[], views: WordView[]) {
    for (const word of words) {
      const el = document.createElement("span");
      el.className = "lrc-word";
      el.dataset.time = String(word.time);
      el.textContent = word.text.trimEnd();
      line.append(el, word.text.slice(el.textContent.length));
      views.push({ word, el, progress: 0 });
    }
  }

  /** Seconds by which the lyrics of the shown song are ahead of their file; negative: behind it. */
  getOffset(): number {
    return this.shownPath === null ? 0 : offsetOf(this.shownPath);
  }

  /** Remembered for the shown song, in steps of `LYRICS_OFFSET_STEP`. A positive one shows every line earlier. */
  setOffset(sec: number) {
    if (this.shownPath === null) return;
    saveOffset(this.shownPath, sec);
    this.sync(this.host.positionSec());
  }

  /** Follows the player. Called a few times a second; the words then move by themselves. `sec` is the time of the player. */
  sync(sec: number) {
    const at = sec + this.getOffset();
    this.syncLine(at);
    this.paintWords(at);
    this.runWords();
  }

  /** Fills the words of the sung line. */
  private paintWords(sec: number) {
    for (const view of this.words[this.active] ?? []) {
      const progress = wordProgress(view.word, sec);
      view.el.classList.toggle("is-now", sec >= view.word.time && progress < 1);
      if (progress === view.progress) continue;
      view.progress = progress;
      view.el.style.setProperty("--wp", `${(progress * 100).toFixed(2)}%`);
      view.el.classList.toggle("is-sung", progress === 1);
    }
  }

  /** Every frame, but only while a song with timed words plays and the list can be seen. */
  private runWords() {
    if (this.wordFrame !== null || !this.canRunWords()) return;
    const step = () => {
      this.wordFrame = null;
      if (!this.canRunWords()) return;
      const sec = this.host.positionSec() + this.getOffset();
      this.syncLine(sec);
      this.paintWords(sec);
      this.wordFrame = requestAnimationFrame(step);
    };
    this.wordFrame = requestAnimationFrame(step);
  }

  private canRunWords() {
    return this.isVisible && !this.isCovered && this.words.length > 0 && this.host.isPlaying();
  }

  /** The list was closed. */
  stop() {
    this.follow();
    if (this.wordFrame !== null) cancelAnimationFrame(this.wordFrame);
    this.wordFrame = null;
  }

  /** The list is not needed any more: nothing of it stays behind in the window. */
  dispose() {
    this.forget(); // lyrics that are still being read are not shown
    this.stop();
    cancelAnimationFrame(this.glideFrame);
    this.observer.disconnect();
    this.isVisible = false;
    this.listening.abort();
  }

  private syncLine(sec: number) {
    if (this.lines.length === 0 || this.lines[0].sec === null) return;
    const now = lineSoonAt(this.lines, sec, LEAD_SEC);
    if (now === this.active) return;
    const was = this.active;
    this.lineEls[was]?.classList.remove("active");
    this.active = now;
    this.lineEls[now]?.classList.add("active");
    // Only the lines between the old and the new one change their side
    for (let i = Math.max(0, Math.min(was, now)); i < Math.max(was, now); i++) this.lineEls[i].classList.toggle("is-past", i < now);
    if (performance.now() - this.scrolledAt >= this.waitMs) this.center("smooth");
  }

  /** Brings the sung line to its place, for example after the size of the text has changed: the middle, or `--lyrics-anchor` of the height. */
  center(behavior: ScrollBehavior = "instant") {
    if (this.lines[0]?.sec === null) return; // read by hand
    const el = this.lineEls[this.active];
    const anchor = parseFloat(getComputedStyle(this.list).getPropertyValue("--lyrics-anchor")) || 0.5;
    const top = el ? el.offsetTop + el.offsetHeight / 2 - this.list.clientHeight * anchor : 0;
    cancelAnimationFrame(this.glideFrame);
    if (this.isListeningMode && behavior === "smooth") this.glide(top);
    else this.list.scrollTo({ top, behavior });
  }

  /** The smooth scrolling of the browser is a jump when animations are off in Windows. */
  private glide(top: number) {
    const from = this.list.scrollTop;
    const to = Math.max(0, Math.min(top, this.list.scrollHeight - this.list.clientHeight));
    if (Math.abs(to - from) < 1) return;
    let startMs: number | null = null;
    const step = (now: number) => {
      startMs ??= now;
      const k = Math.min(1, (now - startMs) / GLIDE_MS);
      this.list.scrollTop = from + (to - from) * (1 - (1 - k) ** 4);
      if (k < 1) this.glideFrame = requestAnimationFrame(step);
    };
    this.glideFrame = requestAnimationFrame(step);
  }
}

let host: LyricsHost;
let lyrics: LyricsList;

const panel = $<HTMLElement>("lyrics-panel");
const sub = $<HTMLDivElement>("lyrics-sub");
const btnDock = $<HTMLButtonElement>("btn-lyrics-dock");
/** In the bottom player. */
const btnPlayer = $<HTMLButtonElement>("btn-mini-lyrics");
const offsetValue = $<HTMLButtonElement>("btn-lyrics-offset");

const DOCK_KEY = "phazmo_lyrics_dock";
/** Docked: a column beside the Library list, which gets narrower. Floating: a window over it. */
let isDocked = localStorage.getItem(DOCK_KEY) !== "0";

export const isLyricsOpen = () => !panel.classList.contains("hidden");

function syncDock() {
  document.body.classList.toggle("lyrics-docked", isDocked && isLyricsOpen());
  btnDock.classList.toggle("active", isDocked);
  btnDock.setAttribute("aria-pressed", String(isDocked));
  btnDock.setAttribute("aria-label", isDocked ? "Float over the window" : "Dock beside the Library list");
  btnPlayer.classList.toggle("active", isLyricsOpen());
  btnPlayer.setAttribute("aria-pressed", String(isLyricsOpen()));
}

export function closeLyrics() {
  panel.classList.add("hidden");
  lyrics.stop();
  syncDock();
}

function openLyrics() {
  panel.classList.remove("hidden");
  syncDock();
  // The listening mode may have found lyrics online since then
  lyrics.forget();
  showTrack();
}

export const toggleLyrics = () => (isLyricsOpen() ? closeLyrics() : openLyrics());

function showTrack() {
  const track = host.track();
  if (!track) return;
  sub.textContent = [track.title, track.artist].filter(Boolean).join(" · ");
  syncOffset();
  lyrics.show();
}

/** "+0.25s"; "0.0s" without a correction. */
function syncOffset() {
  const sec = getLyricsOffset();
  offsetValue.textContent = sec === 0 ? "0.0s" : `${sec > 0 ? "+" : "−"}${Math.abs(sec).toFixed(2)}s`;
  offsetValue.disabled = sec === 0;
}

function changeOffset(sec: number) {
  setLyricsOffset(sec);
  syncOffset();
}

/** The correction of the playing song, in seconds. Both lists of lyrics follow it. */
export function getLyricsOffset(): number {
  const track = host.track();
  return track ? offsetOf(track.path) : 0;
}

export function setLyricsOffset(sec: number) {
  const track = host.track();
  if (!track) return;
  saveOffset(track.path, sec);
  syncLyricsTime(host.positionSec()); // also while the song is paused
}

/** The player started another file, or its name changed. */
export function syncLyricsTrack() {
  if (!host.track()) closeLyrics();
  else if (isLyricsOpen()) showTrack();
}

/** Follow the player. Called a few times a second. */
export function syncLyricsTime(sec: number) {
  if (isLyricsOpen()) lyrics.sync(sec);
}

export function bindLyrics(lyricsHost: LyricsHost) {
  host = lyricsHost;
  lyrics = new LyricsList($<HTMLDivElement>("lyrics-lines"), host);
  $<HTMLButtonElement>("btn-lyrics-close").addEventListener("click", closeLyrics);
  btnPlayer.addEventListener("click", toggleLyrics);
  $<HTMLButtonElement>("btn-lyrics-later").addEventListener("click", () => changeOffset(getLyricsOffset() - LYRICS_OFFSET_STEP));
  $<HTMLButtonElement>("btn-lyrics-earlier").addEventListener("click", () => changeOffset(getLyricsOffset() + LYRICS_OFFSET_STEP));
  offsetValue.addEventListener("click", () => changeOffset(0));
  btnDock.addEventListener("click", () => {
    isDocked = !isDocked;
    localStorage.setItem(DOCK_KEY, isDocked ? "1" : "0");
    syncDock();
    lyrics.center();
  });
  syncDock();
}
