/** Batch Tag Tools window. The preview comes from the same code that later changes the files. */
import { invoke } from "@tauri-apps/api/core";
import { setDetails } from "./details";
import { $ } from "./dom";
import { friendlyError, resultText, type ResultCounts } from "./errors";
import { isYearText } from "./tagEditor";
import type { LibraryTrack } from "./types";

type Mode = "fn2tag" | "tag2fn" | "common" | "clean" | "undo";

type BatchOp =
  | { kind: "tagsFromFilename" | "renameFromTags"; template: string }
  | { kind: "setCommon"; artist: string | null; album: string | null; year: number | null; genre?: string; comment?: string; customCoverPath?: string }
  | { kind: "cleanTitles"; renameFiles: boolean };

interface TagValues { title?: string; artist?: string; album?: string; year?: number; genre?: string; comment?: string; cover?: string; trackNumber?: number }

interface PlannedFile {
  path: string;
  status: "change" | "skip";
  reason: string | null;
  name: string;
  newName: string | null;
  old: TagValues;
  new: TagValues;
}

export interface BatchReport extends ResultCounts {
  undoId: string | null;
  files: { path: string; newPath: string; status: "updated" | "skipped" | "failed"; reason: string | null }[];
}

interface UndoEntry { id: string; action: BatchOp["kind"]; timeMs: number; files: number }

interface BatchTagsHost {
  targets(): LibraryTrack[];
  scopeLabel(count: number): string;
  defaultTemplate(): string;
  confirmDialog(opts: { title: string; detail: string; confirmLabel?: string }): Promise<boolean>;
  showToast(msg: string, opts?: { type?: "info" | "ok" | "warn" | "error"; key?: string; actionLabel?: string; onAction?: () => void; durationMs?: number }): void;
  /** Files that will be renamed must not be open in the player. */
  releaseFiles(paths: string[]): void;
  beginFileEdit(): () => void;
  onChanged(report: BatchReport): Promise<void>;
  /** An image file with the copied cover. Without this there is no Paste Cover. */
  pasteCover?(): Promise<string | null>;
}
let host: BatchTagsHost;

/** How long a message with an Undo button stays. */
export const UNDO_TOAST_MS = 10_000;
const PREVIEW_DELAY_MS = 180;
const SAMPLES = 6;

const modal = $<HTMLDivElement>("batch-tags-modal");
const sub = $<HTMLDivElement>("bt-sub");
const btnApply = $<HTMLButtonElement>("btn-bt-apply");
const tplSection = $<HTMLDivElement>("bt-tpl-section");
const commonSection = $<HTMLDivElement>("bt-common-section");
const cleanSection = $<HTMLDivElement>("bt-clean-section");
const chkCleanRename = $<HTMLInputElement>("chk-bt-clean-rename");
const template = $<HTMLInputElement>("bt-template");
const commonArtist = $<HTMLInputElement>("bt-common-artist");
const commonAlbum = $<HTMLInputElement>("bt-common-album");
const commonYear = $<HTMLInputElement>("bt-common-year");
// Only there when the page has them
const commonGenre = document.getElementById("bt-common-genre") as HTMLInputElement | null;
const commonComment = document.getElementById("bt-common-comment") as HTMLInputElement | null;
const btnPasteCover = document.getElementById("btn-bt-paste-cover") as HTMLButtonElement | null;
const previewBox = $<HTMLDivElement>("bt-preview-box");
const tabs = Array.from(document.querySelectorAll<HTMLButtonElement>(".bt-tab"));

const ACTIONS: Record<BatchOp["kind"], { tab: string; verb: string; question: string }> = {
  tagsFromFilename: { tab: "Filename → Tags", verb: "Updated", question: "Write tags from file names to" },
  renameFromTags: { tab: "Tags → Filename", verb: "Renamed", question: "Rename from tags:" },
  setCommon: { tab: "Set Common", verb: "Updated", question: "Write the common tags to" },
  cleanTitles: { tab: "Clean Titles", verb: "Cleaned", question: "Clean the titles of" },
};

