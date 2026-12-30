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
import { startUsage, stopUsage } from "./usage";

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
  lastElapsed: "",
  /** Last event of every running job, and the same by track for the playlist rows. */
  jobs: new Map<string, DownloadProgressEvent>(),
  trackJobs: new Map<number, DownloadProgressEvent>(),
  /** Shows only failed items; a reason and a batch narrow it further. */
  filter: null as { batchId?: string; reason?: string; check?: boolean } | null,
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
const queueBackdrop = $<HTMLDivElement>("queue-backdrop");
export const queueDrawer = $<HTMLElement>("queue-drawer");
const queueSub = $<HTMLDivElement>("queue-sub");
const queueList = $<HTMLDivElement>("queue-list");
const btnQueuePause = $<HTMLButtonElement>("btn-queue-pause");
const btnQueueClear = $<HTMLButtonElement>("btn-queue-clear");
const btnQueueClose = $<HTMLButtonElement>("btn-queue-close");
let queueLoaded = false; // nothing is saved before the previous queue was read
let quitting = false;
/** The full list that is on the disk. */
interface QueueBase { stamp: string; ids: Set<string>; batches: Set<string> }
let queueBase: QueueBase | null = null;
let lastQueueState = "";
let queueSaveTimer: number | null = null;
let queueSaveChain: Promise<void> = Promise.resolve();
const btnQueueRetryFailed = $<HTMLButtonElement>("btn-queue-retry-failed");
const btnQueueFilterFailed = $<HTMLButtonElement>("btn-queue-filter-failed");
const btnQueueClearFailed = $<HTMLButtonElement>("btn-queue-clear-failed");
const queueResumeBanner = $<HTMLDivElement>("queue-resume-banner");
const queueResumeText = $<HTMLSpanElement>("queue-resume-text");
const queueCanceledBanner = $<HTMLDivElement>("queue-canceled-banner");
const queueCanceledText = $<HTMLSpanElement>("queue-canceled-text");
const queueYtdlpBanner = $<HTMLDivElement>("queue-ytdlp-banner");
const queueYtdlpText = $<HTMLSpanElement>("queue-ytdlp-text");
const btnQueueYtdlp = $<HTMLButtonElement>("btn-queue-ytdlp");
const queueHeadActions = $<HTMLDivElement>("queue-head-actions");
const queueSummaries = $<HTMLDivElement>("queue-summaries");
export const openQueueDrawer = () => {
  queueBackdrop.classList.remove("hidden");
  queueDrawer.classList.remove("hidden");
  renderQueueDrawer(true);
  startUsage();
};
export const closeQueueDrawer = () => {
  queueBackdrop.classList.add("hidden");
  queueDrawer.classList.add("hidden");
  stopUsage();
};

type QueueGroup = "running" | "waiting" | "attention" | "done";

/** What needs the user or works now is on top; saved files are folded away. */
const groupOf = (it: BgQueueItem): QueueGroup =>
  it.status === "running" ? "running" : it.status === "queued" ? "waiting" : it.status === "done" && !needsCheck(it) ? "done" : "attention";

function createGroup(isFolded: boolean) {
  const el = document.createElement(isFolded ? "details" : "div");
  el.className = "queue-group hidden";
  const head = document.createElement(isFolded ? "summary" : "div");
  head.className = "queue-group-head";
  el.appendChild(head);
  return { el, head };
}
const queueGroups: Record<QueueGroup, ReturnType<typeof createGroup>> = {
  running: createGroup(false),
  waiting: createGroup(false),
  attention: createGroup(false),
  done: createGroup(true),
};
const doneGroup = queueGroups.done.el as HTMLDetailsElement;

