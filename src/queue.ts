import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { setDetails } from "./details";
import { $, setText } from "./dom";
import { friendlyError } from "./errors";
import { CLOSE_ICON } from "./icons";
import { flip } from "./motion";
import { errorReason, foldText, formatBytes, formatDuration, formatElapsedShort } from "./text";
import type {
  BgQueueItem, DownloadProgressEvent, LibraryTrack, PlaylistEntry, QueueBatch, QueueHold, SourceCandidate, SourceMatch, TrackInfo,
} from "./types";

declare module "./types" {
  interface BgQueueItem {
    /** What the engine does with a running item. */
    stage?: "downloading" | "converting" | "tagging";
  }
}

/** The download queue: its state, the drawer, the engine events and the copy on disk. */
export const queue = {
  items: [] as BgQueueItem[],
  batches: [] as QueueBatch[],
  /** Items of the previous session that wait for Resume. */
  unresumed: [] as BgQueueItem[],
  paused: false,
  hold: null as QueueHold | null,
  /** Next number for item and batch ids. */
  seq: 1,
  /** What the engine works on now. */
  activeIds: [] as string[],
  activeById: new Map<string, BgQueueItem>(),
  batchStartMs: null as number | null,
  /** Last event of every running job, and the same by track for the playlist rows. */
  jobs: new Map<string, DownloadProgressEvent>(),
  trackJobs: new Map<number, DownloadProgressEvent>(),
};

/** What the queue needs from the rest of the app. */
export interface QueueHost {
  concurrency(): number;
  writesPlaylistFile(): boolean;
  fileNameFor(track: TrackInfo): string;
  onStart(): void;
  onProgress(): void;
  /** One engine batch ended, its last events are still in `jobs`. */
  onBatchEnd(): void;
  onFailed(): void;
  /** One engine batch ended; these files are on disk. */
  onSaved(paths: string[]): void;
  onIdle(): void;
  onFinished(error: string | null, onlyCanceled: boolean): void;
  showToast(msg: string, opts?: { type?: "info" | "ok" | "warn" | "error"; key?: string; actionLabel?: string; onAction?: () => void; durationMs?: number; sticky?: boolean }): void;
  playLibraryTrack(item: LibraryTrack): Promise<void>;
  canPickSource(track: TrackInfo): boolean;
  matchSpecOf(track: TrackInfo): string;
  matchLengthOf(track: TrackInfo): number | undefined;
  pickedMatch(cand: SourceCandidate, wantedSec?: number | null): SourceMatch;
  useSourceForTrack(track: TrackInfo, cand: SourceCandidate): Promise<void>;
  replaceFileAudio(path: string, cand: SourceCandidate, spec: string, replaced: string | null, normalize: boolean): Promise<void>;
  openSourcePicker(opts: {
    query: string; wantedSec?: number | null; currentUrl?: string; onPick: (cand: SourceCandidate) => Promise<void>;
  }): void;
  /** Moves the saved file of an unchecked track to the Recycle Bin; true when it is gone.
   * The button has asked already. Without this the cards have no Delete. */
  onDeleteItem?(item: BgQueueItem): Promise<boolean>;
  /** The file that the player plays now; null when it is paused or stopped. `syncQueuePlayingState` tells a change. */
  getPlayingPath?(): string | null;
  /** Opens the Library on a saved file. Without this the cards have no Library button. */
  showInLibrary?(path: string): void;
}
let host: QueueHost;

/** `activeById` cannot tell: a track that is put back leaves it while its batch still runs. */
export const isEngineBusy = () => queue.activeIds.length > 0;

const btnQueueDrawer = $<HTMLButtonElement>("btn-queue-drawer");
const queueLabel = $<HTMLSpanElement>("queue-label");
const queuePillBar = $<HTMLSpanElement>("queue-pill-bar");
const queuePillFill = $<HTMLSpanElement>("queue-pill-fill");
const queueBadge = $<HTMLSpanElement>("queue-badge");
const queueErrorBadge = $<HTMLSpanElement>("queue-error-badge");
/** A badge of its own for tracks to check, if the page has one; else they share the error badge. */
const queueCheckBadge = document.getElementById("queue-check-badge");
const queueBackdrop = $<HTMLDivElement>("queue-backdrop");
export const queueDrawer = $<HTMLElement>("queue-drawer");
const queueSub = $<HTMLDivElement>("queue-sub");
const queueList = $<HTMLDivElement>("queue-list");
const btnQueuePause = $<HTMLButtonElement>("btn-queue-pause");
const btnQueueClose = $<HTMLButtonElement>("btn-queue-close");
let queueLoaded = false; // nothing is saved before the previous queue was read
let quitting = false;
/** The full list that is on the disk. */
interface QueueBase { stamp: string; ids: Set<string>; batches: Set<string> }
let queueBase: QueueBase | null = null;
let lastQueueState = "";
/** An item changed in what only the full list holds. */
let isListStale = false;
let queueSaveTimer: number | null = null;
let queueSaveChain: Promise<void> = Promise.resolve();
const queueResumeBanner = $<HTMLDivElement>("queue-resume-banner");
const queueResumeText = $<HTMLSpanElement>("queue-resume-text");
const queueYtdlpBanner = $<HTMLDivElement>("queue-ytdlp-banner");
const queueYtdlpText = $<HTMLSpanElement>("queue-ytdlp-text");
const btnQueueYtdlp = $<HTMLButtonElement>("btn-queue-ytdlp");
export const openQueueDrawer = () => {
  queueBackdrop.classList.remove("hidden");
  queueDrawer.classList.remove("hidden");
  renderQueueDrawer(true);
};
export const closeQueueDrawer = () => {
  queueBackdrop.classList.add("hidden");
  queueDrawer.classList.add("hidden");
};

type QueueGroup = "attention" | "active" | "done";

/** What needs the user is on top, then what works now; saved files are folded away. */
const groupOf = (it: BgQueueItem): QueueGroup =>
  it.status === "running" || it.status === "queued" ? "active" : it.status === "done" && !needsCheck(it) ? "done" : "attention";

function createGroup(name: string, isFolded = false) {
  const el = document.createElement(isFolded ? "details" : "div");
  el.className = "queue-group hidden";
  const head = document.createElement(isFolded ? "summary" : "div");
  head.className = "queue-group-head";
  const label = document.createElement("span");
  const count = document.createElement("span");
  count.className = "queue-group-count";
  label.append(`${name} `, count);
  const actions = document.createElement("span");
  actions.className = "queue-group-actions";
  head.append(label, actions);
  el.appendChild(head);
  /** Works on the whole group. On the heading of a folded one it must not unfold it. */
  const addAction = (text: string, run: (e: MouseEvent) => void) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "text-btn";
    b.textContent = text;
    b.addEventListener("click", (e) => { e.preventDefault(); e.stopPropagation(); run(e); });
    actions.append(b);
    return b;
  };
  return { el, head, count, addAction };
}
const queueGroups: Record<QueueGroup, ReturnType<typeof createGroup>> = {
  attention: createGroup("Needs a look"),
  active: createGroup("Active"),
  done: createGroup("Saved", true),
};
const btnRetryAll = queueGroups.attention.addAction("Retry all", retryAll);
const btnClearAttention = queueGroups.attention.addAction("Clear", () => {
  queue.items = queue.items.filter((it) => !canRetry(it));
  pruneBatches();
  renderQueueDrawer();
});
/** Two or more downloads are stopped only after a second click, like a Delete on a card. */
const CANCEL_ASK_MS = 5000;
let cancelAllTimer: number | null = null;
function armCancelAll(isAsked: boolean) {
  if (cancelAllTimer !== null) clearTimeout(cancelAllTimer);
  cancelAllTimer = isAsked ? window.setTimeout(() => armCancelAll(false), CANCEL_ASK_MS) : null;
  btnCancelAll.classList.toggle("confirming", isAsked);
  btnCancelAll.textContent = isAsked ? "Confirm Cancel All" : "Cancel all";
}
const isPending = (it: BgQueueItem) => it.status === "queued" || it.status === "running";
const btnCancelAll = queueGroups.active.addAction("Cancel all", (e) => {
  // The second click of a double click is no answer
  if (e.detail > 1) return;
  if (cancelAllTimer === null && queue.items.filter(isPending).length > 1) return armCancelAll(true);
  cancelAll();
});

