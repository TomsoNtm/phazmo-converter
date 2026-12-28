import { invoke } from "@tauri-apps/api/core";
import { $ } from "./dom";
import { friendlyError } from "./errors";
import { formatSec } from "./text";
import type { TrackInfo } from "./types";

/** Chapters window: pick one part of a long recording, or save many as own files. */
export interface Chapter {
  title: string;
  artist?: string | null;
  startSec: number;
  endSec: number;
}

export interface ChaptersHost {
  deckTrack(): TrackInfo | null;
  durationSec(): number;
  pick(track: TrackInfo, chapter: Chapter): void;
  /** `chosen` are indexes into `all`. */
  exportAll(track: TrackInfo, all: Chapter[], chosen: number[]): Promise<void>;
}
let host: ChaptersHost;

const modal = $<HTMLDivElement>("chapters-modal");
const sub = $<HTMLDivElement>("chapters-sub");
const list = $<HTMLDivElement>("chapters-list");
const tools = $<HTMLDivElement>("chapters-tools");
const pasteBox = $<HTMLDivElement>("chapters-paste");
const pasteText = $<HTMLTextAreaElement>("chapters-text");
const btnExport = $<HTMLButtonElement>("btn-chapters-export");

interface ChapterList { from: string; chapters: Chapter[]; chosen: Set<number> }
/** Lists of this session by recording, so a pasted one is still there after the window was closed. */
const lists = new Map<string, ChapterList>();
let track: TrackInfo | null = null;
let shown: ChapterList | null = null;
let scanSeq = 0;

const LONG_RECORDING_MS = 300_000;
const streamUrl = (t: TrackInfo) => t.bestStream?.url ?? "";

/** Long recordings only. A matched song is one song, whatever its length. */
export const canHaveChapters = (t: TrackInfo): boolean =>
  t.durationMs > LONG_RECORDING_MS && Boolean(t.bestStream) && !streamUrl(t).startsWith("ytmatch::");

/** Page to read chapters from; a local file has none. */
export function pageUrlOf(t: TrackInfo): string | null {
  const url = streamUrl(t).startsWith("ytdlp::") ? streamUrl(t).slice("ytdlp::".length) : t.permalinkUrl;
  return !streamUrl(t).startsWith("local::") && /^https?:\/\//.test(url) ? url : null;
}

const listKey = (t: TrackInfo) => `${t.id}|${streamUrl(t)}`;

function close() {
  scanSeq++;
  modal.classList.add("hidden");
}

function showMessage(text: string) {
  list.innerHTML = `<div class="bt-prev-row"><span></span></div>`;
  (list.querySelector("span") as HTMLElement).textContent = text;
}

function showPaste(isOpen: boolean) {
  pasteBox.classList.toggle("hidden", !isOpen);
  list.classList.toggle("hidden", isOpen);
  if (isOpen) pasteText.focus();
}

function syncExportButton() {
  const n = shown?.chosen.size ?? 0;
  const isAll = Boolean(shown) && n === shown!.chapters.length;
  btnExport.textContent = isAll ? `EXPORT ALL (${n})` : `EXPORT ${n}`;
  btnExport.disabled = n === 0;
}

