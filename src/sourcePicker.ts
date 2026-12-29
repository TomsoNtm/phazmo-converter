/** Window with recordings from YouTube to choose from, each with Play. */
import { invoke } from "@tauri-apps/api/core";
import { $ } from "./dom";
import { friendlyError } from "./errors";
import { PAUSE_ICON, PLAY_ICON, SPINNER } from "./icons";
import { previewBlobUrl } from "./localAudio";
import { formatDuration } from "./text";
import type { SourceCandidate, StreamCandidate, TrackInfo } from "./types";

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

/** Recordings this close in length are most likely the same version. */
const SAME_LENGTH_SEC = 2;

let searchSeq = 0;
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
  play.title = "Listen before you choose";
  play.setAttribute("aria-label", `Play ${cand.title}`);
  setPlayState(play, "play");
  play.addEventListener("click", () => togglePreview(cand, play));

  const pick = document.createElement("button");
  pick.type = "button";
  pick.className = "source-pick";
  pick.disabled = isCurrent;
  pick.title = isCurrent ? "This recording is used now" : "Use this recording";
  const thumb = document.createElement("img");
  thumb.className = "source-thumb";
  thumb.alt = "";
  thumb.src = cand.thumbnail;
  const meta = document.createElement("span");
  meta.className = "source-meta";
  const title = document.createElement("span");
  title.className = "source-title";
  title.textContent = cand.title;
  const info = document.createElement("span");
  info.className = "source-sub";
  info.textContent = `${isCurrent ? "Current · " : ""}${cand.channel}${cand.durationSec > 0 ? ` · ${formatDuration(cand.durationSec * 1000)}` : ""}`;
  meta.append(title, info);
  pick.append(thumb, meta);
  if (opts.wantedSec && cand.durationSec > 0) {
    const off = Math.round(cand.durationSec - opts.wantedSec);
    const isSame = Math.abs(off) <= SAME_LENGTH_SEC;
    const badge = document.createElement("span");
    badge.className = `length-badge${isSame ? "" : " is-off"}`;
    badge.textContent = off === 0 ? "Same length" : `${off > 0 ? "+" : "−"}${Math.abs(off)} s`;
    badge.title = isSame ? "As long as the song you want" : "Another length: this may be a different version";
    pick.appendChild(badge);
  }
  pick.addEventListener("click", () => {
    closeSourcePicker();
    opts.onPick(cand);
  });
  row.append(play, pick);
  return row;
}

export async function openSourcePicker(opts: SourcePickerOptions) {
  if (!opts.query) return;
  stopPreview();
  const seq = ++searchSeq;
  heading.textContent = opts.title ?? "Switch Audio Source";
  sub.textContent = `Searching YouTube matches for "${opts.query}"…`;
  showMessage("Loading candidates…");
  modal.classList.remove("hidden");
  try {
    const found = await invoke<SourceCandidate[]>("search_yt_sources", { query: opts.query });
    if (seq !== searchSeq) return;
    if (found.length === 0) {
      sub.textContent = `No YouTube matches for "${opts.query}"`;
      showMessage("Check the spelling, or paste a link instead.");
      return;
    }
    sub.textContent = opts.wantedSec
      ? `Select a YouTube match · wanted length ${formatDuration(opts.wantedSec * 1000)}`
      : `Select a YouTube match (${found.length} found)`;
    list.replaceChildren(...found.map((cand) => createRow(cand, opts)));
  } catch (err) {
    if (seq !== searchSeq) return;
    sub.textContent = "Search failed";
    showMessage(friendlyError(err).text);
  }
}

export function bindSourcePicker(pickerHost: SourcePickerHost) {
  host = pickerHost;
  $<HTMLButtonElement>("btn-source-close").addEventListener("click", closeSourcePicker);
  modal.addEventListener("click", (e) => { if (e.target === modal) closeSourcePicker(); });
}
