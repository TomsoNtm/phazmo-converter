/** Local audio and covers from the Rust `phazmo-media` scheme (local_media.rs), which streams a file in parts.
 * Where a later edit of the file must not touch the player, small files play from a Blob. */
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { rememberSeenThumb } from "./coverGrid";
import type { LibraryTrack } from "./types";

export const STREAM_MIN_BYTES = 24 * 1024 * 1024;
export const shouldStream = (item: LibraryTrack) => item.sizeBytes >= STREAM_MIN_BYTES;

/** `v` pins the file version: after a change on disk the old URL fails instead of mixing two versions. */
export type DiskAudio = Pick<LibraryTrack, "path" | "sizeBytes" | "modifiedMs">;
export const localStreamUrl = (item: DiskAudio) =>
  `${convertFileSrc(item.path, "phazmo-media")}?v=${item.modifiedMs}-${item.sizeBytes}`;

let thumbEndpoint = convertFileSrc("thumb", "phazmo-media");
/** Small covers come from the server of thumb_server.rs, whose requests do not wait for the UI thread. The scheme stays as the way out. */
export async function connectThumbServer() {
  try {
    thumbEndpoint = `${await invoke<string>("get_thumb_server_url")}/cover`;
  } catch (err) {
    console.warn("Cover server:", err);
  }
}

/** The small cover of a file. `v` makes it a new address, and so a new picture, after every change of the file: the browser keeps each for good. */
export const thumbUrl = (item: DiskAudio, isSmall = false) =>
  `${thumbEndpoint}?path=${encodeURIComponent(item.path)}&v=${item.modifiedMs}-${item.sizeBytes}${isSmall ? "&s=128" : ""}`;

/** The small cover as a data URL, so equal covers can be told; null when the file has none. Throws when the server cannot answer. */
export async function readThumb(item: DiskAudio): Promise<string | null> {
  const answer = await fetch(thumbUrl(item));
  if (answer.status === 404) return null;
  if (!answer.ok) throw new Error(`Cover: ${answer.status}`);
  const blob = await answer.blob();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

/** Files known to have no cover are not asked for it again. */
const withoutThumb = new Set<string>();
export const hasNoThumb = (url: string) => withoutThumb.has(url);
export const rememberNoThumb = (url: string) => { withoutThumb.add(url); };
/**
 * The cover as an `<img>`, or null when the file is known to have none; `onMissing` runs when that turns out later.
 * `load` may put off the loading.
 */
export function createThumb(item: DiskAudio, onMissing: (img: HTMLImageElement) => void, load = (img: HTMLImageElement, url: string) => { img.src = url; }): HTMLImageElement | null {
  const url = thumbUrl(item);
  if (hasNoThumb(url)) return null;
  const img = document.createElement("img");
  img.alt = "";
  img.draggable = false;
  img.decoding = "async";
  img.onload = () => rememberSeenThumb(url);
  img.onerror = () => {
    rememberNoThumb(url);
    onMissing(img);
  };
  load(img, url);
  return img;
}

/** Lets go of the file and the memory. An empty `src` would load the page itself as audio. */
export function releaseAudio(audio: HTMLAudioElement) {
  audio.removeAttribute("src");
  audio.load();
}

export function createStreamedAudio(item: DiskAudio): HTMLAudioElement {
  const audio = new Audio();
  audio.crossOrigin = "anonymous"; // Must precede src: Web Audio plays silence for media without CORS
  audio.src = localStreamUrl(item);
  return audio;
}

const MIME: Record<string, string> = { mp3: "audio/mpeg", flac: "audio/flac", wav: "audio/wav", opus: "audio/ogg", ogg: "audio/ogg" };
export const createAudioBlobUrl = (buf: ArrayBuffer, ext: string): string =>
  URL.createObjectURL(new Blob([buf], { type: MIME[ext] ?? "audio/mp4" }));

/** Downloaded previews keep the format of their source, which only the first bytes tell. */
export function previewBlobUrl(buf: ArrayBuffer): string {
  const head = new Uint8Array(buf, 0, Math.min(4, buf.byteLength));
  const startsWith = (...bytes: number[]) => bytes.every((b, i) => head[i] === b);
  const type = startsWith(0x1a, 0x45, 0xdf, 0xa3) ? "audio/webm" : startsWith(0x4f, 0x67, 0x67, 0x53) ? "audio/ogg" : "audio/mp4";
  return URL.createObjectURL(new Blob([buf], { type }));
}

/** Waveform bars from 0 to 100, decoded here. Slower than the Rust command, which is asked first. */
export async function decodePeaks(buf: ArrayBuffer, count: number): Promise<number[]> {
  const ac = new AudioContext();
  try {
    const ch = (await ac.decodeAudioData(buf)).getChannelData(0);
    const step = Math.max(1, Math.floor(ch.length / count));
    const stride = Math.max(4, Math.floor(step / 48));
    const peaks = Array.from({ length: count }, (_, i) => {
      let peak = 0;
      for (let j = i * step; j < Math.min(ch.length, (i + 1) * step); j += stride) peak = Math.max(peak, Math.abs(ch[j]));
      return peak;
    });
    const loudest = Math.max(0.001, ...peaks);
    return peaks.map((p) => Math.round((p / loudest) * 100));
  } finally {
    await ac.close().catch(() => {});
  }
}
