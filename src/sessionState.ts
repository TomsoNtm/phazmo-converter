/** What the app remembers between starts. A broken or full storage never stops the app. */

export interface PlayerSession {
  trackPath: string;
  positionSec: number;
  contextLabel: string;
  contextDir: string;
  contextPlaylistId: string | null;
  contextAllTracks: boolean;
  savedAtMs: number;
  /** What was added to Up Next by hand, in its order. */
  upNextPaths?: string[];
}

const SESSION_KEY = "phazmo_session_v1";
const SIDEBAR_KEY = "phazmo_lib_sidebar_collapsed";
const TOOLS_KEY = "phazmo_lib_tools_open";

const isTime = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n >= 0;

/** Only the known fields, or null when one of them is wrong. */
function parseSession(value: unknown): PlayerSession | null {
  if (typeof value !== "object" || value === null) return null;
  const { trackPath, positionSec, contextLabel, contextDir, contextPlaylistId, contextAllTracks, savedAtMs, upNextPaths } =
    value as Record<string, unknown>;
  if (typeof trackPath !== "string" || trackPath === "" || !isTime(positionSec) || !isTime(savedAtMs)) return null;
  if (typeof contextLabel !== "string" || typeof contextDir !== "string" || typeof contextAllTracks !== "boolean") return null;
  if (contextPlaylistId !== null && typeof contextPlaylistId !== "string") return null;
  const session: PlayerSession = { trackPath, positionSec, contextLabel, contextDir, contextPlaylistId, contextAllTracks, savedAtMs };
  // A broken Up Next is not a reason to forget the song
  if (Array.isArray(upNextPaths)) session.upNextPaths = upNextPaths.filter((p): p is string => typeof p === "string" && p !== "");
  return session;
}

function write(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {}
}

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

/** A session with a wrong value is not written, so the last good one stays. */
export function savePlayerSession(session: PlayerSession): void {
  const valid = parseSession(session);
  if (valid) write(SESSION_KEY, JSON.stringify(valid));
}

export function loadPlayerSession(): PlayerSession | null {
  try {
    return parseSession(JSON.parse(read(SESSION_KEY) ?? "null"));
  } catch {
    return null;
  }
}

export function clearPlayerSession(): void {
  try {
    localStorage.removeItem(SESSION_KEY);
  } catch {}
}

export const loadSidebarCollapsed = (): boolean => read(SIDEBAR_KEY) === "1";
export const saveSidebarCollapsed = (v: boolean): void => write(SIDEBAR_KEY, v ? "1" : "0");
export const loadToolsOpen = (): boolean => read(TOOLS_KEY) === "1";
export const saveToolsOpen = (v: boolean): void => write(TOOLS_KEY, v ? "1" : "0");