function render(next: ChapterList | null) {
  shown = next;
  tools.classList.toggle("hidden", !next);
  btnExport.classList.toggle("hidden", !next);
  if (!next) return;
  showPaste(false);
  sub.textContent = `${next.chapters.length} chapters ${next.from} · click a name to trim to it`;
  list.innerHTML = "";
  next.chapters.forEach((ch, idx) => {
    const row = document.createElement("div");
    row.className = "source-item";
    row.innerHTML = `<label class="check-row"><input type="checkbox" /><span class="check-box"></span></label><button type="button" class="chapter-pick"><span class="source-title"></span><span class="source-sub"></span></button>`;
    const cb = row.querySelector("input") as HTMLInputElement;
    cb.checked = next.chosen.has(idx);
    cb.addEventListener("change", () => {
      if (cb.checked) next.chosen.add(idx); else next.chosen.delete(idx);
      syncExportButton();
    });
    (row.querySelector(".source-title") as HTMLElement).textContent = `${idx + 1}. ${ch.artist ? `${ch.artist} - ` : ""}${ch.title}`;
    (row.querySelector(".source-sub") as HTMLElement).textContent =
      `${formatSec(ch.startSec)} → ${formatSec(ch.endSec)} · ${formatSec(ch.endSec - ch.startSec)}`;
    (row.querySelector(".chapter-pick") as HTMLElement).addEventListener("click", () => {
      if (track && host.deckTrack() === track) host.pick(track, ch);
      close();
    });
    list.appendChild(row);
  });
  syncExportButton();
}

function remember(t: TrackInfo, from: string, chapters: Chapter[]): ChapterList {
  const made = { from, chapters, chosen: new Set(chapters.map((_, i) => i)) };
  lists.set(listKey(t), made);
  return made;
}

export async function openChapters() {
  const t = host.deckTrack();
  if (!t) return;
  const seq = ++scanSeq;
  track = t;
  pasteText.value = "";
  modal.classList.remove("hidden");
  const known = lists.get(listKey(t)) ?? null;
  render(known);
  if (known) return;
  showPaste(false);
  const url = pageUrlOf(t);
  if (!url) {
    sub.textContent = "Paste the times of this recording";
    showPaste(true);
    return;
  }
  sub.textContent = "Scanning chapters…";
  showMessage("Detecting chapters…");
  try {
    const res = await invoke<{ source: "chapters" | "description" | "none"; chapters: Chapter[] }>("detect_track_chapters", { url });
    if (seq !== scanSeq) return;
    if (res.chapters.length > 0) {
      render(remember(t, res.source === "description" ? "from the description" : "found", res.chapters));
    } else {
      sub.textContent = "No chapters on this page · paste the times instead";
      showPaste(true);
    }
  } catch (err) {
    if (seq !== scanSeq) return;
    sub.textContent = "Chapter scan failed";
    showMessage(friendlyError(err).text);
  }
}

async function usePastedTimes() {
  if (!track) return;
  const t = track;
  const chapters = await invoke<Chapter[]>("parse_chapter_list", { text: pasteText.value, durationSec: host.durationSec() });
  if (track !== t) return;
  if (chapters.length === 0) {
    sub.textContent = "At least two lines with a rising time are needed, like 12:30 Artist - Title";
    return;
  }
  render(remember(t, "from your list", chapters));
}

export function bindChapters(chaptersHost: ChaptersHost) {
  host = chaptersHost;
  $<HTMLButtonElement>("btn-chapters").addEventListener("click", openChapters);
  $<HTMLButtonElement>("btn-chapters-close").addEventListener("click", close);
  modal.addEventListener("click", (e) => { if (e.target === modal) close(); });
  $<HTMLButtonElement>("btn-chapters-paste").addEventListener("click", () => showPaste(!shown || pasteBox.classList.contains("hidden")));
  $<HTMLButtonElement>("btn-chapters-use").addEventListener("click", usePastedTimes);
  const chooseAll = (isOn: boolean) => {
    if (!shown) return;
    shown.chosen = new Set(isOn ? shown.chapters.map((_, i) => i) : []);
    render(shown);
  };
  $<HTMLButtonElement>("btn-chapters-all").addEventListener("click", () => chooseAll(true));
  $<HTMLButtonElement>("btn-chapters-none").addEventListener("click", () => chooseAll(false));
  btnExport.addEventListener("click", async () => {
    if (!shown || !track || host.deckTrack() !== track) return;
    const { chapters, chosen } = shown;
    close();
    await host.exportAll(track, chapters, [...chosen].sort((a, b) => a - b));
  });
}
