/** Window with recordings from YouTube to choose from, each with Play. */
import { invoke } from "@tauri-apps/api/core";
import { $ } from "./dom";
import { friendlyError } from "./errors";
import { PAUSE_ICON, PLAY_ICON, SPINNER } from "./icons";
import { previewBlobUrl } from "./localAudio";
import { formatDuration, toSourceUrl } from "./text";
import type { ResolveResult, SourceCandidate, StreamCandidate, TrackInfo } from "./types";

interface SourcePickerHost {
  volume(): number;
  pauseOtherPlayers(): void;
  showToast(msg: string, opts?: { type?: "info" | "ok" | "warn" | "error"; key?: string }): void;
}
let host: SourcePickerHost;

export interface SourcePickerOptions {
  query: string;
  wantedSec?: number | null;
  currentUrl?: string | null;
  /** Heading of the window */
  title?: string;
  onPick: (cand: SourceCandidate) => void;
}

const modal = $<HTMLDivElement>("source-modal");
const heading = $<HTMLDivElement>("source-modal-title");
const sub = $<HTMLDivElement>("source-modal-sub");
const list = $<HTMLDivElement>("source-list");
const input = $<HTMLInputElement>("source-input");
const goButton = $<HTMLButtonElement>("btn-source-go");

/** Recordings this close in length are most likely the same version. */
const SAME_LENGTH_SEC = 2;

let searchSeq = 0;
let current: SourcePickerOptions | null = null;
let preview: { button: HTMLButtonElement; trackId: number; audio: HTMLAudioElement | null; url: string | null } | null = null;

export const isSourcePickerOpen = () => !modal.classList.contains("hidden");

export function closeSourcePicker() {
  modal.classList.add("hidden");
  searchSeq++;
  stopPreview();
}

export function pauseSourcePreview() {
  preview?.audio?.pause();
}

function setPlayState(button: HTMLButtonElement, state: "play" | "loading" | "pause") {
  button.innerHTML = { play: PLAY_ICON, loading: SPINNER, pause: PAUSE_ICON }[state];
}

function stopPreview() {
  if (!preview) return;
  const { button, trackId, audio, url } = preview;
  preview = null;
  setPlayState(button, "play");
  audio?.pause();
  if (url) URL.revokeObjectURL(url);
  invoke("discard_preview_cache", { trackId }).catch(() => {});
}

/** The preview cache needs a number for a track, and a candidate has only the id of its video. */
function cacheIdOf(videoId: string): number {
  let id = 0;
  for (const letter of videoId) id = (id * 131 + letter.charCodeAt(0)) % 9_007_199_254_740;
  return id + 1;
}

function trackOf(cand: SourceCandidate): TrackInfo {
  const stream: StreamCandidate = {
    kind: "transcoding", protocol: "progressive", codec: "original", bitrateKbps: 160,
    url: `ytdlp::${cand.url}`, badge: "YT Custom", isOriginalDownload: false,
  };
  return {
    id: cacheIdOf(cand.id), title: cand.title, rawTitle: cand.title, artist: cand.channel, uploader: cand.channel,
    durationMs: cand.durationSec * 1000, permalinkUrl: cand.url, bestStream: stream, streams: [stream],
    duplicateStatus: "none", suggestedFilename: cand.title,
  };
}

async function togglePreview(cand: SourceCandidate, button: HTMLButtonElement) {
  if (preview?.button === button) {
    const { audio } = preview;
    if (!audio) return stopPreview(); // a second click while it loads
    if (!audio.paused) return audio.pause();
    host.pauseOtherPlayers();
    await audio.play().catch(() => {});
    return;
  }
  stopPreview();
  const track = trackOf(cand);
  const mine = (preview = { button, trackId: track.id, audio: null as HTMLAudioElement | null, url: null as string | null });
  setPlayState(button, "loading");
  try {
    const buf = await invoke<ArrayBuffer>("load_audio_preview", { track });
    if (preview !== mine) return;
    mine.url = previewBlobUrl(buf);
    const audio = (mine.audio = new Audio(mine.url));
    audio.volume = host.volume();
    audio.addEventListener("play", () => setPlayState(button, "pause"));
    audio.addEventListener("pause", () => setPlayState(button, "play"));
    host.pauseOtherPlayers();
    await audio.play();
  } catch (err) {
    if (preview !== mine) return;
    stopPreview();
    host.showToast(`Preview: ${friendlyError(err).text}`, { type: "error", key: "source-preview" });
  }
}

function showMessage(text: string) {
  const row = document.createElement("div");
  row.className = "bt-prev-row";
  row.textContent = text;
  list.replaceChildren(row);
}