/** Saved a moment ago: the bar still runs to 100% before the card moves to its new group. */
const settling = new Set<string>();
const SETTLE_MS = 240;
const shownGroupOf = (it: BgQueueItem): QueueGroup => (settling.has(it.id) ? "running" : groupOf(it));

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
  const names: Record<QueueGroup, string> = { running: "NOW", waiting: "NEXT", attention: "NEEDS A LOOK", done: "READY" };
  for (const group of Object.keys(queueGroups) as QueueGroup[]) {
    const { el, head } = queueGroups[group];
    el.classList.toggle("hidden", counts[group] === 0);
    setText(head, `${names[group]} ${counts[group]}`);
  }
  const isOpen = isDoneOpen ?? counts.running + counts.waiting + counts.attention === 0;
  if (doneGroup.open !== isOpen) doneGroup.open = isOpen;
}

type QueueCardRefs = {
  card: HTMLDivElement;
  titleEl: HTMLDivElement;
  subEl: HTMLDivElement;
  actsEl: HTMLDivElement;
  fillEl: HTMLDivElement;
  checkEl?: HTMLDivElement;
  lastStatus: string;
  lastOutputPath?: string;
  group?: QueueGroup;
  /** Everything the card shows; an equal value needs no DOM work. */
  sig: string;
};
const queueCardMap = new Map<string, QueueCardRefs>();

/** Saved, but the recording may be another version or another song. */
const needsCheck = (it: BgQueueItem) => it.status === "done" && Boolean(it.source?.reasons.length) && !it.source!.confirmed;

const matchesQueueFilter = (it: BgQueueItem, f = queue.filter) =>
  !f ||
  ((!f.batchId || it.batchId === f.batchId) &&
    (f.check ? needsCheck(it) : it.status === "error" && (!f.reason || errorReason(it.error) === f.reason)));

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

/** Failed items the buttons act on: those of the active filter. */
const failedItems = () => queue.items.filter((it) => it.status === "error" && (queue.filter?.check || matchesQueueFilter(it)));

function resumeQueue() {
  renderQueueDrawer();
  if (!isEngineBusy() && !queue.paused) pumpBackgroundQueue();
}

/** Put a finished item back in the queue; a new id keeps late events of the old run away from it. */
function requeueItem(item: BgQueueItem) {
  const batch = queue.batches.find((b) => b.id === item.batchId);
  if (batch) batch.closed = false;
  queue.activeById.delete(item.id);
  item.id = `bg-${queue.seq++}`;
  item.status = "queued";
  item.progress = 0;
  item.speedMbps = 0;
  item.error = undefined;
  item.willRetry = undefined;
  item.startedAtMs = undefined;
  item.elapsedMs = undefined;
}

function renderQueueCardActions(refs: QueueCardRefs, item: BgQueueItem) {
  refs.actsEl.innerHTML = "";
  if (item.status === "queued" || item.status === "running") {
    const bCancel = document.createElement("button");
    bCancel.type = "button"; bCancel.className = "lib-action-btn danger"; bCancel.textContent = "Cancel";
    bCancel.addEventListener("click", () => {
      // Only this track stops; the rest of the batch keeps downloading
      item.status = "canceled";
      invoke("cancel_track", { jobId: item.id }).catch(() => {});
      renderQueueDrawer();
    });
    refs.actsEl.appendChild(bCancel);
  } else if (item.status === "error" || item.status === "canceled") {
    const bRetry = document.createElement("button");
    bRetry.type = "button"; bRetry.className = "lib-action-btn"; bRetry.textContent = "Retry";
    bRetry.addEventListener("click", () => {
      requeueItem(item);
      renderQueueDrawer();
      pumpBackgroundQueue();
    });
    const canFind = item.status === "error" && host.canPickSource(item.track) && !["Network", "File problem"].includes(errorReason(item.error));
    if (canFind) {
      const bFind = document.createElement("button");
      bFind.type = "button"; bFind.className = "lib-action-btn"; bFind.textContent = "Find Source";
      bFind.addEventListener("click", () => findSourceForItem(item));
      refs.actsEl.appendChild(bFind);
    }
    refs.actsEl.appendChild(bRetry);
  } else if (item.status === "done" && item.outputPath) {
    if (!needsCheck(item)) {
      const bPlay = document.createElement("button");
      bPlay.type = "button"; bPlay.className = "lib-action-btn"; bPlay.textContent = "Play";
      bPlay.addEventListener("click", () => playSaved(item));
      refs.actsEl.appendChild(bPlay);
    }
    const bOpen = document.createElement("button");
    bOpen.type = "button"; bOpen.className = "lib-action-btn"; bOpen.textContent = "Folder";
    bOpen.addEventListener("click", () => {
      invoke("reveal_in_explorer", { path: item.outputPath }).catch(() => {});
    });
    refs.actsEl.appendChild(bOpen);
  }
  refs.checkEl?.remove();
  refs.checkEl = needsCheck(item) ? createCheckRow(item) : undefined;
  if (refs.checkEl) refs.card.insertBefore(refs.checkEl, refs.card.lastElementChild);
  refs.lastStatus = cardState(item);
  refs.lastOutputPath = item.outputPath;
}