let mode: Mode = "fn2tag";
let applying = false;
/** The pasted cover of Set Common, until the window is opened again. */
let commonCover: string | null = null;

const isBadYear = () => commonYear.value.trim() !== "" && !isYearText(commonYear.value.trim());
const YEAR_ERROR = "Year has to have 4 digits, for example 2003";

export const isBatchTagsOpen = () => !modal.classList.contains("hidden");
export const closeBatchTags = () => modal.classList.add("hidden");

function currentOp(): BatchOp | null {
  if (mode === "fn2tag") return { kind: "tagsFromFilename", template: template.value.trim() };
  if (mode === "tag2fn") return { kind: "renameFromTags", template: template.value.trim() };
  if (mode === "clean") return { kind: "cleanTitles", renameFiles: chkCleanRename.checked };
  if (mode === "undo" || isBadYear()) return null;
  const artist = commonArtist.value.trim() || null;
  const album = commonAlbum.value.trim() || null;
  const year = commonYear.value.trim() ? Number(commonYear.value.trim()) : null;
  // The fields that the page does not have are left out
  const extra = {
    genre: commonGenre?.value.trim() || undefined,
    comment: commonComment?.value.trim() || undefined,
    customCoverPath: commonCover ?? undefined,
  };
  return artist || album || year || Object.values(extra).some(Boolean) ? { kind: "setCommon", artist, album, year, ...extra } : null;
}

const FIELD_NAMES: [keyof TagValues, string][] = [
  ["artist", "artist"], ["title", "title"], ["album", "album"], ["year", "year"], ["genre", "genre"], ["comment", "comment"],
  ["cover", "cover"], ["trackNumber", "track"],
];

function describeChange(file: PlannedFile): string {
  const fields = FIELD_NAMES.filter(([field]) => file.new[field] !== undefined);
  // A cleaned title alone needs no field name
  const onlyTitle = mode === "clean" && fields.length === 1;
  const tags = fields.map(([field, label]) => (onlyTitle ? String(file.new[field]) : `${label}: ${file.new[field]}`));
  // Tags are the subject here; the new name is told only when it is all that changes
  return tags.join(" · ") || (file.newName ?? "");
}

function previewRow(file: PlannedFile): HTMLDivElement {
  const row = document.createElement("div");
  const changes = file.status === "change";
  row.className = `bt-plan-row${changes ? "" : " is-same"}`;
  const cells = [file.name, "→", changes ? describeChange(file) : (file.reason ?? "Nothing to change.").replace(/\.$/, "")];
  cells.forEach((text) => {
    const cell = document.createElement("span");
    cell.textContent = text;
    row.appendChild(cell);
  });
  const details = FIELD_NAMES
    .filter(([field]) => file.new[field] !== undefined)
    .map(([field, label]) => `${label}: ${file.old[field] || "(empty)"} → ${file.new[field]}`);
  if (file.newName) details.push(`${file.name} → ${file.newName}`);
  setDetails(row, changes ? details.join("\n") : `${file.name}\n${file.reason ?? ""}`);
  return row;
}

function showRows(files: PlannedFile[], total: number) {
  const rows = files.map(previewRow);
  if (total > files.length) {
    const row = document.createElement("div");
    row.className = "bt-plan-message";
    row.textContent = `+ ${total - files.length} more`;
    rows.push(row);
  }
  previewBox.replaceChildren(...rows);
}

function showMessage(text: string, isError = false) {
  const row = document.createElement("div");
  row.className = `bt-plan-message${isError ? " is-error" : ""}`;
  row.textContent = text;
  previewBox.replaceChildren(row);
}

function setCount(count: number, total: number) {
  sub.textContent = `${count} to change of ${host.scopeLabel(total)}`;
  btnApply.textContent = `APPLY (${count})`;
  btnApply.disabled = applying || count === 0;
}

let previewTimer: number | undefined;
let previewSeq = 0;
/** The plan reads every file, so only one runs at a time; a newer request waits for it. */
let planRunning: Promise<unknown> = Promise.resolve();