function cancelAll() {
  armCancelAll(false);
  queue.items.filter(isPending).forEach(cancelItem);
  renderQueueDrawer();
}

/** Only this track stops; the rest of the batch keeps downloading. */
function cancelItem(item: BgQueueItem) {
  item.status = "canceled";
  invoke("cancel_track", { jobId: item.id }).catch(() => {});
}

/** Takes one card away; its file, if any, stays. */
export function dismissQueueItem(item: BgQueueItem) {
  queue.items = queue.items.filter((it) => it !== item);
  pruneBatches();
  renderQueueDrawer();
}

queueGroups.done.addAction("Clear", () => {
  queue.items = queue.items.filter((it) => groupOf(it) !== "done");
  pruneBatches();
  renderQueueDrawer();
});
const doneGroup = queueGroups.done.el as HTMLDetailsElement;

/** Saved a moment ago: the bar still runs to 100% before the card moves to its new group. */
const settling = new Set<string>();
const SETTLE_MS = 240;
const shownGroupOf = (it: BgQueueItem): QueueGroup => (settling.has(it.id) ? "active" : groupOf(it));

function settleCard(item: BgQueueItem, refs: QueueCardRefs) {
  settling.add(item.id);
  window.setTimeout(async () => {
    const isFolded = groupOf(item) === "done" && !(isDoneOpen ?? queue.items.every((it) => groupOf(it) === "done"));
    if (isFolded) await refs.card.animate({ opacity: [1, 0] }, { duration: 120, fill: "forwards" }).finished.then((a) => a.cancel());
    settling.delete(item.id);
    refs.group = undefined;
    refs.sig = "";
    flip(queueList, ".queue-item, .queue-group-head", renderQueueDrawer, 240);
  }, SETTLE_MS);
}
/** Set by a click on the heading; until then the group is open when there is nothing else to see. */
let isDoneOpen: boolean | null = null;
queueGroups.done.head.addEventListener("click", () => { isDoneOpen = !doneGroup.open; });

function renderGroupHeads(counts: Record<QueueGroup, number>) {
  for (const group of Object.keys(queueGroups) as QueueGroup[]) {
    const { el, count } = queueGroups[group];
    el.classList.toggle("hidden", counts[group] === 0);
    setText(count, String(counts[group]));
  }
  // One card has its own Retry
  const retryable = queue.items.filter(canRetry).length;
  btnRetryAll.classList.toggle("hidden", retryable < 2);
  btnClearAttention.classList.toggle("hidden", retryable === 0);
  const isOpen = isDoneOpen ?? counts.active + counts.attention === 0;
  if (doneGroup.open !== isOpen) doneGroup.open = isOpen;
}

type QueueCardRefs = {
  card: HTMLDivElement;
  titleEl: HTMLDivElement;
  subEl: HTMLDivElement;
  actsEl: HTMLDivElement;
  fillEl: HTMLDivElement;
  checkEl?: HTMLDivElement;
  /** Play of a saved file, which turns into Pause while that file plays. */
  playEl?: HTMLButtonElement;
  lastStatus: string;
  lastOutputPath?: string;
  group?: QueueGroup;
  /** Everything the card shows; an equal value needs no DOM work. */
  sig: string;
};
const queueCardMap = new Map<string, QueueCardRefs>();

/** Saved, but the recording may be another version or another song. */
const needsCheck = (it: BgQueueItem) => it.status === "done" && Boolean(it.source?.reasons.length) && !it.source!.confirmed;

const canRetry = (it: BgQueueItem) => it.status === "error" || it.status === "canceled";

/** Failed because YouTube changed something that a newer yt-dlp knows; the engine marks these errors. */
const needsYtdlpUpdate = (it: BgQueueItem) => it.status === "error" && /yt-dlp update recommended/i.test(it.error ?? "");

let isUpdatingYtdlp = false;
async function updateYtdlpAndRetry() {
  if (isUpdatingYtdlp) return;
  isUpdatingYtdlp = true;
  btnQueueYtdlp.disabled = true;
  btnQueueYtdlp.textContent = "Updating…";
  try {
    const version = await invoke<string>("update_ytdlp_now");
    const failed = queue.items.filter(needsYtdlpUpdate);
    failed.forEach(requeueItem);
    resumeQueue();
    host.showToast(`yt-dlp updated to v${version} · retrying ${failed.length} ${failed.length === 1 ? "download" : "downloads"}`, { type: "ok" });
  } catch (err) {
    host.showToast(`yt-dlp was not updated: ${friendlyError(err).text}`, { type: "error" });
  } finally {
    isUpdatingYtdlp = false;
    btnQueueYtdlp.disabled = false;
    btnQueueYtdlp.textContent = "Update yt-dlp & Retry";
    renderQueueDrawer();
  }
}

export function retryAll() {
  const again = queue.items.filter(canRetry);
  again.forEach(requeueItem);
  resumeQueue();
  host.showToast(`Retrying ${again.length} ${again.length === 1 ? "download" : "downloads"}`, { type: "ok" });
}

/** Retry and Resume mean "download now", so they also end a pause. */
function resumeQueue() {
  if (queue.paused) {
    queue.paused = false;
    invoke("set_queue_paused", { paused: false }).catch(() => {});
  }
  renderQueueDrawer();
  if (!isEngineBusy()) pumpBackgroundQueue();
}

/** Put a finished item back in the queue; a new id keeps late events of the old run away from it. */
function requeueItem(item: BgQueueItem) {
  queue.activeById.delete(item.id);
  item.id = `bg-${queue.seq++}`;
  item.status = "queued";
  item.progress = 0;
  item.speedMbps = 0;
  item.stage = undefined;
  item.error = undefined;
  item.willRetry = undefined;
  item.startedAtMs = undefined;
  item.elapsedMs = undefined;
}

function createActionButton(label: string, run: () => void): HTMLButtonElement {
  const b = document.createElement("button");
  b.type = "button"; b.className = "lib-action-btn"; b.textContent = label;
  b.addEventListener("click", run);
  return b;
}

/** The × in the corner of a card. */
function createCloseButton(label: string, run: () => void): HTMLButtonElement {
  const b = document.createElement("button");
  b.type = "button"; b.className = "queue-cancel-btn"; b.innerHTML = CLOSE_ICON;
  b.setAttribute("aria-label", label);
  b.addEventListener("click", run);
  return b;
}

