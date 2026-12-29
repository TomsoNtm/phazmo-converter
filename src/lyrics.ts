/** Lyrics panel over the bottom player: shows the `.lrc` file next to the playing song. */
import { invoke } from "@tauri-apps/api/core";
import { $ } from "./dom";
import { friendlyError } from "./errors";
import { lineAt, parseLrc, type LyricLine } from "./lrc";
import type { LibraryTrack } from "./types";

interface LyricsHost {
  track(): LibraryTrack | null;
  positionSec(): number;
  seek(sec: number): void;
}
let host: LyricsHost;

const panel = $<HTMLElement>("lyrics-panel");
const sub = $<HTMLDivElement>("lyrics-sub");
const list = $<HTMLDivElement>("lyrics-lines");
const btnToggle = $<HTMLButtonElement>("btn-mini-lyrics");

/** The line stands out a moment before it is sung. */
const LEAD_SEC = 0.2;
/** After scrolling by hand the panel waits this long before it follows the song again. */
const READ_MS = 4000;

let shownPath: string | null = null;
let loadSeq = 0;
let lines: LyricLine[] = [];
let lineEls: HTMLElement[] = [];
let active = -1;
let scrolledAt = -Infinity;

export const isLyricsOpen = () => !panel.classList.contains("hidden");

export function closeLyrics() {
  panel.classList.add("hidden");
  btnToggle.classList.remove("active");
  btnToggle.setAttribute("aria-pressed", "false");
}

function openLyrics() {
  panel.classList.remove("hidden");
  btnToggle.classList.add("active");
  btnToggle.setAttribute("aria-pressed", "true");
  showLyrics();
}

/** The player started another file, or its name changed. */
export function syncLyricsTrack() {
  const path = host.track()?.path ?? null;
  if (path === null) closeLyrics();
  else if (isLyricsOpen() && path !== shownPath) showLyrics();
}

function showMessage(text: string, button?: { label: string; run: () => void }) {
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
  lines = [];
  lineEls = [];
  list.replaceChildren(el);
}

async function showLyrics() {
  const track = host.track();
  if (!track) return;
  const seq = ++loadSeq;
  shownPath = track.path;
  sub.textContent = sub.title = [track.title, track.artist].filter(Boolean).join(" · ");
  showMessage("Loading…");
  const text = await invoke<string | null>("read_lyrics", { path: track.path }).catch(() => null);
  if (seq !== loadSeq) return;
  if (text) showText(text);
  else showMessage("No lyrics saved for this song.", { label: "Find Lyrics Online", run: () => findLyrics(track) });
}

async function findLyrics(track: LibraryTrack) {
  const seq = ++loadSeq;
  showMessage("Searching lrclib.net…");
  try {
    const { path, artist, title, durationSec } = track;
    const text = await invoke<string>("fetch_lyrics", { path, artist, title, durationSec });
    if (seq === loadSeq) showText(text);
  } catch (err) {
    if (seq === loadSeq) showMessage(friendlyError(err).text, { label: "Try Again", run: () => findLyrics(host.track() ?? track) });
  }
}

function showText(text: string) {
  const found = parseLrc(text);
  if (!found.some((l) => l.text)) return showMessage("The lyrics file of this song is empty.");
  lines = found;
  active = -1;
  scrolledAt = -Infinity;
  lineEls = lines.map((line) => {
    const { sec } = line;
    const el = document.createElement(sec === null ? "p" : "button");
    el.className = "lyrics-line";
    el.textContent = line.text || "♪";
    if (el instanceof HTMLButtonElement && sec !== null) {
      el.type = "button";
      el.addEventListener("click", () => {
        scrolledAt = -Infinity;
        host.seek(sec);
      });
    }
    return el;
  });
  list.replaceChildren(...lineEls);
  list.classList.toggle("is-plain", lines[0].sec === null);
  list.scrollTop = 0;
  syncLyricsTime(host.positionSec());
}

/** Follow the player. Called a few times a second. */
export function syncLyricsTime(sec: number) {
  if (!isLyricsOpen() || lines.length === 0 || lines[0].sec === null) return;
  const now = lineAt(lines, sec + LEAD_SEC);
  if (now === active) return;
  lineEls[active]?.classList.remove("active");
  active = now;
  const el = lineEls[now];
  el?.classList.add("active");
  if (performance.now() - scrolledAt < READ_MS) return;
  const isCalm = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const top = el ? el.offsetTop - (list.clientHeight - el.offsetHeight) / 2 : 0;
  list.scrollTo({ top, behavior: isCalm ? "auto" : "smooth" });
}

export function bindLyrics(lyricsHost: LyricsHost) {
  host = lyricsHost;
  btnToggle.addEventListener("click", () => (isLyricsOpen() ? closeLyrics() : openLyrics()));
  $<HTMLButtonElement>("btn-lyrics-close").addEventListener("click", closeLyrics);
  for (const type of ["wheel", "pointerdown"]) {
    list.addEventListener(type, () => { scrolledAt = performance.now(); }, { passive: true });
  }
}
