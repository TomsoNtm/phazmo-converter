export const NOT_A_LINK = "This is not a link. Paste a full address starting with https://";

export interface FriendlyError {
  /** Short sentence for the screen. The raw text belongs in `setDetails`. */
  text: string;
  isAgeGate: boolean;
}

const YOUTUBE = /youtu|arch6|googlevideo|not a bot/i;
const serviceName = (raw: string) => (/soundcloud/i.test(raw) ? "SoundCloud" : YOUTUBE.test(raw) ? "YouTube" : "The site");

const OFFLINE = "No internet connection";
const NETWORK = /network error|error sending request|error decoding|connection (?:was )?(?:reset|refused|aborted|closed|error)|os error 100(?:5[0-9]|6[0-5])|timed out|timeout|\bstalled|did not answer|incomplete/;

/** First match wins, so the narrow rules stand before the wide ones. */
const RULES: [RegExp, string | ((raw: string) => string)][] = [
  [/age-restricted|confirm your age|login_required/, "Age-restricted (18+). Pick the browser where you use YouTube in Settings."],
  // yt-dlp cannot open the cookies of Chrome and Edge since Windows encrypts them per app
  [/dpapi/, "Windows locks the cookies of Chrome and Edge. Switch to Firefox in Settings"],
  [/unsupported url|is not a valid url/, "This link is not supported. Paste a link to a track or a playlist."],
  [/(?:available|blocked it|unavailable) (?:in|from) your (?:country|region|location)|geo.?restrict/, "Not available in your country"],
  [/not a bot|(?:http|error)\D{0,12}429\b|too many requests|rate.?limit/, (raw) => `${serviceName(raw)} is limiting this connection. Wait a few minutes, then Retry`],
  [/(?:http|error|status)\D{0,12}403\b|403:? forbidden/, (raw) => `${serviceName(raw)} refused the download. Wait a few minutes, then Retry`],
  [/(?:http|error)\D{0,12}(?:404|410)\b|video unavailable|private video|video is (?:private|unavailable|not available)|(?:has been|was) removed|no longer available/, "Track not found. It may be private or deleted"],
  [/os error 112\b|no space left|not enough space|disk (?:is )?full/, "The disk is full. Free some space, then Retry"],
  [/os error 32\b|used by another process/, "The file is open in another program. Close it, then Retry"],
  [/output folder|opening output/, "Could not write to the library folder. Check that its drive is connected"],
  [/os error 5\b|access is denied|permission denied/, "Windows refused access to this file or folder"],
  [/audio file not found|file not found on disk|file does not exist|no such file or directory|os error [23]\b/, "The source file was moved or deleted"],
  [/ffmpeg[^]*(?:invalid data found|moov atom not found)/, "The audio file is damaged or incomplete"],
  [/^ffmpeg failed/, "This audio could not be converted"],
  [/getaddrinfo|failed to resolve|name or service not known|dns error|no such host/, "Could not reach this site. Check the link and your internet connection"],
  [/(?:http|error)\D{0,12}5\d\d\b/, (raw) => `${serviceName(raw)} has a problem right now. Try again later`],
  [NETWORK, "The connection was lost or too slow. Check your internet, then try again"],
];

/** Turns a technical error into a short sentence. An unknown error keeps its own words. */
export function friendlyError(error: unknown, online = navigator.onLine !== false): FriendlyError {
  const raw = String(error || "Download error").replace(/^(?:Error: )+/, "").trim();
  const lower = raw.toLowerCase();
  // "No match for ..." quotes a title, which may look like any other error
  const rule = lower.startsWith("no match for") ? undefined : RULES.find(([pattern]) => pattern.test(lower));
  if (rule) {
    if (!online && (NETWORK.test(lower) || /getaddrinfo|failed to resolve|dns error/.test(lower))) return { text: OFFLINE, isAgeGate: false };
    return { text: typeof rule[1] === "string" ? rule[1] : rule[1](raw), isAgeGate: rule === RULES[0] };
  }
  const stripped = raw
    .replace(/\s*See https?:\/\/\S+.*$/i, "")
    .replace(/\s*Use --cookies-from-browser.*$/i, "")
    .replace(/^ERROR:\s*/i, "")
    .trim();
  return { text: stripped.length > 135 ? `${stripped.slice(0, 132)}…` : stripped || "Download error", isAgeGate: false };
}

const FOLDER_GONE = /os error [23]\b|cannot find the (?:path|file) specified|no such file or directory/i;

/** For work on a folder: there a missing path is the folder or its drive, not "the source file". */
export function friendlyFolderError(error: unknown): FriendlyError {
  if (FOLDER_GONE.test(String(error))) return { text: "Folder not found or drive disconnected", isAgeGate: false };
  return friendlyError(error);
}

export interface ResultCounts {
  updated: number;
  skipped?: number;
  failed: number;
  firstError?: string | null;
}

/** One sentence for a finished job on files: what was done, what was not, and the first reason. */
export function resultText(verb: string, r: ResultCounts): string {
  const parts = [`${verb} ${r.updated} ${r.updated === 1 ? "file" : "files"}`];
  if (r.skipped) parts.push(`${r.skipped} skipped`);
  if (r.failed) parts.push(`${r.failed} failed${r.firstError ? `: ${friendlyError(r.firstError).text}` : ""}`);
  return parts.join(" · ");
}