function createLibraryButton(item: BgQueueItem): HTMLButtonElement | null {
  if (!host.showInLibrary || !item.outputPath) return null;
  return createActionButton("Library", () => host.showInLibrary!(item.outputPath!));
}

function renderQueueCardActions(refs: QueueCardRefs, item: BgQueueItem) {
  refs.actsEl.innerHTML = "";
  refs.playEl = undefined;
  if (item.status === "queued" || item.status === "running") {
    refs.actsEl.appendChild(createCloseButton("Cancel download", () => {
      cancelItem(item);
      renderQueueDrawer();
    }));
  } else if (canRetry(item)) {
    const canFind = item.status === "error" && host.canPickSource(item.track) && !["Network", "File problem"].includes(errorReason(item.error));
    if (canFind) refs.actsEl.appendChild(createActionButton("Find Source", () => findSourceForItem(item)));
    refs.actsEl.appendChild(createActionButton("Retry", () => {
      requeueItem(item);
      resumeQueue();
    }));
    refs.actsEl.appendChild(createCloseButton("Remove from the list", () => dismissQueueItem(item)));
  } else if (item.status === "done" && item.outputPath) {
    if (!needsCheck(item)) {
      const bLibrary = createLibraryButton(item);
      if (bLibrary) refs.actsEl.appendChild(bLibrary);
      refs.playEl = createActionButton("Play", () => playSaved(item));
      refs.actsEl.appendChild(refs.playEl);
    }
    refs.actsEl.appendChild(createActionButton("Folder", () => {
      invoke("reveal_in_explorer", { path: item.outputPath }).catch(() => {});
    }));
  }
  refs.checkEl?.remove();
  refs.checkEl = needsCheck(item) ? createCheckRow(item, refs) : undefined;
  if (refs.checkEl) refs.card.insertBefore(refs.checkEl, refs.card.lastElementChild);
  // The file is being written: nothing on the card may touch it until that is done
  if (replacing.has(item)) {
    for (const b of Array.from(refs.card.querySelectorAll("button"))) b.disabled = true;
  }
  refs.lastStatus = cardState(item);
  refs.lastOutputPath = item.outputPath;
}

/** Paths from the engine and from the Library may differ in slashes and letter case. */
const pathKey = (path: string) => path.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();

/** What `syncQueuePlayingState` told last; undefined before it is ever called. */
let toldPlaying: string | null | undefined;
const playingPath = () => (toldPlaying !== undefined ? toldPlaying : host.getPlayingPath?.() ?? null);

function showPlaying(refs: QueueCardRefs, path: string | null) {
  const isPlaying = Boolean(path && refs.playEl && refs.lastOutputPath && pathKey(refs.lastOutputPath) === pathKey(path));
  refs.card.classList.toggle("is-playing", isPlaying);
  if (refs.playEl) setText(refs.playEl, isPlaying ? "Pause" : "Play");
}

/** Call when the player starts, pauses, stops or goes to another file. */
export function syncQueuePlayingState(path: string | null, paused: boolean) {
  toldPlaying = paused ? null : path;
  for (const refs of queueCardMap.values()) showPlaying(refs, toldPlaying);
}

async function playSaved(item: BgQueueItem) {
  try {
    await host.playLibraryTrack(await invoke<LibraryTrack>("get_library_track", { path: item.outputPath }));
  } catch (err) {
    host.showToast(`Playback failed: ${friendlyError(err).text}`, { type: "error" });
  }
}

/** Cards whose audio is being replaced right now. */
const replacing = new Set<BgQueueItem>();
const cardState = (item: BgQueueItem) => `${item.status}${needsCheck(item) ? "?" : ""}${replacing.has(item) ? "~" : ""}`;

/** The match that a Replace from the drawer took over, for its Undo. */
const replacedSources = new Map<string, { id: string; source: SourceMatch }>();

/** The audio from before Replace is back, so the recording has to be checked again. */
export function restoreNeedsCheck(itemId: string, prevSource: SourceMatch): boolean {
  const item = queue.items.find((it) => it.id === itemId);
  if (!item) return false;
  item.source = { ...prevSource, confirmed: false };
  renderQueueDrawer();
  return true;
}

/** `restoreNeedsCheck` for the files that an Undo of an audio edit has brought back. */
export function restoreNeedsCheckForFiles(paths: string[]) {
  for (const key of paths.map(pathKey)) {
    const before = replacedSources.get(key);
    if (!before) continue;
    replacedSources.delete(key);
    restoreNeedsCheck(before.id, before.source);
  }
}

/** Failed track: pick a recording by hand, then download it with the same settings. */
function findSourceForItem(item: BgQueueItem) {
  host.openSourcePicker({
    query: `${item.track.artist} ${item.track.title}`.trim(),
    wantedSec: host.matchLengthOf(item.track),
    onPick: async (cand) => {
      if (item.status !== "error") return;
      try {
        await host.useSourceForTrack(item.track, cand);
      } catch (err) {
        host.showToast(`Switch source failed: ${friendlyError(err).text}`, { type: "error" });
        return;
      }
      requeueItem(item);
      resumeQueue();
    },
  });
}

/** Deletes the file of a card and takes the card away. It stays when the host says no or fails. */
export async function deleteQueueItem(item: BgQueueItem) {
  try {
    if (!(await host.onDeleteItem?.(item))) return;
  } catch (err) {
    host.showToast(`The file was not deleted: ${friendlyError(err).text}`, { type: "error" });
    return;
  }
  dismissQueueItem(item);
}

/** A forgotten question must not turn a later click into a deletion. */
const DELETE_ASK_MS = 5000;

/** Asks on itself: the first click arms it, the second one deletes. */
function createDeleteButton(item: BgQueueItem): HTMLButtonElement {
  const b = document.createElement("button");
  b.type = "button"; b.className = "lib-action-btn danger"; b.textContent = "Delete";
  let timer: number | null = null;
  const ask = (isAsked: boolean) => {
    if (timer !== null) clearTimeout(timer);
    timer = isAsked ? window.setTimeout(() => ask(false), DELETE_ASK_MS) : null;
    b.classList.toggle("confirming", isAsked);
    b.textContent = isAsked ? "Confirm Delete" : "Delete";
  };
  b.addEventListener("click", async (e) => {
    // The second click of a double click is no answer
    if (e.detail > 1) return;
    if (timer === null) return ask(true);
    ask(false);
    b.disabled = true;
    await deleteQueueItem(item);
    b.disabled = false;
  });
  return b;
}

