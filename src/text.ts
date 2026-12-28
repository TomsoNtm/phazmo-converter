import type { DuplicateStatus } from "./types";

/** Plain reason for a failed download; anything unknown stays "Other". */
export function errorReason(error = ""): string {
  const e = error.toLowerCase();
  if (/no match for|safe match/.test(e)) return "No match";
  if (/age-restricted|confirm your age/.test(e)) return "Age-restricted";
  if (/drm[- ]protected|video unavailable|private video|not available|no audio stream/.test(e)) return "Unavailable";
  if (/output folder|finished file|ffmpeg|os error|disk|access is denied|not found on disk|audio file not found/.test(e)) return "File problem";
  if (/network|timed out|timeout|connection|sending request|error decoding|not a bot|did not answer|stalled|incomplete|too many requests|forbidden|http(?: error)? (?:403|429|5\d\d)/.test(e)) return "Network";
  return "Other";
}

export function isSupportedStreamingUrl(text: string): boolean {
  const s = text.trim().toLowerCase();
  if (!s.startsWith("http://") && !s.startsWith("https://")) return false;
  return [
    "soundcloud.com/", "on.soundcloud.com/", "snd.sc/",
    "open.spotify.com/", "youtube.com/", "youtu.be/", "music.youtube.com/",
    "bandcamp.com/", "music.apple.com/", "tidal.com/", "deezer.com/",
    "mixcloud.com/", "tiktok.com/", "vimeo.com/", "twitch.tv/",
  ].some((d) => s.includes(d));
}