async function playSaved(item: BgQueueItem) {
  try {
    await host.playLibraryTrack(await invoke<LibraryTrack>("get_library_track", { path: item.outputPath }));
  } catch (err) {
    host.showToast(`Playback failed: ${friendlyError(err).text}`, { type: "error" });
  }
}

const cardState = (item: BgQueueItem) => `${item.status}${needsCheck(item) ? "?" : ""}`;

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
        host.showToast(`Switch source failed: ${err}`, { type: "error" });
        return;
      }
      requeueItem(item);
      resumeQueue();
    },
  });
}

/** What was found instead of the wanted recording, with Play, Keep and Replace. */
function createCheckRow(item: BgQueueItem): HTMLDivElement {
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
  };
  add("Play", () => playSaved(item));
  add("Keep", async () => {
    source.confirmed = true;
    renderQueueDrawer();
    await invoke("confirm_match", { spec: host.matchSpecOf(item.track), source, replaced: null }).catch(() => {});
  });
  const isEdited = item.trimStartSec !== null || item.trimEndSec !== null || item.fadeInSec !== null || item.fadeOutSec !== null;
  if (!isEdited) {
    add("Replace", () => {
      host.openSourcePicker({
        query: `${item.track.artist} ${item.track.title}`.trim(),
        wantedSec: source.wantedSec,
        currentUrl: source.url,
        onPick: async (cand) => {
          try {
            await host.replaceFileAudio(item.outputPath!, cand, host.matchSpecOf(item.track), source.url, item.normalizeAudio);
            item.source = host.pickedMatch(cand, source.wantedSec);
          } catch (err) {
            host.showToast(`Audio was not replaced: ${err}`, { type: "error" });
          }
          renderQueueDrawer();
        },
      });
    });
  }
  row.append(text, where, acts);
  return row;
}

function queueHoldText(hold: QueueHold): string {
  if (hold.kind === "offline") return "Waiting for connection · continues on its own";
  const drive = /^[a-z]:/i.exec(hold.path)?.[0].toUpperCase() ?? hold.path;
  return `Disk full · ${formatBytes(hold.freeBytes)} free on ${drive}, needs ${formatBytes(hold.neededBytes)}`;
}

/** "3 saved · 1 failed · 4.1s", with the failed count in red. */
function setCounts(el: HTMLElement, parts: string[], failed: number, time = "") {
  el.textContent = parts.join(" · ");
  if (failed > 0) {
    const count = document.createElement("span");
    count.className = "is-failed-count";
    count.textContent = `${failed} failed`;
    el.append(parts.length > 0 ? " · " : "", count);
  }
  if (time) el.append(`${el.childNodes.length > 0 ? " · " : ""}${time}`);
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
  const isPending = (it: BgQueueItem) => it.status === "queued" || it.status === "running";
  const openBatches = new Set<string | undefined>();
  for (const it of queue.items) if (isPending(it)) openBatches.add(it.batchId);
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
  let outdated = 0;
  for (const it of queue.items) {
    counts[it.status]++;
    if (needsYtdlpUpdate(it)) outdated++;
  }
  return { ...counts, outdated };
}

/** `isOpening`: what was saved behind a closed drawer goes to its place at once. */
export function renderQueueDrawer(isOpening = false) {
  scheduleQueueSave();
  renderQueueProgress(isOpening);
}