/** What was found instead of the wanted recording, with Play, Keep, Replace and Delete. */
function createCheckRow(item: BgQueueItem, refs: QueueCardRefs): HTMLDivElement {
  const source = item.source!;
  const row = document.createElement("div");
  row.className = "queue-check";
  const text = document.createElement("div");
  text.className = "queue-item-sub";
  const badge = document.createElement("span");
  badge.className = `badge-dup${source.weak ? " is-weak" : ""}`;
  badge.textContent = source.reasons.join(" · ");
  const length = source.durationSec ? ` · ${formatDuration(source.durationSec * 1000)}` : "";
  const wanted = source.wantedSec ? ` (wanted ${formatDuration(source.wantedSec * 1000)})` : "";
  text.append(badge, ` ${source.title}`);
  const where = document.createElement("div");
  where.className = "queue-item-sub";
  where.textContent = `${source.channel}${length}${wanted}`;
  setDetails(text, `${source.title}\n${where.textContent}`);
  const acts = document.createElement("div");
  acts.className = "queue-item-actions";
  const add = (label: string, run: () => void) => {
    const b = document.createElement("button");
    b.type = "button"; b.className = "lib-action-btn"; b.textContent = label;
    b.addEventListener("click", run);
    acts.appendChild(b);
    return b;
  };
  refs.playEl = add("Play", () => playSaved(item));
  add("Keep", async () => {
    source.confirmed = true;
    renderQueueDrawer();
    await invoke("confirm_match", { spec: host.matchSpecOf(item.track), source, replaced: null }).catch(() => {});
  });
  const isEdited = item.trimStartSec !== null || item.trimEndSec !== null || item.fadeInSec !== null || item.fadeOutSec !== null;
  if (!isEdited) {
    add(replacing.has(item) ? "Replacing…" : "Replace", () => {
      host.openSourcePicker({
        query: `${item.track.artist} ${item.track.title}`.trim(),
        wantedSec: source.wantedSec,
        currentUrl: source.url,
        onPick: async (cand) => {
          if (replacing.has(item)) return;
          replacing.add(item);
          renderQueueDrawer();
          try {
            const path = item.outputPath!;
            await host.replaceFileAudio(path, cand, host.matchSpecOf(item.track), source.url, item.normalizeAudio);
            item.source = host.pickedMatch(cand, source.wantedSec);
            replacedSources.set(pathKey(path), { id: item.id, source });
          } catch (err) {
            host.showToast(`Audio was not replaced: ${friendlyError(err).text}`, { type: "error" });
          } finally {
            replacing.delete(item);
          }
          renderQueueDrawer();
        },
      });
    });
  }
  const bLibrary = createLibraryButton(item);
  if (bLibrary) acts.appendChild(bLibrary);
  if (host.onDeleteItem && item.outputPath) acts.appendChild(createDeleteButton(item));
  row.append(text, where, acts);
  return row;
}

function queueHoldText(hold: QueueHold): string {
  if (hold.kind === "offline") return "Waiting for connection · continues on its own";
  const drive = /^[a-z]:/i.exec(hold.path)?.[0].toUpperCase() ?? hold.path;
  return `Disk full · ${formatBytes(hold.freeBytes)} free on ${drive}, needs ${formatBytes(hold.neededBytes)}`;
}

/** Batches with something still to do; the pill and the time left count their items. */
function openBatchIds(): Set<string | undefined> {
  const open = new Set<string | undefined>();
  for (const it of queue.items) if (isPending(it)) open.add(it.batchId);
  return open;
}

/** A running item this far along tells how long one takes. */
const ETA_MIN_PROGRESS = 10;
const ETA_SMOOTH_MS = 5000;
let eta: { ms: number; at: number } | null = null;

/** How long the open downloads still take, from the time that finished and running ones took. Smoothed, or it jumps with every file. */
function etaMs(): number | null {
  const now = performance.now();
  const open = openBatchIds();
  let [doneMs, done, estimateMs, estimates, running, left] = [0, 0, 0, 0, 0, 0];
  for (const it of queue.items) {
    if (!open.has(it.batchId)) continue;
    if (it.status === "done" && it.elapsedMs) {
      doneMs += it.elapsedMs;
      done++;
    } else if (it.status === "queued") left++;
    else if (it.status === "running") {
      running++;
      left += 1 - it.progress / 100;
      if (it.startedAtMs !== undefined && it.progress >= ETA_MIN_PROGRESS) {
        estimateMs += (now - it.startedAtMs) / (it.progress / 100);
        estimates++;
      }
    }
  }
  const perItem = done > 0 ? doneMs / done : estimates > 0 ? estimateMs / estimates : 0;
  if (running === 0 || left <= 0 || perItem <= 0) return (eta = null);
  let ms = (perItem * left) / running;
  if (eta) {
    const passed = now - eta.at;
    const expected = Math.max(0, eta.ms - passed);
    ms = expected + (ms - expected) * (1 - Math.exp(-passed / ETA_SMOOTH_MS));
  }
  eta = { ms, at: now };
  return ms;
}

const etaText = (ms: number) => (ms < 60_000 ? `About ${Math.max(1, Math.ceil(ms / 5000)) * 5}s left` : `About ${Math.round(ms / 60_000)} min left`);

/** Only what the groups below cannot tell. */
function queueNote(running: number, active: number): string {
  if (queue.paused) return running > 0 ? `Pausing · finishing ${running} started` : "Paused";
  if (queue.hold && active > 0) return queueHoldText(queue.hold);
  const ms = etaMs();
  return ms === null ? "" : etaText(ms);
}

/** The engine counts a download up to this percent. Then the file waits for a converter without a word. */
const DOWNLOADED_PCT = 80;
/** News of a running download come several times a second, so an older speed is over. */
const SPEED_STALE_MS = 2000;
const speedSeenAt = new Map<BgQueueItem, number>();
let speedTimer: number | null = null;

/** A speed counts only while its file is still coming in, or the sum grows with every file that waits. */
function noteSpeed(item: BgQueueItem, { stage, progress, speedMbps }: DownloadProgressEvent) {
  item.speedMbps = stage === "downloading" && progress < DOWNLOADED_PCT ? speedMbps : 0;
  if (item.speedMbps > 0) {
    speedSeenAt.set(item, performance.now());
    speedTimer ??= window.setTimeout(dropStaleSpeeds, SPEED_STALE_MS);
  } else speedSeenAt.delete(item);
}

/** The last event before a wait may be throttled away, so silence ends a speed too. */
function dropStaleSpeeds() {
  speedTimer = null;
  const now = performance.now();
  let isDropped = false;
  for (const [item, seenAt] of speedSeenAt) {
    if (now - seenAt < SPEED_STALE_MS) continue;
    speedSeenAt.delete(item);
    item.speedMbps = 0;
    changedIds.add(item.id);
    isDropped = true;
  }
  if (speedSeenAt.size > 0) speedTimer = window.setTimeout(dropStaleSpeeds, SPEED_STALE_MS / 4);
  if (isDropped) renderQueueProgress(false, true);
}

/** "12/48 · 8.4 MB/s" on the button in the header, for the lists that are not finished yet. */
function renderQueuePill(activeCount: number) {
  const isActive = activeCount > 0;
  queuePillBar.classList.toggle("hidden", !isActive);
  queueBadge.classList.toggle("hidden", isActive || queue.unresumed.length === 0);
  if (!isActive) {
    setText(queueLabel, "Downloads");
    return;
  }
  const openBatches = openBatchIds();
  let [total, settled, speed, started] = [0, 0, 0, 0];
  for (const it of queue.items) {
    if (it.status === "canceled" || !openBatches.has(it.batchId)) continue;
    total++;
    if (!isPending(it)) settled++;
    else if (it.status === "running") {
      speed += it.speedMbps;
      started += it.progress / 100;
    }
  }
  const state = queue.paused ? " · Paused" : speed > 0 ? ` · ${speed.toFixed(1)} MB/s` : "";
  setText(queueLabel, `${settled}/${total}${state}`);
  queuePillFill.style.width = `${Math.min(100, ((settled + started) / total) * 100).toFixed(1)}%`;
}