function schedulePreview(delay = PREVIEW_DELAY_MS) {
  window.clearTimeout(previewTimer);
  previewSeq++;
  previewTimer = window.setTimeout(updatePreview, delay);
}

async function updatePreview() {
  const seq = ++previewSeq;
  const op = currentOp();
  const targets = host.targets();
  if (mode === "undo") return;
  if (targets.length === 0 || !op) {
    setCount(0, targets.length);
    if (targets.length === 0) showMessage("No audio files to change.");
    else if (mode === "common" && isBadYear()) showMessage(YEAR_ERROR, true);
    else showMessage("Fill in at least one field above.");
    return;
  }
  const paths = targets.map((t) => t.path);
  await planRunning;
  if (seq !== previewSeq) return;
  const isStale = () => seq !== previewSeq || !isBatchTagsOpen();
  const plan = (list: string[]) => {
    const work = invoke<PlannedFile[]>("preview_batch_tags", { paths: list, op });
    planRunning = work.catch(() => {});
    return work;
  };
  try {
    // The shown rows come first: counting the changes in a big folder takes longer
    const shown = await plan(paths.slice(0, SAMPLES));
    if (isStale()) return;
    showRows(shown, paths.length);
    const all = paths.length > shown.length ? await plan(paths) : shown;
    if (isStale()) return;
    const changes = all.filter((f) => f.status === "change");
    // Six rows without a change say nothing when the changes are further down
    if (changes.length > 0 && !shown.some((f) => f.status === "change")) showRows(changes.slice(0, SAMPLES), paths.length);
    setCount(changes.length, paths.length);
  } catch (err) {
    if (isStale()) return;
    setCount(0, paths.length);
    showMessage(friendlyError(err).text, true);
  }
}

async function apply() {
  const op = currentOp();
  const paths = host.targets().map((t) => t.path);
  // Enter in a field may come before the preview has said so
  if (mode === "common" && isBadYear()) return host.showToast(YEAR_ERROR, { type: "error", key: "batch-tags" });
  if (!op || paths.length === 0 || applying) return;
  const action = ACTIONS[op.kind];
  if (!(await host.confirmDialog({
    title: "Apply Batch Tag Tools?",
    detail: `${action.question} ${host.scopeLabel(paths.length)}. You can undo this later.`,
    confirmLabel: "Apply",
  }))) return;
  applying = true;
  previewSeq++;
  btnApply.disabled = true;
  btnApply.textContent = "APPLYING…";
  if (op.kind === "renameFromTags" || (op.kind === "cleanTitles" && op.renameFiles)) host.releaseFiles(paths);
  const editDone = host.beginFileEdit();
  try {
    const report = await invoke<BatchReport>("apply_batch_tags", { paths, op });
    closeBatchTags();
    const { undoId } = report;
    host.showToast(resultText(action.verb, report), {
      type: report.failed > 0 ? "warn" : "ok",
      key: "batch-tags",
      durationMs: UNDO_TOAST_MS,
      ...(undoId ? { actionLabel: "Undo", onAction: () => undoBatch(undoId) } : {}),
    });
    await host.onChanged(report);
  } catch (err) {
    host.showToast(`Nothing was changed: ${friendlyError(err).text}`, { type: "error", key: "batch-tags" });
  } finally {
    editDone();
    applying = false;
    if (isBatchTagsOpen()) schedulePreview(0);
  }
}

async function undoBatch(id: string) {
  // The player is left alone: most of the time it plays a file that the batch never touched
  const editDone = host.beginFileEdit();
  try {
    const report = await invoke<BatchReport>("undo_batch_tags", { id });
    const skipped = report.files.find((f) => f.status === "skipped")?.reason;
    host.showToast(`${resultText("Restored", report)}${skipped ? ` (${skipped.replace(/\.$/, "")})` : ""}`, {
      type: report.failed > 0 || skipped ? "warn" : "ok",
      key: "batch-tags",
      durationMs: skipped ? UNDO_TOAST_MS : undefined,
    });
    await host.onChanged(report);
  } catch (err) {
    host.showToast(`Undo failed: ${friendlyError(err).text}`, { type: "error", key: "batch-tags" });
  } finally {
    editDone();
  }
  if (isBatchTagsOpen() && mode === "undo") showUndoList();
}