function createRow(cand: SourceCandidate, opts: SourcePickerOptions): HTMLDivElement {
  const isCurrent = Boolean(opts.currentUrl) && opts.currentUrl!.includes(cand.id);
  const row = document.createElement("div");
  row.className = `source-item${isCurrent ? " is-current" : ""}`;

  const play = document.createElement("button");
  play.type = "button";
  play.className = "track-play-btn source-play";
  play.setAttribute("aria-label", `Play ${cand.title}`);
  setPlayState(play, "play");
  play.addEventListener("click", () => togglePreview(cand, play));

  const pick = document.createElement("button");
  pick.type = "button";
  pick.className = "source-pick";
  pick.disabled = isCurrent;
  const thumb = document.createElement("img");
  thumb.className = "source-thumb";
  thumb.alt = "";
  // An empty address would load the page itself
  if (cand.thumbnail) thumb.src = cand.thumbnail;
  const meta = document.createElement("span");
  meta.className = "source-meta";
  const title = document.createElement("span");
  title.className = "source-title";
  title.textContent = cand.title;
  const info = document.createElement("span");
  info.className = "source-sub";
  for (const label of [isCurrent && "Current", cand.isYtm && "YT Music"]) {
    if (!label) continue;
    const tag = document.createElement("span");
    tag.className = "source-tag";
    tag.textContent = label;
    info.append(tag, " ");
  }
  info.append([cand.channel, cand.durationSec > 0 && formatDuration(cand.durationSec * 1000)].filter(Boolean).join(" · "));
  meta.append(title, info);
  pick.append(thumb, meta);
  if (opts.wantedSec && cand.durationSec > 0) {
    const off = Math.round(cand.durationSec - opts.wantedSec);
    const isSame = Math.abs(off) <= SAME_LENGTH_SEC;
    const badge = document.createElement("span");
    badge.className = `length-badge${isSame ? "" : " is-off"}`;
    badge.textContent = off === 0 ? "Same length" : `${off > 0 ? "+" : "−"}${Math.abs(off)} s`;
    pick.appendChild(badge);
  }
  pick.addEventListener("click", () => {
    closeSourcePicker();
    opts.onPick(cand);
  });
  row.append(play, pick);
  return row;
}

function setStatus(text: string, isError = false) {
  sub.textContent = text;
  sub.classList.toggle("is-error", isError);
}

const isLink = (text: string) => /^https?:\/\//i.test(text.trim());

function syncGoButton() {
  goButton.textContent = isLink(input.value) ? "Use URL" : "Search";
}

export function openSourcePicker(opts: SourcePickerOptions) {
  if (!opts.query) return;
  heading.textContent = opts.title ?? "Switch Audio Source";
  input.value = opts.query;
  syncGoButton();
  current = opts;
  modal.classList.remove("hidden");
  search(opts.query);
}

async function search(query: string) {
  const opts = current!;
  stopPreview();
  const seq = ++searchSeq;
  goButton.disabled = false;
  setStatus(`Searching YouTube for "${query}"…`);
  list.replaceChildren();
  try {
    const found = await invoke<SourceCandidate[]>("search_yt_sources", { query });
    if (seq !== searchSeq) return;
    if (found.length === 0) {
      setStatus(`No YouTube matches for "${query}"`);
      showMessage("Check the spelling, or paste a link above.");
      return;
    }
    setStatus(opts.wantedSec
      ? `Select a YouTube match · wanted length ${formatDuration(opts.wantedSec * 1000)}`
      : `Select a YouTube match (${found.length} found)`);
    list.replaceChildren(...found.map((cand) => createRow(cand, opts)));
    list.scrollTop = 0;
  } catch (err) {
    if (seq !== searchSeq) return;
    setStatus("Search failed", true);
    showMessage(friendlyError(err).text);
  }
}

/** Takes a pasted link like a click on a row. Its page is read first, because the track needs the title and the length.
 * With a wanted length the recording is shown first, so that the difference is seen before it is taken. */
async function pickLink(text: string) {
  const opts = current!;
  const link = toSourceUrl(text);
  if (!link) return setStatus("Paste a link to one YouTube video or SoundCloud track", true);
  const seq = ++searchSeq;
  // Also drops the message of a search that found nothing
  if (!list.querySelector(".source-item")) list.replaceChildren();
  goButton.disabled = true;
  setStatus("Opening the link…");
  try {
    const { kind, tracks: [track] } = await invoke<ResolveResult>("resolve_url", { url: link });
    if (seq !== searchSeq) return;
    if (kind !== "track" || !track) throw "This link is not a single track.";
    const isShortLink = !/^https:\/\/(?:www\.youtube|soundcloud)\.com\//.test(link);
    const cand: SourceCandidate = {
      id: String(track.id), title: track.rawTitle || track.title, channel: track.uploader || track.artist,
      durationSec: track.durationMs / 1000, thumbnail: track.artworkUrl ?? "", url: isShortLink ? track.permalinkUrl : link,
    };
    if (opts.wantedSec && opts.wantedSec > 0 && cand.durationSec > 0) {
      stopPreview();
      goButton.disabled = false;
      setStatus(`Click the recording to use it · wanted length ${formatDuration(opts.wantedSec * 1000)}`);
      list.replaceChildren(createRow(cand, opts));
      return;
    }
    closeSourcePicker();
    opts.onPick(cand);
  } catch (err) {
    if (seq !== searchSeq) return;
    goButton.disabled = false;
    setStatus(friendlyError(err).text, true);
    if (!list.querySelector(".source-item")) showMessage("Search for a song, or paste another link above.");
  }
}

export function bindSourcePicker(pickerHost: SourcePickerHost) {
  host = pickerHost;
  $<HTMLButtonElement>("btn-source-close").addEventListener("click", closeSourcePicker);
  input.addEventListener("input", syncGoButton);
  // The query of the search stands there: typing replaces it, another click or End adds a word
  input.addEventListener("focus", () => input.select());
  input.addEventListener("mousedown", (e) => {
    if (document.activeElement === input) return;
    e.preventDefault(); // the click would put the caret into the selected text
    input.focus();
  });
  $<HTMLFormElement>("source-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text || goButton.disabled) return;
    if (isLink(text)) pickLink(text);
    else search(text);
  });
  modal.addEventListener("click", (e) => { if (e.target === modal) closeSourcePicker(); });
}