function countStatuses() {
  const counts: Record<BgQueueItem["status"], number> = { queued: 0, running: 0, done: 0, error: 0, canceled: 0 };
  let [outdated, toCheck] = [0, 0];
  for (const it of queue.items) {
    counts[it.status]++;
    if (needsYtdlpUpdate(it)) outdated++;
    if (needsCheck(it)) toCheck++;
  }
  return { ...counts, outdated, toCheck };
}

/** `isOpening`: what was saved behind a closed drawer goes to its place at once. */
export function renderQueueDrawer(isOpening = false) {
  scheduleQueueSave();
  renderQueueProgress(isOpening);
}

/** The same for a running download: percents are not saved, and `listenToQueue` saves a new status. `isPartial` looks only at the cards of items with news. */
export function renderQueueProgress(isOpening = false, isPartial = false) {
  const changed = isPartial ? new Set(changedIds) : null;
  changedIds.clear();
  const { queued, running: runningCount, error: failedCount, outdated: outdatedCount, toCheck: needsCheckCount } = countStatuses();
  const activeCount = queued + runningCount;
  setText(queueBadge, String(queue.unresumed.length));
  renderQueuePill(activeCount);
  // Errors come first on a shared badge; the amber one says "only something to check"
  const isCheckOnShared = !queueCheckBadge && failedCount === 0 && needsCheckCount > 0;
  setText(queueErrorBadge, String(isCheckOnShared ? needsCheckCount : failedCount));
  queueErrorBadge.classList.toggle("is-check", isCheckOnShared);
  queueErrorBadge.classList.toggle("hidden", failedCount === 0 && !isCheckOnShared);
  if (queueCheckBadge) {
    setText(queueCheckBadge, String(needsCheckCount));
    queueCheckBadge.classList.toggle("hidden", needsCheckCount === 0);
  }
  btnQueueDrawer.classList.toggle("has-check", needsCheckCount > 0);
  btnQueueDrawer.classList.toggle("has-active", activeCount > 0);
  setText(btnQueuePause, queue.paused ? "Resume" : "Pause");

  // Skip expensive DOM updates when the Queue Drawer is closed!
  if (queueDrawer.classList.contains("hidden")) return;

  const note = queueNote(runningCount, activeCount);
  setText(queueSub, note);
  queueSub.classList.toggle("hidden", !note);
  queueYtdlpBanner.classList.toggle("hidden", outdatedCount === 0 && !isUpdatingYtdlp);
  queueYtdlpText.textContent = "yt-dlp may be out of date";
  queueResumeBanner.classList.toggle("hidden", queue.unresumed.length === 0);
  queueResumeText.textContent = `${queue.unresumed.length} interrupted ${queue.unresumed.length === 1 ? "download" : "downloads"}`;
  const showPause = activeCount > 0 || queue.paused;
  btnQueuePause.classList.toggle("hidden", !showPause);

  if (queue.items.length === 0) {
    queueCardMap.clear();
    isDoneOpen = null;
    queueList.innerHTML = `<div class="queue-empty">No downloads yet.<br/>Export tracks to run downloads in the background.</div>`;
    return;
  }

  // Clear empty-state placeholder if transitioning from empty -> non-empty
  if (!doneGroup.parentElement) {
    for (const { el, head } of Object.values(queueGroups)) el.replaceChildren(head);
    queueList.replaceChildren(...Object.values(queueGroups).map((g) => g.el));
  }

  const aliveIds = new Set<string>();
  const groupCounts: Record<QueueGroup, number> = { attention: 0, active: 0, done: 0 };
  queue.items.forEach((item) => {
    aliveIds.add(item.id);
    let refs = queueCardMap.get(item.id);
    if (refs && changed && !changed.has(item.id)) {
      groupCounts[shownGroupOf(item)]++;
      return;
    }
    if (!refs) {
      const card = document.createElement("div");
      const top = document.createElement("div");
      top.className = "queue-item-top";
      const meta = document.createElement("div");
      meta.className = "queue-item-meta";
      const titleEl = document.createElement("div");
      titleEl.className = "queue-item-title";
      const subEl = document.createElement("div");
      subEl.className = "queue-item-sub";
      meta.append(titleEl, subEl);
      const actsEl = document.createElement("div");
      actsEl.className = "queue-item-actions";
      top.append(meta, actsEl);
      const bar = document.createElement("div");
      bar.className = "queue-item-bar";
      const fillEl = document.createElement("div");
      fillEl.className = "queue-item-fill";
      bar.appendChild(fillEl);
      card.append(top, bar);
      refs = { card, titleEl, subEl, actsEl, fillEl, lastStatus: "", lastOutputPath: undefined, sig: "" };
      queueCardMap.set(item.id, refs);
    }

    const sig = [
      cardState(item), item.stage, item.progress, item.speedMbps, item.error, item.willRetry, item.elapsedMs, item.outputPath,
      item.customFilename || item.track.title, item.track.artist, item.source?.url,
    ].join("|");
    if (refs.sig === sig) {
      groupCounts[shownGroupOf(item)]++;
      return;
    }
    refs.sig = sig;

    if (refs.group === "active" && item.status === "done" && !isOpening && !settling.has(item.id)) settleCard(item, refs);
    const group = shownGroupOf(item);
    groupCounts[group]++;
    if (refs.group !== group) {
      refs.group = group;
      queueGroups[group].el.appendChild(refs.card);
    }
    refs.card.className = `queue-item is-${item.status}`;
    const title = item.customFilename || item.track.title;
    refs.titleEl.textContent = title;
    const artist = item.track.artist && !foldText(title).includes(foldText(item.track.artist)) ? ` · ${item.track.artist}` : "";
    // The state comes first, so that a long artist cannot cut it off
    const state = document.createElement("span");
    state.className = "queue-item-state";
    if (replacing.has(item)) {
      state.textContent = "Replacing…";
    } else if (item.status === "running") {
      const percent = `${Math.round(item.progress)}%`;
      // After the download there is no speed to show, so the card says what happens instead
      const step = item.stage === "converting" ? "Converting" : item.stage === "tagging" ? "Tagging" : null;
      state.textContent = step ? `${step} · ${percent}` : `${percent}${item.speedMbps > 0 ? ` · ${item.speedMbps.toFixed(1)} MB/s` : ""}`;
    } else if (item.status === "queued") {
      state.textContent = item.willRetry ? "Will retry at the end" : "Waiting";
    } else if (item.status === "done") {
      state.textContent = `Saved ✓${item.elapsedMs ? ` · ${formatElapsedShort(item.elapsedMs)}` : ""}`;
    } else {
      state.textContent = item.status === "canceled" ? "Canceled" : friendlyError(item.error || "Download failed").text;
    }
    refs.subEl.replaceChildren(state, `${item.status === "error" ? "" : ` · ${item.format.toUpperCase()}`}${artist}`);
    // The name may be cut off and the error is shortened
    const isTold = item.status === "error" || item.status === "queued";
    setDetails(refs.subEl, isTold && item.error ? `${title}\n${item.error}` : null);

    if (refs.lastStatus !== cardState(item) || refs.lastOutputPath !== item.outputPath) {
      renderQueueCardActions(refs, item);
    }
    refs.fillEl.style.width = `${item.status === "done" ? 100 : Math.max(0, Math.min(100, item.progress))}%`;
  });

  renderGroupHeads(groupCounts);
  if (cancelAllTimer !== null && activeCount < 2) armCancelAll(false);

  // Remove DOM nodes for cleared items
  for (const [id, refs] of queueCardMap) {
    if (!aliveIds.has(id)) {
      refs.card.remove();
      queueCardMap.delete(id);
    }
  }
  const playing = playingPath();
  for (const refs of queueCardMap.values()) showPlaying(refs, playing);
}

