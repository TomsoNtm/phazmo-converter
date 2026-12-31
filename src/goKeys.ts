/** Two-key shortcuts: G, then the letter of a place. No DOM here. */
export type GoPlace = "home" | "library";

const PLACES: Record<string, GoPlace> = { d: "home", l: "library" };
/** The second key has to come within this time. */
const WAIT_MS = 1200;

type Key = Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey" | "repeat">;

export class GoKeys {
  private startedAt = -Infinity;

  /** `isFree`: no text field has the focus and no window is open. A place, or "wait" after the G; null when the key means something else. */
  press(e: Key, isFree: boolean, nowMs: number): GoPlace | "wait" | null {
    const isWaiting = nowMs - this.startedAt <= WAIT_MS;
    // A key that is held down repeats the G, which is not a new one
    if (e.repeat && isWaiting) return null;
    this.startedAt = -Infinity;
    if (!isFree || e.repeat || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return null;
    const key = e.key.toLowerCase();
    if (isWaiting && Object.hasOwn(PLACES, key)) return PLACES[key];
    if (key !== "g") return null;
    this.startedAt = nowMs;
    return "wait";
  }
}