/** The same for a running download: percents are not saved, and `listenToQueue` saves a new status. */
export function renderQueueProgress(isOpening = false) {
  const { queued, running: runningCount, done: doneCount, error: failedCount, canceled: canceledCount, outdated: outdatedCount } = countStatuses();
  const activeCount = queued + runningCount;
  setText(queueBadge, String(queue.unresumed.length));
  renderQueuePill(activeCount);
  setText(queueErrorBadge, String(failedCount));
  queueErrorBadge.classList.toggle("hidden", failedCount === 0);
  btnQueueDrawer.classList.toggle("has-active", activeCount > 0);
  setText(btnQueuePause, queue.paused ? "Resume" : "Pause");

  // Skip expensive DOM updates when the Queue Drawer is closed!
  if (queueDrawer.classList.contains("hidden")) return;

  queueCanceledBanner.classList.toggle("hidden", canceledCount < 2);
  queueCanceledText.textContent = `${canceledCount} canceled`;
  queueYtdlpBanner.classList.toggle("hidden", outdatedCount === 0 && !isUpdatingYtdlp);
  if (outdatedCount > 0) queueYtdlpText.textContent = `${outdatedCount} failed · yt-dlp may be out of date`;
  queueResumeBanner.classList.toggle("hidden", queue.unresumed.length === 0);
  queueResumeText.textContent = `${queue.unresumed.length} interrupted ${queue.unresumed.length === 1 ? "download" : "downloads"} saved`;
  renderBatchSummaries();
  if (queue.filter && !queue.items.some((it) => matchesQueueFilter(it))) queue.filter = null;
  const onlyFailed = queue.filter !== null && !queue.filter.check;
  const showPause = activeCount > 0 || queue.paused;
  btnQueuePause.classList.toggle("hidden", !showPause);
  btnQueueRetryFailed.classList.toggle("hidden", failedCount === 0);
  btnQueueClear.classList.toggle("hidden", doneCount === 0 || onlyFailed);
  btnQueueClearFailed.classList.toggle("hidden", !onlyFailed);
  btnQueueFilterFailed.classList.toggle("hidden", failedCount === 0);
  btnQueueFilterFailed.classList.toggle("active", onlyFailed);
  btnQueueFilterFailed.textContent = `Failed ${failedCount}`;
  queueHeadActions.classList.toggle("hidden", !showPause && failedCount === 0 && doneCount === 0);

  if (queue.items.length === 0) {
    queueCardMap.clear();
    queueSub.textContent = queue.paused ? "Paused" : "Idle · drop links anytime";
    isDoneOpen = null;
    queueList.innerHTML = `<div class="queue-empty">Queue is empty.<br/>Export tracks to run downloads in the background.</div>`;
    return;
  }
  const saved = doneCount > 0 ? [`${doneCount} saved`] : [];
  if (queue.paused && runningCount > 0) {
    setCounts(queueSub, [`Pausing · finishing ${runningCount} started`, `${activeCount - runningCount} waiting`], 0);
  } else if (queue.paused) {
    setCounts(queueSub, ["Paused", `${activeCount} waiting`, ...saved], failedCount);
  } else if (queue.hold && activeCount > 0) {
    setCounts(queueSub, [queueHoldText(queue.hold)], 0);
  } else if (activeCount > 0) {
    setCounts(queueSub, [`${activeCount} active`, ...saved], failedCount);
  } else {
    setCounts(queueSub, canceledCount > 0 ? [...saved, `${canceledCount} canceled`] : saved, failedCount, doneCount > 0 ? queue.lastElapsed : "");
  }

  // Clear empty-state placeholder if transitioning from empty -> non-empty
  if (!doneGroup.parentElement) {
    for (const { el, head } of Object.values(queueGroups)) el.replaceChildren(head);
    queueList.replaceChildren(...Object.values(queueGroups).map((g) => g.el));
  }

  const aliveIds = new Set<string>();
  const groupCounts: Record<QueueGroup, number> = { running: 0, waiting: 0, attention: 0, done: 0 };
  queue.items.forEach((item) => {
    aliveIds.add(item.id);
    let refs = queueCardMap.get(item.id);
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

    const visible = matchesQueueFilter(item);
    const sig = [
      cardState(item), visible, item.progress, item.speedMbps, item.error, item.willRetry, item.elapsedMs, item.outputPath,
      item.customFilename || item.track.title, item.track.artist, item.source?.url,
    ].join("|");
    if (refs.sig === sig) {
      if (visible) groupCounts[shownGroupOf(item)]++;
      return;
    }
    refs.sig = sig;

    if (refs.group === "running" && item.status === "done" && !isOpening && !settling.has(item.id)) settleCard(item, refs);
    const group = shownGroupOf(item);
    if (visible) groupCounts[group]++;
    if (refs.group !== group) {
      refs.group = group;
      queueGroups[group].el.appendChild(refs.card);
    }
    refs.card.className = `queue-item is-${item.status}${visible ? "" : " hidden"}`;
    const title = item.customFilename || item.track.title;
    refs.titleEl.textContent = title;
    const artist = item.track.artist && !foldText(title).includes(foldText(item.track.artist)) ? `${item.track.artist} · ` : "";

    if (item.status === "running") {
      const spd = item.speedMbps > 0 ? ` · ${item.speedMbps.toFixed(1)} MB/s` : "";
      refs.subEl.textContent = `${artist}${item.format.toUpperCase()} · ${Math.round(item.progress)}%${spd}`;
    } else if (item.status === "queued") {
      refs.subEl.textContent = `${artist}${item.format.toUpperCase()} · ${item.willRetry ? "Will retry at the end" : "Queued"}`;
    } else if (item.status === "done") {
      const dt = item.elapsedMs ? ` · ${formatElapsedShort(item.elapsedMs)}` : "";
      refs.subEl.textContent = `${artist}${item.format.toUpperCase()} · Saved ✓${dt}`;
    } else if (item.status === "canceled") {
      refs.subEl.textContent = `${artist}${item.format.toUpperCase()} · Canceled`;
    } else {
      refs.subEl.textContent = `${artist}${friendlyError(item.error || "Download failed").text}`;
    }
    // The name may be cut off and the error is shortened
    const isTold = item.status === "error" || item.status === "queued";
    setDetails(refs.subEl, isTold && item.error ? `${title}\n${item.error}` : null);

    if (refs.lastStatus !== cardState(item) || refs.lastOutputPath !== item.outputPath) {
      renderQueueCardActions(refs, item);
    }
    refs.fillEl.style.width = `${item.status === "done" ? 100 : Math.max(0, Math.min(100, item.progress))}%`;
  });

  renderGroupHeads(groupCounts);

  // Remove DOM nodes for cleared items
  for (const [id, refs] of queueCardMap) {
    if (!aliveIds.has(id)) {
      refs.card.remove();
      queueCardMap.delete(id);
    }
  }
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

/** Forget batches whose result was closed and which have nothing left to finish. */
function pruneBatches() {
  const itemsOf = itemsByBatch();
  queue.batches = queue.batches.filter((b) => (!b.closed && b.saved > 0) || itemsOf(b).some(isUnsettled));
}

let summariesSig = "";
function renderBatchSummaries() {
  const itemsOf = itemsByBatch();
  const finished = queue.batches.filter(
    (b) => !b.closed && !itemsOf(b).some((it) => it.status === "queued" || it.status === "running")
  );
  const reports = finished.reverse().map((batch) => {
    const items = itemsOf(batch);
    return {
      batch,
      failed: items.filter((it) => it.status === "error"),
      toCheck: items.filter(needsCheck).length,
      canceled: items.filter((it) => it.status === "canceled").length,
    };
  });
  // Rebuilt only after a change, so a click or the keyboard focus on a chip is not lost
  const sig = JSON.stringify([queue.filter, reports.map((r) => [r.batch.id, r.batch.saved, r.batch.elapsedMs, r.toCheck, r.canceled, r.failed.map((it) => it.error)])]);
  if (sig === summariesSig) return;
  summariesSig = sig;
  queueSummaries.innerHTML = "";
  reports.forEach(({ batch, failed, toCheck, canceled }) => {
    const row = document.createElement("div");
    row.className = "queue-summary";
    const top = document.createElement("div");
    top.className = "queue-item-top";
    const text = document.createElement("div");
    text.className = "queue-item-meta";
    const title = document.createElement("div");
    title.className = "queue-item-title";
    title.textContent = batch.title;
    const sub = document.createElement("div");
    sub.className = "queue-item-sub";
    setCounts(
      sub,
      [
        `${Math.max(0, batch.saved - toCheck)} ready`,
        ...(toCheck > 0 ? [`${toCheck} to check`] : []),
        ...(canceled > 0 ? [`${canceled} canceled`] : []),
      ],
      failed.length,
      batch.elapsedMs > 0 ? formatElapsedShort(batch.elapsedMs) : ""
    );
    text.append(title, sub);
    const close = document.createElement("button");
    close.type = "button"; close.className = "win-btn"; close.setAttribute("aria-label", "Close"); close.innerHTML = CLOSE_ICON;
    close.addEventListener("click", () => {
      batch.closed = true;
      if (queue.filter?.batchId === batch.id) queue.filter = null;
      pruneBatches();
      renderQueueDrawer();
    });
    top.append(text, close);
    row.appendChild(top);

    const chips = document.createElement("div");
    chips.className = "queue-summary-reasons";
    const addChip = (label: string, active: boolean, filter: NonNullable<typeof queue.filter>) => {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = `btn-sec btn-xs${active ? " active" : ""}`;
      chip.textContent = label;
      chip.addEventListener("click", () => {
        queue.filter = active ? null : filter;
        renderQueueDrawer();
      });
      chips.appendChild(chip);
    };
    const isBatchFilter = queue.filter?.batchId === batch.id;
    if (toCheck > 0) {
      addChip(`Check matches ${toCheck}`, isBatchFilter && Boolean(queue.filter?.check), { batchId: batch.id, check: true });
    }
    if (failed.length > 0) {
      const reasons = new Map<string, BgQueueItem[]>();
      failed.forEach((it) => {
        const reason = errorReason(it.error);
        reasons.set(reason, [...(reasons.get(reason) ?? []), it]);
      });
      reasons.forEach((list, reason) => {
        addChip(`${reason} ${list.length}`, isBatchFilter && queue.filter?.reason === reason, { batchId: batch.id, reason });
      });
    }
    if (chips.childElementCount > 0) row.appendChild(chips);
    queueSummaries.appendChild(row);
  });
}

export function createQueueBatch(title: string, outputDir: string, order?: PlaylistEntry[]): QueueBatch {
  pruneBatches();
  const batch: QueueBatch = {
    id: `batch-${Date.now()}-${queue.seq++}`, title, outputDir, order, saved: 0, elapsedMs: 0, closed: false,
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
    host.showToast(`Could not save the playlist file: ${err}`, { type: "warn" });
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
  queue.lastElapsed = "";
  // Keep items as "queued" until Rust actually starts downloading/converting them!
  renderQueueDrawer();

  try {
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
  btnQueueClear.addEventListener("click", () => {
    queue.items = queue.items.filter((it) => it.status !== "done");
    renderQueueDrawer();
  });

  btnQueueClearFailed.addEventListener("click", () => {
    const cleared = new Set(failedItems());
    queue.items = queue.items.filter((it) => !cleared.has(it));
    queue.filter = null;
    pruneBatches();
    renderQueueDrawer();
  });
  btnQueueFilterFailed.addEventListener("click", () => {
    queue.filter = queue.filter && !queue.filter.check ? null : {};
    renderQueueDrawer();
  });
  btnQueueRetryFailed.addEventListener("click", () => {
    const failed = failedItems();
    if (failed.length === 0) return;
    failed.forEach(requeueItem);
    resumeQueue();
    host.showToast(`Retrying ${failed.length} failed ${failed.length === 1 ? "download" : "downloads"}`, { type: "ok" });
  });
  btnQueueYtdlp.addEventListener("click", updateYtdlpAndRetry);
  $<HTMLButtonElement>("btn-queue-canceled-go").addEventListener("click", () => {
    const canceled = queue.items.filter((it) => it.status === "canceled");
    canceled.forEach(requeueItem);
    resumeQueue();
    host.showToast(`Resumed ${canceled.length} downloads`, { type: "ok" });
  });
  $<HTMLButtonElement>("btn-queue-canceled-dismiss").addEventListener("click", () => {
    queue.items = queue.items.filter((it) => it.status !== "canceled");
    pruneBatches();
    renderQueueDrawer();
  });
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

/** Show what needs a look: only that kind when there is one, else the whole list, which has it on top. */
function reviewQueue() {
  const failed = queue.items.some((it) => it.status === "error");
  const toCheck = queue.items.some(needsCheck);
  queue.filter = failed === toCheck ? null : toCheck ? { check: true } : {};
  openQueueDrawer();
  queueList.scrollTop = 0;
}

/** Follow the engine. */
export async function listenToQueue() {
  await listen<DownloadProgressEvent>("download-progress", (ev) => {
    queue.jobs.set(ev.payload.jobId, ev.payload);
    if (queue.activeById.size > 0) {
      const cur = queue.activeById.get(ev.payload.jobId);
      // "done" wins over a cancel that came too late: the file was saved
      if (cur && (cur.status !== "canceled" || ev.payload.stage === "done")) {
        const oldStatus = cur.status;
        cur.progress = ev.payload.progress;
        cur.speedMbps = ev.payload.speedMbps;
        if (ev.payload.outputPath) cur.outputPath = ev.payload.outputPath;
        if (ev.payload.stage === "downloading" || ev.payload.stage === "converting" || ev.payload.stage === "tagging") {
          if (!cur.startedAtMs) cur.startedAtMs = performance.now();
          cur.status = "running";
        } else if (ev.payload.stage === "done") {
          if (cur.startedAtMs && !cur.elapsedMs) cur.elapsedMs = performance.now() - cur.startedAtMs;
          const batch = cur.status !== "done" ? queue.batches.find((b) => b.id === cur.batchId) : undefined;
          if (batch) batch.saved++;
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

  await listen<QueueHold | null>("queue-hold", (ev) => {
    queue.hold = ev.payload;
    if (queue.hold) host.showToast(queueHoldText(queue.hold), { type: "warn", key: "queue-hold" });
    renderQueueDrawer();
    host.onProgress();
  });

  await listen<string | null>("download-batch-finished", (ev) => {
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
        queue.lastElapsed = formatElapsedShort(elapsedBatch);
        const needsLook = errInBatch > 0 || toCheck > 0;
        const parts = [`${doneInBatch - toCheck} ready`];
        if (toCheck > 0) parts.push(`${toCheck} to check`);
        if (errInBatch > 0) parts.push(`${errInBatch} failed`);
        const msg = finishedCount > 1 ? parts.join(" · ") : toCheck > 0 ? "Saved, but check if it is the right recording" : `Saved track in ${queue.lastElapsed}`;
        host.showToast(msg, {
          type: needsLook ? "warn" : "ok",
          sticky: finishedCount > 1,
          ...(needsLook ? { actionLabel: "Review", durationMs: 10_000, onAction: reviewQueue } : {}),
        });
      }
      queue.batches
        .filter((b) => queue.items.some((it) => it.batchId === b.id && batchIdSet.has(it.id)))
        .forEach((b) => {
          b.elapsedMs += elapsedBatch;
          if (!batchItems(b).some((it) => it.status === "queued")) writeBatchPlaylist(b);
        });
      host.onBatchEnd();
      queue.activeIds = [];
      queue.activeById.clear();
      queue.batchStartMs = null;
      queue.jobs.clear();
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
}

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
  if (!old || items.some((it) => !old.ids.has(it.id)) || queue.batches.some((b) => !old.batches.has(b.id))) {
    const stamp = `${Date.now()}-${queue.seq}`;
    base = packQueue(stamp, items, queue.batches);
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
