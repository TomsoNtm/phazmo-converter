/** Media keys and the media panel of Windows. The engine draws the panel (`smtc.rs`); this side tells it what plays. */
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

export interface MediaSong {
  title: string;
  artist: string;
  album?: string;
  /** A file on the disk that holds the cover */
  coverPath?: string | null;
  durationSec?: number;
}
export type MediaButton = "play" | "pause" | "toggle" | "next" | "previous" | "stop";

const send = (command: string, args?: Record<string, unknown>) => { invoke(command, args).catch(() => {}); };

export function syncMediaPlayback(audio: HTMLAudioElement) {
  const positionSec = Number.isFinite(audio.currentTime) ? audio.currentTime : null;
  send("smtc_set_playback", { isPlaying: !audio.paused, positionSec });
}

/** The panel starts every song at its beginning, so the position always follows. */
export function showMediaSong({ title, artist, album, coverPath, durationSec }: MediaSong, audio: HTMLAudioElement) {
  send("smtc_set_metadata", { title, artist, album: album || null, coverPath: coverPath ?? null, durationSec: durationSec || null });
  syncMediaPlayback(audio);
}

export const clearMediaPanel = () => send("smtc_clear");

export const listenToMediaButtons = (onButton: (button: MediaButton) => void) =>
  listen<MediaButton>("smtc-control", (e) => onButton(e.payload));