/** Last batches; they stay here after a restart too. */
async function showUndoList() {
  const seq = ++previewSeq;
  sub.textContent = "Last batch changes, also from before a restart";
  let entries: UndoEntry[];
  try {
    entries = await invoke<UndoEntry[]>("list_batch_undo");
  } catch (err) {
    if (seq === previewSeq) showMessage(friendlyError(err).text, true);
    return;
  }
  if (seq !== previewSeq) return;
  if (entries.length === 0) {
    showMessage("No batch changes to undo.");
    return;
  }
  previewBox.replaceChildren(...entries.map((entry) => {
    const row = document.createElement("div");
    row.className = "bt-undo-row";
    const name = document.createElement("span");
    name.className = "mono-bright";
    name.textContent = ACTIONS[entry.action]?.tab ?? entry.action;
    const info = document.createElement("span");
    const when = new Date(entry.timeMs).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
    info.textContent = `${entry.files} ${entry.files === 1 ? "file" : "files"} · ${when}`;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "lib-action-btn";
    btn.textContent = "Undo";
    btn.addEventListener("click", () => {
      btn.disabled = true;
      undoBatch(entry.id);
    });
    row.append(name, info, btn);
    return row;
  }));
}

function setMode(next: Mode) {
  mode = next;
  tabs.forEach((t) => t.classList.toggle("active", t.dataset.mode === mode));
  tplSection.classList.toggle("hidden", mode !== "fn2tag" && mode !== "tag2fn");
  commonSection.classList.toggle("hidden", mode !== "common");
  cleanSection.classList.toggle("hidden", mode !== "clean");
  previewBox.classList.toggle("is-undo", mode === "undo");
  btnApply.classList.toggle("hidden", mode === "undo");
  window.clearTimeout(previewTimer);
  if (mode === "undo") showUndoList();
  else schedulePreview(0);
}

function syncCoverButton() {
  if (btnPasteCover) btnPasteCover.textContent = commonCover ? "Remove Cover" : "Paste Cover";
}

async function toggleCommonCover() {
  if (commonCover) commonCover = null;
  else {
    try {
      commonCover = await host.pasteCover!();
    } catch (err) {
      host.showToast(`Cover was not pasted: ${friendlyError(err).text}`, { type: "error", key: "batch-tags" });
    }
    if (!commonCover) host.showToast("Copy a cover in Edit Tags first", { key: "batch-tags" });
  }
  syncCoverButton();
  schedulePreview(0);
}

export function openBatchTags() {
  template.value = host.defaultTemplate();
  commonCover = null;
  syncCoverButton();
  modal.classList.remove("hidden");
  setCount(0, host.targets().length);
  showMessage("Reading tags…");
  setMode(mode);
}

export function bindBatchTags(batchHost: BatchTagsHost) {
  host = batchHost;
  $<HTMLButtonElement>("btn-batch-tags").addEventListener("click", openBatchTags);
  $<HTMLButtonElement>("btn-bt-close").addEventListener("click", closeBatchTags);
  $<HTMLButtonElement>("btn-bt-cancel").addEventListener("click", closeBatchTags);
  modal.addEventListener("click", (e) => { if (e.target === modal) closeBatchTags(); });
  tabs.forEach((tab) => tab.addEventListener("click", () => setMode(tab.dataset.mode as Mode)));
  document.querySelectorAll<HTMLButtonElement>(".bt-preset").forEach((btn) => {
    btn.addEventListener("click", () => {
      template.value = btn.dataset.tpl!;
      schedulePreview(0);
    });
  });
  chkCleanRename.addEventListener("change", () => schedulePreview(0));
  [template, commonArtist, commonAlbum, commonYear, commonGenre, commonComment].forEach((el) => el?.addEventListener("input", () => schedulePreview()));
  btnPasteCover?.classList.toggle("hidden", !batchHost.pasteCover);
  btnPasteCover?.addEventListener("click", toggleCommonCover);
  btnApply.addEventListener("click", apply);
}