/** Worth keeping after a restart. */
const isUnsettled = (it: BgQueueItem) => it.status !== "done" || needsCheck(it);

/** The items of every batch, for a look at all of them in one pass. */
function itemsByBatch(): (batch: QueueBatch) => BgQueueItem[] {
  const byId = new Map<string | undefined, BgQueueItem[]>();
  for (const list of [queue.unresumed, queue.items]) {
    for (const it of list) {
      const items = byId.get(it.batchId);
      if (items) items.push(it);
      else byId.set(it.batchId, [it]);
    }
  }
  return (batch) => byId.get(batch.id) ?? [];
}
const batchItems = (batch: QueueBatch) => [...queue.unresumed, ...queue.items].filter((it) => it.batchId === batch.id);

/** Forget batches that have nothing left to finish. The playlist file of a running one is written at its end. */
function pruneBatches() {
  const itemsOf = itemsByBatch();
  const running = new Set(queue.activeIds);
  queue.batches = queue.batches.filter((b) => itemsOf(b).some((it) => isUnsettled(it) || running.has(it.id)));
}

export function createQueueBatch(title: string, outputDir: string, order?: PlaylistEntry[]): QueueBatch {
  pruneBatches();
  const batch: QueueBatch = {
    id: `batch-${Date.now()}-${queue.seq++}`, title, outputDir, order,
  };
  queue.batches.push(batch);
  return batch;
}

export const playlistOrder = (tracks: TrackInfo[]): PlaylistEntry[] =>
  tracks.map((t) => ({
    title: t.title, artist: t.artist, permalinkUrl: t.permalinkUrl, fileName: host.fileNameFor(t), durationMs: Math.round(t.durationMs),
  }));

export async function writePlaylistFile(outputDir: string, title: string, entries: PlaylistEntry[]) {
  if (!host.writesPlaylistFile()) return;
  try {
    await invoke("write_playlist_file", { outputDir, title, entries });
  } catch (err) {
    host.showToast(`Could not save the playlist file: ${friendlyError(err).text}`, { type: "warn" });
  }
}

function writeBatchPlaylist(batch: QueueBatch) {
  if (!batch.order) return;
  const saved = new Map(batchItems(batch).filter((it) => it.outputPath).map((it) => [it.track.permalinkUrl, it]));
  writePlaylistFile(batch.outputDir, batch.title, batch.order.map((e) => {
    const it = e.permalinkUrl ? saved.get(e.permalinkUrl) : undefined;
    if (!it) return e;
    const endSec = it.trimEndSec ?? e.durationMs / 1000;
    return { ...e, path: it.outputPath, durationMs: Math.max(0, Math.round((endSec - (it.trimStartSec ?? 0)) * 1000)) };
  }));
}


export async function pumpBackgroundQueue() {
  if (queue.paused || isEngineBusy()) return;
  const first = queue.items.find((it) => it.status === "queued");
  if (!first) {
    host.onIdle();
    renderQueueDrawer();
    return;
  }

  // Send ALL compatible queued tracks at once so Rust's decoupled I/O + CPU pools run a
  // continuous sliding window with ZERO batch-boundary stalls (no waiting for groups of 3)!
  const maxBatch = Math.max(1, host.concurrency());
  const batch = queue.items.filter(
    (it) =>
      it.status === "queued" &&
      it.outputDir === first.outputDir &&
      it.format === first.format &&
      it.quality === first.quality &&
      it.playlistTitle === first.playlistTitle &&
      it.createPlaylistSubfolder === first.createPlaylistSubfolder &&
      it.normalizeAudio === first.normalizeAudio &&
      it.embedArtwork === first.embedArtwork &&
      it.embedMetadata === first.embedMetadata &&
      it.flacCompression === first.flacCompression &&
      it.downloadLyrics === first.downloadLyrics &&
      it.encodingSpeed === first.encodingSpeed &&
      it.ytCookiesBrowser === first.ytCookiesBrowser &&
      it.sponsorblockEnabled === first.sponsorblockEnabled &&
      it.embedWavMarkers === first.embedWavMarkers
  );

  queue.activeIds = batch.map((b) => b.id);
  queue.activeById = new Map<string, BgQueueItem>();
  for (const b of batch) {
    queue.activeById.set(b.id, b);
  }
  queue.batchStartMs = performance.now();
  host.onStart();
  // Keep items as "queued" until Rust actually starts downloading/converting them!
  renderQueueDrawer();

  try {
    await listening;
    await invoke("start_download", {
      request: {
        playlistTitle: first.playlistTitle,
        playlistCover: first.playlistCover,
        tracks: batch.map((b) => ({
          jobId: b.id,
          track: b.track,
          customFilename: b.customFilename,
          trimStartSec: b.trimStartSec,
          trimEndSec: b.trimEndSec,
          fadeInSec: b.fadeInSec,
          fadeOutSec: b.fadeOutSec,
        })),
        outputDir: first.outputDir,
        format: first.format,
        quality: first.quality,
        embedArtwork: first.embedArtwork,
        embedMetadata: first.embedMetadata,
        createPlaylistSubfolder: first.createPlaylistSubfolder,
        concurrency: maxBatch,
        normalizeAudio: first.normalizeAudio,
        flacCompression: first.flacCompression,
        downloadLyrics: first.downloadLyrics,
        encodingSpeed: first.encodingSpeed,
        ytCookiesBrowser: first.ytCookiesBrowser,
        sponsorblockEnabled: first.sponsorblockEnabled,
        embedWavMarkers: first.embedWavMarkers,
      },
    });
  } catch (err) {
    batch.forEach((b) => {
      b.status = "error";
      b.error = String(err);
    });
    host.onFailed();
    queue.activeIds = [];
    queue.activeById.clear();
    renderQueueDrawer();
    pumpBackgroundQueue();
  }
}

/** Connect the drawer buttons. Call once, before the other two. */
export function bindQueue(queueHost: QueueHost) {
  host = queueHost;
  btnQueueDrawer.addEventListener("click", openQueueDrawer);
  btnQueueClose.addEventListener("click", closeQueueDrawer);
  queueBackdrop.addEventListener("click", closeQueueDrawer);
  btnQueuePause.addEventListener("click", () => {
    queue.paused = !queue.paused;
    invoke("set_queue_paused", { paused: queue.paused }).catch(() => {});
    renderQueueDrawer();
    if (!queue.paused) pumpBackgroundQueue();
  });
  btnQueueYtdlp.addEventListener("click", updateYtdlpAndRetry);
  $<HTMLButtonElement>("btn-queue-resume-go").addEventListener("click", () => {
    const n = queue.unresumed.length;
    queue.items.push(...queue.unresumed);
    queue.unresumed = [];
    resumeQueue();
    host.showToast(`Resumed ${n} ${n === 1 ? "download" : "downloads"}`, { type: "ok" });
  });
  $<HTMLButtonElement>("btn-queue-resume-dismiss").addEventListener("click", () => {
    queue.unresumed = [];
    renderQueueDrawer();
  });
}