export function extractUrlsFromText(raw: string): string[] {
  const tokens = raw.split(/[\s\r\n]+/).map((s) => s.trim()).filter(Boolean);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const rawTok of tokens) {
    const tok = rawTok.replace(/^[<(\["'`]+/, "").replace(/[>)\]"'`.,;!?]+$/, "");
    if ((tok.startsWith("http://") || tok.startsWith("https://")) && !seen.has(tok)) {
      seen.add(tok);
      out.push(tok);
    }
  }
  return out;
}

/** The address in a text that is one link: opens spotify: links and adds a missing https://. */
export function toLink(text: string): string | null {
  const s = text.trim();
  const spotify = /^spotify:(track|playlist|album):([A-Za-z0-9]+)$/i.exec(s);
  if (spotify) return `https://open.spotify.com/${spotify[1].toLowerCase()}/${spotify[2]}`;
  if (/^https?:\/\/\S+$/i.test(s)) return s;
  if (!/^(?:[\w-]+\.)+[a-z]{2,}(?::\d+)?(?:[/?#]\S*)?$/i.test(s)) return null;
  // "mr.kitty" alone is a name, not an address
  const link = `https://${s}`;
  return /^www\.|\//i.test(s) || isSupportedStreamingUrl(`${link}/`) ? link : null;
}

/** Every link in a pasted text. */
export function linksInText(text: string): string[] {
  const urls = extractUrlsFromText(text);
  if (urls.length > 0) return urls;
  return text.split(/\s+/).map(toLink).filter((u) => u !== null);
}

export function sanitizeFilenameClient(name: string): string {
  return name.replace(/[<>:"/\\|?*]/g, "_").replace(/\s+/g, " ").trim().replace(/\.+$/, "").trim();
}

export function formatDuration(ms: number): string {
  const totalSec = Math.floor(ms / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins}:${secs.toString().padStart(2, "0")}`;
}

export function formatSec(sec: number, showTenths = false): string {
  const clamped = Math.max(0, sec);
  const hours = Math.floor(clamped / 3600);
  const remAfterHours = clamped - hours * 3600;
  const mins = Math.floor(remAfterHours / 60);
  if (showTenths) {
    const rem = remAfterHours - mins * 60;
    const whole = Math.floor(rem);
    const tenths = Math.floor((rem - whole) * 10);
    if (hours > 0) {
      return `${hours}:${mins.toString().padStart(2, "0")}:${whole.toString().padStart(2, "0")}.${tenths}`;
    }
    return `${mins}:${whole.toString().padStart(2, "0")}.${tenths}`;
  }
  const secs = Math.floor(remAfterHours % 60);
  if (hours > 0) {
    return `${hours}:${mins.toString().padStart(2, "0")}:${secs.toString().padStart(2, "0")}`;
  }
  return `${mins}:${secs.toString().padStart(2, "0")}`;
}

/** Time with milliseconds, for exact trim points. */
export function formatMs(sec: number): string {
  const ms = Math.round(Math.max(0, sec) * 1000);
  const pad = (n: number, len = 2) => String(n).padStart(len, "0");
  const hours = Math.floor(ms / 3_600_000);
  const mins = Math.floor(ms / 60_000) % 60;
  const tail = `${pad(Math.floor(ms / 1000) % 60)}.${pad(ms % 1000, 3)}`;
  return hours > 0 ? `${hours}:${pad(mins)}:${tail}` : `${mins}:${tail}`;
}

export function formatElapsedShort(ms: number): string {
  const s = Math.max(0.1, ms / 1000);
  if (s < 60) return `${s.toFixed(1)}s`;
  const m = Math.floor(s / 60);
  if (m >= 60) return `${Math.floor(m / 60)}h ${m % 60}m`;
  const rem = Math.floor(s % 60);
  return `${m}m ${rem}s`;
}

export function formatBytes(bytes: number): string {
  const mb = bytes / (1024 * 1024);
  if (mb < 1) return `${Math.round(mb * 1024)} KB`;
  return mb < 1000 ? `${mb.toFixed(1)} MB` : `${(mb / 1024).toFixed(1)} GB`;
}

export function parseTimeString(raw: string): number | null {
  const s = raw.trim().replace(",", ".");
  if (!s) return null;
  if (s.includes(":")) {
    const parts = s.split(":").map((p) => Number(p.trim()));
    if (parts.some((n) => !Number.isFinite(n) || n < 0)) return null;
    if (parts.length === 2) return parts[0] * 60 + parts[1];
    if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
    return null;
  }
  const num = Number(s);
  return Number.isFinite(num) && num >= 0 ? num : null;
}

export function dupLabel(status: DuplicateStatus): string {
  if (status === "in_playlist") return "Duplicate";
  if (status === "in_folder") return "In Folder";
  if (status === "in_archive") return "Downloaded";
  return "";
}

/** Lowercase text without accents, so "Żółw" and "zolw" compare equal. */
export function foldText(s: string): string {
  return s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/ł/g, "l").trim();
}

const CLEAN_TITLE_RE = /\s*[\(\[]\s*(official\s+(music\s+)?video|official\s+audio|official\s+lyric\s+video|official\s+visualizer|music\s+video|lyric\s+video|lyrics|visualizer|full\s+audio|audio|video|hd|hq|4k|8k|1080p|explicit|clean\s+version|original\s+mix)\s*[\)\]]/gi;
export function cleanMusicTitleClient(raw: string): string {
  return raw.replace(CLEAN_TITLE_RE, "").replace(/\s{2,}/g, " ").trim().replace(/[-|·]+$/, "").trim();
}

export function parseFilenamePreviewClient(stem: string, tpl: string): Record<string, string> {
  const norm = tpl
    .replace(/%artist%/gi, "{artist}")
    .replace(/%title%/gi, "{title}")
    .replace(/%album%/gi, "{album}")
    .replace(/%year%/gi, "{year}")
    .replace(/%track%/gi, "{track}");
  const tokenRe = /\{(artist|title|album|year|track)\}/gi;
  const fields: string[] = [];
  let pattern = "^";
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(norm)) !== null) {
    pattern += norm.slice(last, m.index).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    fields.push(m[1].toLowerCase());
    pattern += "(.+?)";
    last = m.index + m[0].length;
  }
  if (fields.length === 0) return {};
  pattern += norm.slice(last).replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "$";
  const lastIdx = pattern.lastIndexOf("(.+?)");
  if (lastIdx >= 0) pattern = pattern.slice(0, lastIdx) + "(.+)" + pattern.slice(lastIdx + 5);
  try {
    const match = new RegExp(pattern).exec(stem.trim());
    if (!match) return {};
    const out: Record<string, string> = {};
    fields.forEach((f, i) => {
      const val = (match[i + 1] || "").trim();
      if (val) out[f] = val;
    });
    return out;
  } catch {
    return {};
  }
}
