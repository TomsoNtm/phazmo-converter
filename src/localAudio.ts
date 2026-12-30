/** Local audio and covers from the Rust `phazmo-media` scheme (local_media.rs), which streams a file in parts.
 * Where a later edit of the file must not touch the player, small files play from a Blob. */
import { convertFileSrc } from "@tauri-apps/api/core";
import type { LibraryTrack } from "./types";

export const STREAM_MIN_BYTES = 24 * 1024 * 1024;
export const shouldStream = (item: LibraryTrack) => item.sizeBytes >= STREAM_MIN_BYTES;

/** Play starts from the beginning of the selection when less than this is left. */
export const PLAY_AGAIN_SEC = 0.02;

/** `v` pins the file version: after a change on disk the old URL fails instead of mixing two versions. */
export type DiskAudio = Pick<LibraryTrack, "path" | "sizeBytes" | "modifiedMs">;
export const localStreamUrl = (item: DiskAudio) =>
  `${convertFileSrc(item.path, "phazmo-media")}?v=${item.modifiedMs}-${item.sizeBytes}`;

/** The small cover of a file. `v` makes it a new address, and so a new picture, after every change of the file. */
export const thumbUrl = (item: DiskAudio) =>
  `${convertFileSrc("thumb", "phazmo-media")}?path=${encodeURIComponent(item.path)}&v=${item.modifiedMs}-${item.sizeBytes}`;

/** Files known to have no cover are not asked for it again. */
const withoutThumb = new Set<string>();
/**
 * The cover as an `<img>`, or null when the file is known to have none; `onMissing` runs when that turns out later.
 * `start` may put off the loading.
 */
export function createThumb(item: DiskAudio, onMissing: (img: HTMLImageElement) => void, start = (load: () => void) => load()): HTMLImageElement | null {
  const url = thumbUrl(item);
  if (withoutThumb.has(url)) return null;
  const img = document.createElement("img");
  img.alt = "";
  img.draggable = false;
  img.decoding = "async";
  img.loading = "lazy";
  img.onerror = () => {
    withoutThumb.add(url);
    onMissing(img);
  };
  start(() => { img.src = url; });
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