/** What needs a look is on top. */
function reviewQueue() {
  openQueueDrawer();
  queueList.scrollTop = 0;
}

/** Items that got news since the drawer was drawn. */
const changedIds = new Set<string>();
/** A download waits for this, or its first events could be lost. */
let listening: Promise<unknown> = Promise.resolve();

/** Follow the engine. */
export function listenToQueue(): Promise<unknown> {
  const ready = Promise.all([listenToProgress(), listenToHold(), listenToBatchEnd()]);
  listening = ready.catch(() => {}); // without them the downloads still work
  return ready;
}

const listenToProgress = () =>
  listen<DownloadProgressEvent>("download-progress", (ev) => {
    queue.jobs.set(ev.payload.jobId, ev.payload);
    if (queue.activeById.size > 0) {
      const cur = queue.activeById.get(ev.payload.jobId);
      // "done" wins over a cancel that came too late: the file was saved
      if (cur && (cur.status !== "canceled" || ev.payload.stage === "done")) {
        const oldStatus = cur.status;
        changedIds.add(cur.id);
        cur.progress = ev.payload.progress;
        noteSpeed(cur, ev.payload);
        if (ev.payload.outputPath) cur.outputPath = ev.payload.outputPath;
        if (ev.payload.stage === "downloading" || ev.payload.stage === "converting" || ev.payload.stage === "tagging") {
          if (!cur.startedAtMs) cur.startedAtMs = performance.now();
          cur.status = "running";
          cur.stage = ev.payload.stage;
        } else if (ev.payload.stage === "done") {
          if (cur.startedAtMs && !cur.elapsedMs) cur.elapsedMs = performance.now() - cur.startedAtMs;
          cur.status = "done";
          cur.source = ev.payload.source;
          cur.progress = 100;
        } else if (ev.payload.stage === "queued" || ev.payload.stage === "retry") {
          // Put back by the engine: a lost connection, a full disk, or a second try later
          cur.status = "queued";
          cur.startedAtMs = undefined;
          if (ev.payload.stage === "retry") {
            cur.willRetry = true;
            cur.error = ev.payload.error;
          }
        } else if (ev.payload.stage === "cancelled") {
          cur.status = "canceled";
        } else if (ev.payload.stage === "error") {
          cur.status = "error";
          cur.error = ev.payload.error || "Download failed";
        }
        if (cur.status !== oldStatus) scheduleQueueSave();
        // The drawer is redrawn by the throttled refresh behind host.onProgress()
      }
    }
    host.onProgress();
  });

const listenToHold = () =>
  listen<QueueHold | null>("queue-hold", (ev) => {
    queue.hold = ev.payload;
    if (queue.hold) host.showToast(queueHoldText(queue.hold), { type: "warn", key: "queue-hold" });
    renderQueueDrawer();
    host.onProgress();
  });

const listenToBatchEnd = () =>
  listen<string | null>("download-batch-finished", (ev) => {
    let firstErr: string | null = ev.payload;
    let hadCancelled = false;
    let doneInBatch = 0;
    const savedPaths: string[] = [];
    queue.jobs.forEach((j) => {
      if (j.stage === "error" && !firstErr) firstErr = j.error || "Track download failed";
      if (j.stage === "cancelled") hadCancelled = true;
    });
    if (isEngineBusy()) {
      const batchIdSet = new Set(queue.activeIds);
      for (const cur of queue.items) {
        if (!batchIdSet.has(cur.id)) continue;
        if (cur.status === "running" || cur.status === "queued") {
          // Every track reports its own result, so one still open here never finished
          cur.status = "error";
          cur.error = ev.payload || "Download did not finish";
          firstErr = firstErr || cur.error;
        }
      }
      let finishedCount = 0;
      let errInBatch = 0;
      let toCheck = 0;
      for (const cur of queue.items) {
        if (!batchIdSet.has(cur.id)) continue;
        if (cur.status !== "canceled") finishedCount++;
        if (cur.status === "done") {
          doneInBatch++;
          if (needsCheck(cur)) toCheck++;
          if (cur.outputPath) savedPaths.push(cur.outputPath);
        }
        else if (cur.status === "error") errInBatch++;
      }
      const elapsedBatch = queue.batchStartMs ? performance.now() - queue.batchStartMs : 0;
      if (elapsedBatch > 0 && doneInBatch > 0) {
        const needsLook = errInBatch > 0 || toCheck > 0;
        const parts = [`${doneInBatch - toCheck} saved`];
        if (toCheck > 0) parts.push(`${toCheck} to check`);
        if (errInBatch > 0) parts.push(`${errInBatch} failed`);
        const msg = finishedCount > 1 ? parts.join(" · ") : toCheck > 0 ? "Saved, but check if it is the right recording" : `Saved track in ${formatElapsedShort(elapsedBatch)}`;
        host.showToast(msg, {
          type: needsLook ? "warn" : "ok",
          sticky: finishedCount > 1,
          ...(needsLook ? { actionLabel: "Review", durationMs: 10_000, onAction: reviewQueue } : {}),
        });
      }
      queue.batches
        .filter((b) => queue.items.some((it) => it.batchId === b.id && batchIdSet.has(it.id)))
        .forEach((b) => {
          if (!batchItems(b).some((it) => it.status === "queued")) writeBatchPlaylist(b);
        });
      host.onBatchEnd();
      queue.activeIds = [];
      queue.activeById.clear();
      queue.batchStartMs = null;
      queue.jobs.clear();
      pruneBatches();
      renderQueueDrawer();
      host.onSaved(savedPaths);

      if (firstErr) host.onFailed();
      const hasMore = !queue.paused && queue.items.some((it) => it.status === "queued");
      if (hasMore) {
        pumpBackgroundQueue();
        return;
      }
    }

    host.onFinished(firstErr, hadCancelled && doneInBatch === 0);
  });

// Unfinished queue on disk: the full list is written when tracks are added, later only what changed
const LEGACY_QUEUE_KEY = "phazmo_saved_queue_v1";
interface QueueState {
  stamp: string;
  /** Tracks of the full list that are saved or removed. */
  gone: string[];
  status: Record<string, Pick<BgQueueItem, "status" | "error" | "outputPath" | "source">>;
  batches: Omit<QueueBatch, "order">[];
}

function scheduleQueueSave() {
  if (queueSaveTimer === null) queueSaveTimer = window.setTimeout(saveQueue, 1000);
}

