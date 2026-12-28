/** BPM and key of whole lists: files that were just downloaded, and the selection in Library. */
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { $ } from "./dom";
import { friendlyError, resultText } from "./errors";

export interface AnalyzedFile {
  path: string;
  bpm: number | null;
  key: string | null;
  camelot: string | null;
}

interface AnalyzeProgress extends AnalyzedFile {
  done: number;
  total: number;
  failed: number;
  error: string | null;
}

interface AnalyzeReport {
  analyzed: number;
  skipped: number;
  failed: number;
  cancelled: boolean;
  firstError: string | null;
}

interface AnalyzeHost {
  isEnabled(): boolean;
  /** Downloads run or wait for their turn. */
  isQueueBusy(): boolean;
  onFile(file: AnalyzedFile): void;
  onListDone(): void;
  showToast(msg: string, opts?: { type?: "info" | "ok" | "warn" | "error"; key?: string }): void;
}
let host: AnalyzeHost;

const row = $<HTMLDivElement>("queue-analyze");
const text = $<HTMLSpanElement>("queue-analyze-text");

/** One list runs at a time, because a cancel stops all of them. */
let run: { kind: "queue" | "list"; stop: boolean; ended: Promise<unknown>; onProgress: (e: AnalyzeProgress) => void } | null = null;
let listWaiting = false;

const cancel = () => { invoke("cancel_analyze_files").catch(() => {}); };

function stopRun() {
  if (!run) return;
  run.stop = true;
  cancel();
}

async function start(kind: "queue" | "list", paths: string[], onProgress: (e: AnalyzeProgress) => void): Promise<AnalyzeReport> {
  const work = invoke<AnalyzeReport>("analyze_files", { paths });
  const mine = { kind, stop: false, ended: work.catch(() => {}), onProgress };
  run = mine;
  try {
    return await work;
  } finally {
    if (run === mine) run = null;
  }
}

// Downloaded files. They wait until the whole queue is finished, so downloads are never slowed down
const waiting = new Set<string>();
let queueDone = 0;
let queueFailed = 0;
let queueError: string | null = null;

function renderRow() {
  const active = run?.kind === "queue" && !run.stop;
  row.classList.toggle("hidden", !active);
  if (active) text.textContent = `Analyzing ${queueDone}/${queueDone + waiting.size}`;
}

function resetQueueRun() {
  waiting.clear();
  queueDone = queueFailed = 0;
  queueError = null;
}

async function runQueue() {
  if (run || listWaiting || waiting.size === 0 || host.isQueueBusy()) return;
  if (!host.isEnabled()) return resetQueueRun();
  const paths = [...waiting];
  const work = start("queue", paths, (e) => {
    if (waiting.delete(e.path)) queueDone++;
    renderRow();
  });
  renderRow();
  try {
    const report = await work;
    queueFailed += report.failed;
    queueError ??= report.firstError;
    // The last events may still be on their way
    if (!report.cancelled) paths.forEach((p) => { if (waiting.delete(p)) queueDone++; });
  } catch (err) {
    host.showToast(`BPM & Key were not analyzed: ${friendlyError(err).text}`, { type: "warn" });
    resetQueueRun();
  }
  renderRow();
  host.onListDone();
  if (waiting.size > 0) {
    runQueue(); // stopped for a download or a list that may be over by now
    return;
  }
  if (queueFailed > 0) {
    host.showToast(resultText("Analyzed", { updated: queueDone - queueFailed, failed: queueFailed, firstError: queueError }), { type: "warn" });
  }
  resetQueueRun();
}

/** New files from the queue. They are measured when nothing is left to download. */
export function analyzeDownloaded(paths: string[]) {
  if (host.isEnabled()) paths.forEach((p) => waiting.add(p));
}

/** Call when the queue starts or ends, and when the setting changes. */
export function syncAnalyzeWithQueue() {
  if (!host.isEnabled()) resetQueueRun();
  if (run?.kind === "queue" && !run.stop && (!host.isEnabled() || host.isQueueBusy())) {
    stopRun();
    renderRow();
  } else runQueue();
}

/** Measure files the user picked. Files with BPM and key are skipped. `stop` ends it early. */
export async function analyzeList(
  paths: string[],
  job: { stop: boolean; onStop?: () => void },
  onProgress: (done: number, total: number, path: string, error: string | null) => void
): Promise<AnalyzeReport> {
  listWaiting = true;
  try {
    while (run) {
      const { ended } = run;
      stopRun();
      renderRow();
      await ended;
    }
    job.onStop = stopRun;
    if (job.stop) return { analyzed: 0, skipped: 0, failed: 0, cancelled: true, firstError: null };
    return await start("list", paths, (e) => onProgress(e.done, e.total, e.path, e.error));
  } finally {
    listWaiting = false;
    runQueue();
  }
}

export async function bindAnalyze(analyzeHost: AnalyzeHost) {
  host = analyzeHost;
  $<HTMLButtonElement>("btn-queue-analyze-stop").addEventListener("click", () => {
    const left = waiting.size;
    const done = queueDone;
    stopRun();
    resetQueueRun();
    renderRow();
    host.showToast(`Stopped · ${done} analyzed · ${left} left`);
  });
  await listen<AnalyzeProgress>("analyze-progress", (ev) => {
    // Skipped files come without values
    if (ev.payload.bpm || ev.payload.camelot) host.onFile(ev.payload);
    // A cancel sent before the list really started was not heard
    if (run?.stop) cancel();
    run?.onProgress(ev.payload);
  });
}
