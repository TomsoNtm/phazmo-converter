/** Two-key shortcuts: G, then the letter of a place. No DOM here. */
export type GoPlace = "home" | "library" | "settings";

const PLACES: Record<string, GoPlace> = { d: "home", l: "library", s: "settings" };
/** The second key has to come within this time. */
const WAIT_MS = 1200;

type Key = Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey" | "repeat">;

export class GoKeys {
  private startedAt = -Infinity;
  /** Told when the wait for the second key starts and ends, for a hint on the screen. */
  onPendingChange?: (active: boolean) => void;
  private isPending = false;
  private pendingTimer: ReturnType<typeof setTimeout> | undefined;

  /** `isFree`: no text field has the focus and no window is open. A place, or "wait" after the G; null when the key means something else. */
  press(e: Key, isFree: boolean, nowMs: number): GoPlace | "wait" | null {
    const result = this.read(e, isFree, nowMs);
    // A held G leaves the wait as it is
    if (result === "wait") this.setPending(true);
    else if (this.startedAt === -Infinity) this.setPending(false);
    return result;
  }

  private setPending(isPending: boolean) {
    if (!this.onPendingChange) return;
    clearTimeout(this.pendingTimer);
    // Without a second key nothing else says that the time is up
    if (isPending) this.pendingTimer = setTimeout(() => this.setPending(false), WAIT_MS);
    if (isPending === this.isPending) return;
    this.isPending = isPending;
    this.onPendingChange(isPending);
  }

  private read(e: Key, isFree: boolean, nowMs: number): GoPlace | "wait" | null {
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