function saveQueue() {
  if (queueSaveTimer !== null) { clearTimeout(queueSaveTimer); queueSaveTimer = null; }
  if (quitting || !queueLoaded) return; // already saved; quitting cancels the running tracks
  const items = [...queue.unresumed, ...queue.items].filter(isUnsettled);
  if (items.length === 0 && queue.batches.length === 0) {
    if (queueBase) queueSaveChain = queueSaveChain.then(() => invoke<void>("clear_saved_queue")).catch(() => {});
    queueBase = null;
    lastQueueState = "";
    return;
  }

  let base: string | null = null;
  const old = queueBase;
  if (!old || isListStale || items.some((it) => !old.ids.has(it.id)) || queue.batches.some((b) => !old.batches.has(b.id))) {
    const stamp = `${Date.now()}-${queue.seq}`;
    base = packQueue(stamp, items, queue.batches);
    isListStale = false;
    queueBase = { stamp, ids: new Set(items.map((it) => it.id)), batches: new Set(queue.batches.map((b) => b.id)) };
  }
  const alive = new Set(items.map((it) => it.id));
  const state: QueueState = {
    stamp: queueBase!.stamp,
    gone: [...queueBase!.ids].filter((id) => !alive.has(id)),
    status: Object.fromEntries(
      items
        .filter((it) => it.status !== "queued" && it.status !== "running")
        .map(({ id, status, error, outputPath, source }) => [id, { status, error, outputPath, source }])
    ),
    batches: queue.batches.map(({ order, ...rest }) => rest),
  };
  const text = JSON.stringify(state);
  if (base === null && text === lastQueueState) return;
  lastQueueState = text;
  queueSaveChain = queueSaveChain
    .then(() => invoke<void>("save_queue", { base, state: text }))
    .catch((err) => {
      // Start over with the full list next time
      console.warn("Queue was not saved", err);
      queueBase = null;
      lastQueueState = "";
    });
}

/**
 * A collection folder was renamed or moved: downloads that go into it, and saved files in it, follow. Without this Resume
 * would make the old folder again.
 */
export function renameQueueFolder(oldDir: string, newDir: string) {
  const from = pathKey(oldDir);
  const name = newDir.replace(/[\\/]+$/, "").split(/[\\/]/).pop()!;
  const isInside = (path: string) => pathKey(path) === from || pathKey(path).startsWith(`${from}/`);
  const moved = (path: string) => newDir.replace(/[\\/]+$/, "") + path.slice(oldDir.replace(/[\\/]+$/, "").length);
  /** The folder that the engine makes for a playlist; it cleans the name like this. */
  const playlistDir = (outputDir: string, title: string) =>
    `${pathKey(outputDir)}/${title.trim().replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").replace(/ {2,}/g, " ").replace(/[ .]+$/, "").toLowerCase()}`;
  for (const it of [...queue.items, ...queue.unresumed]) {
    if (it.createPlaylistSubfolder && it.playlistTitle && playlistDir(it.outputDir, it.playlistTitle) === from) it.playlistTitle = name;
    else if (isInside(it.outputDir)) it.outputDir = moved(it.outputDir);
    if (it.outputPath && isInside(it.outputPath)) it.outputPath = moved(it.outputPath);
  }
  for (const batch of queue.batches) {
    if (playlistDir(batch.outputDir, batch.title) === from) batch.title = name;
    else if (isInside(batch.outputDir)) batch.outputDir = moved(batch.outputDir);
  }
  isListStale = true;
  saveQueue();
  renderQueueDrawer();
}

/** Covers of local files are large data URLs and repeat, so each is stored once. */
function packQueue(stamp: string, items: BgQueueItem[], batches: QueueBatch[]): string {
  const covers = new Map<string, number>();
  const pack = (url?: string) => {
    if (!url?.startsWith("data:")) return url;
    if (!covers.has(url)) covers.set(url, covers.size);
    return `cover:${covers.get(url)}`;
  };
  const packed = items.map((it) => ({
    ...it, progress: 0, speedMbps: 0,
    track: { ...it.track, artworkUrl: pack(it.track.artworkUrl), artworkUrlHiRes: pack(it.track.artworkUrlHiRes) },
  }));
  return JSON.stringify({ stamp, items: packed, batches, covers: [...covers.keys()] });
}

interface SavedQueue {
  items: BgQueueItem[];
  batches: QueueBatch[];
  /** What is on the disk, when this session can go on from it. */
  base?: QueueBase;
  stateText?: string;
}

async function loadSavedQueue(): Promise<SavedQueue> {
  const legacy = localStorage.getItem(LEGACY_QUEUE_KEY);
  if (legacy) return { items: JSON.parse(legacy) as BgQueueItem[], batches: [] };
  const [baseText, stateText] = await invoke<[string | null, string | null]>("load_queue");
  if (!baseText) return { items: [], batches: [] };
  const base = JSON.parse(baseText) as { stamp: string; items: BgQueueItem[]; batches: QueueBatch[]; covers: string[] };
  const unpack = (url?: string) => (url?.startsWith("cover:") ? base.covers[Number(url.slice(6))] : url);
  let state: QueueState | null = null;
  try {
    state = stateText ? (JSON.parse(stateText) as QueueState) : null;
  } catch {}
  if (state?.stamp !== base.stamp) state = null; // belongs to an older list
  const onDisk = { stamp: base.stamp, ids: new Set(base.items.map((it) => it.id)), batches: new Set(base.batches.map((b) => b.id)) };
  const gone = new Set(state?.gone);
  const items = base.items.filter((it) => !gone.has(it.id));
  items.forEach((it) => {
    it.track.artworkUrl = unpack(it.track.artworkUrl);
    it.track.artworkUrlHiRes = unpack(it.track.artworkUrlHiRes);
    if (state) {
      Object.assign(it, { status: "queued", error: undefined }, state.status[it.id]);
    }
  });
  const batches = base.batches
    .map((b) => ({ ...b, ...state?.batches.find((s) => s.id === b.id) }))
    .filter((b) => !state || state.batches.some((s) => s.id === b.id));
  return { items, batches, base: onDisk, stateText: state ? stateText! : "" };
}

/** Saved items keep their ids, or the full list with its covers would be written again at every start. */
function reserveIds(items: BgQueueItem[]) {
  const taken = new Set(queue.items.map((it) => it.id));
  const numbers = items.map((it) => Number(/^bg-(\d+)$/.exec(it.id)?.[1] ?? 0));
  queue.seq = numbers.reduce((next, n) => Math.max(next, n + 1), queue.seq);
  items.forEach((it, i) => {
    if (numbers[i] === 0 || taken.has(it.id)) it.id = `bg-${queue.seq++}`;
    taken.add(it.id);
  });
}

/** Read the queue of the previous session; nothing is saved before this ends. */
export async function restoreQueue() {
  window.addEventListener("beforeunload", saveQueue);
  await listen("app-quitting", () => {
    saveQueue();
    quitting = true;
  });

  try {
    const saved = await loadSavedQueue();
    const canceledCount = saved.items.filter((it) => it.status === "canceled").length;
    const items = saved.items.filter((it) => it.status !== "canceled" || canceledCount > 1);
    reserveIds(items);
    items.forEach((it) => { it.startedAtMs = undefined; });
    queue.batches = saved.batches;
    // Failed, canceled and unchecked tracks come back as they were; the rest waits for Resume
    const finished = (it: BgQueueItem) => it.status !== "queued" && it.status !== "running";
    queue.items.unshift(...items.filter(finished));
    queue.unresumed = items.filter((it) => !finished(it));
    queue.unresumed.forEach((it) => { it.status = "queued"; });
    pruneBatches();
    queueBase = saved.base ?? null;
    lastQueueState = saved.stateText ?? "";
    queueLoaded = true;
    saveQueue();
    if (localStorage.getItem(LEGACY_QUEUE_KEY)) {
      await queueSaveChain;
      if (queueBase || items.length === 0) localStorage.removeItem(LEGACY_QUEUE_KEY);
    }
  } catch (err) {
    console.warn("Saved queue could not be read", err);
  }
  queueLoaded = true;
  renderQueueDrawer();
}
