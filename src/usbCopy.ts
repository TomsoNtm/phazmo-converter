/** Copy to USB window: numbered copies of Library files and a playlist in a new folder. */
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { open } from "@tauri-apps/plugin-dialog";
import { setDetails } from "./details";
import { $ } from "./dom";
import { friendlyError, resultText } from "./errors";
import { formatBytes } from "./text";
import type { LibraryTrack } from "./types";

interface UsbEstimate {
  neededBytes: number;
  freeBytes: number | null;
  fits: boolean;
  files: number;
  opusFiles: number;
  missingFiles: number;
  /** For example "FAT32"; null when Windows does not tell */
  fileSystem: string | null;
}

interface UsbProgress {
  stage: "converting" | "copying";
  done: number;
  total: number;
  failed: number;
  title: string;
  copiedBytes: number;
  neededBytes: number;
}

interface UsbReport {
  folder: string;
  playlist: string | null;
  copied: number;
  failed: number;
  cancelled: boolean;
  firstError: string | null;
}

interface UsbHost {
  /** Files to copy, in on-screen order. */
  targets(): LibraryTrack[];
  scopeLabel(count: number): string;
  folderName(): string;
  showToast(msg: string, opts?: { type?: "info" | "ok" | "warn" | "error"; key?: string; actionLabel?: string; onAction?: () => void; durationMs?: number }): void;
}
let host: UsbHost;

const DEST_KEY = "phazmo_usb_dest";

const modal = $<HTMLDivElement>("usb-modal");
const sub = $<HTMLDivElement>("usb-sub");
const form = $<HTMLDivElement>("usb-form");
const dest = $<HTMLInputElement>("usb-dest");
const btnBrowse = $<HTMLButtonElement>("btn-usb-browse");
const folder = $<HTMLInputElement>("usb-name");
const opusRow = $<HTMLDivElement>("usb-opus-row");
const opusLabel = $<HTMLSpanElement>("usb-opus-label");
const opusTo = $<HTMLSelectElement>("usb-opus-to");
const space = $<HTMLDivElement>("usb-space");
const fsNote = $<HTMLParagraphElement>("usb-fs-note");
const progress = $<HTMLDivElement>("usb-progress");
const progressText = $<HTMLDivElement>("usb-progress-text");
const progressFill = $<HTMLDivElement>("usb-progress-fill");
const btnCancel = $<HTMLButtonElement>("btn-usb-cancel");
const btnCopy = $<HTMLButtonElement>("btn-usb-copy");

let tracks: LibraryTrack[] = [];
let copying = false;
let estimateSeq = 0;

const files = (n: number) => `${n} ${n === 1 ? "file" : "files"}`;
const isOpus = (t: LibraryTrack) => /^(opus|ogg)$/i.test(t.ext);

export const isUsbCopyOpen = () => !modal.classList.contains("hidden");

/** Hides the window. A running copy goes on. */
export function closeUsbCopy() {
  modal.classList.add("hidden");
  if (copying) host.showToast("Copying to USB goes on", { key: "usb", actionLabel: "Show", onAction: showUsbCopy });
}

function showUsbCopy() {
  modal.classList.remove("hidden");
}

const request = () => ({ destDir: dest.value, name: folder.value.trim(), tracks, opusTo: tracks.some(isOpus) ? opusTo.value : "keep" });

function syncCopying() {
  form.classList.toggle("hidden", copying);
  progress.classList.toggle("hidden", !copying);
  btnCopy.classList.toggle("hidden", copying);
  btnCancel.disabled = false;
  btnCancel.textContent = copying ? "Stop" : "Cancel";
}

async function updateSpace() {
  const seq = ++estimateSeq;
  space.classList.remove("is-error");
  fsNote.classList.add("hidden");
  btnCopy.disabled = true;
  if (!dest.value) {
    space.textContent = "Choose a folder on the drive.";
    return;
  }
  try {
    const est = await invoke<UsbEstimate>("estimate_usb_copy", { request: request() });
    if (seq !== estimateSeq) return;
    const parts = [`Needs ${formatBytes(est.neededBytes)}`];
    if (est.freeBytes !== null) parts.push(`${formatBytes(est.freeBytes)} free`);
    if (!est.fits) parts.push("not enough space");
    if (est.missingFiles > 0) parts.push(`${files(est.missingFiles)} no longer there`);
    space.textContent = parts.join(" · ");
    space.classList.toggle("is-error", !est.fits);
    const isOther = est.fileSystem !== null && !/^FAT/i.test(est.fileSystem);
    fsNote.classList.toggle("hidden", !isOther);
    if (isOther) fsNote.textContent = `This drive uses ${est.fileSystem}. Older CDJs and other players read only FAT32, so check yours before a gig.`;
    btnCopy.disabled = !est.fits || est.files === 0;
  } catch (err) {
    if (seq !== estimateSeq) return;
    space.textContent = friendlyError(err).text;
    space.classList.add("is-error");
  }
}

/** `set` is a ready order of tracks; without it the tracks come from the Library list. */
export function openUsbCopy(set?: LibraryTrack[]) {
  if (!copying) {
    tracks = set ?? host.targets();
    if (tracks.length === 0) return;
    sub.textContent = set ? `${files(set.length)}, in the order of the set` : `${host.scopeLabel(tracks.length)}, in the order on screen`;
    folder.value = host.folderName();
    dest.value = localStorage.getItem(DEST_KEY) ?? "";
    const opus = tracks.filter(isOpus).length;
    opusRow.classList.toggle("hidden", opus === 0);
    opusLabel.textContent = `Convert ${opus} OPUS ${opus === 1 ? "File" : "Files"}`;
    setDetails(opusLabel, "Most DJ players cannot read OPUS files");
    updateSpace();
  }
  syncCopying();
  showUsbCopy();
}

async function copy() {
  if (copying || btnCopy.disabled) return;
  copying = true;
  progressText.textContent = "Starting…";
  progressFill.style.width = "0%";
  syncCopying();
  try {
    const report = await invoke<UsbReport>("copy_to_usb", { request: request() });
    const verb = report.cancelled ? "Stopped · Copied" : "Copied";
    host.showToast(resultText(verb, { updated: report.copied, failed: report.failed, firstError: report.firstError }), {
      type: report.failed > 0 || report.cancelled ? "warn" : "ok",
      key: "usb",
      durationMs: 10_000,
      ...(report.copied > 0
        ? { actionLabel: "Open in Explorer", onAction: () => { invoke("open_folder", { path: report.folder }).catch((err) => host.showToast(friendlyError(err).text, { type: "error" })); } }
        : {}),
    });
    modal.classList.add("hidden");
  } catch (err) {
    host.showToast(`Copy to USB failed: ${friendlyError(err).text}`, { type: "error", key: "usb" });
  } finally {
    copying = false;
    syncCopying();
    if (isUsbCopyOpen()) updateSpace();
  }
}

export async function bindUsbCopy(usbHost: UsbHost) {
  host = usbHost;
  $<HTMLButtonElement>("btn-bulk-usb").addEventListener("click", () => openUsbCopy());
  $<HTMLButtonElement>("btn-usb-close").addEventListener("click", closeUsbCopy);
  modal.addEventListener("click", (e) => { if (e.target === modal) closeUsbCopy(); });
  btnCancel.addEventListener("click", () => {
    if (!copying) return closeUsbCopy();
    btnCancel.disabled = true;
    btnCancel.textContent = "Stopping…";
    invoke("cancel_usb_copy").catch(() => {});
  });
  btnBrowse.addEventListener("click", async () => {
    const dir = await open({ directory: true, defaultPath: dest.value || undefined });
    if (typeof dir !== "string" || !dir) return;
    dest.value = dir;
    localStorage.setItem(DEST_KEY, dir);
    updateSpace();
  });
  opusTo.addEventListener("change", updateSpace);
  btnCopy.addEventListener("click", copy);

  await listen<UsbProgress>("usb-copy-progress", (ev) => {
    const p = ev.payload;
    progressText.textContent = `${p.stage === "converting" ? "Converting" : "Copying"} ${Math.min(p.done + 1, p.total)}/${p.total} · ${p.title}`;
    // Converted files have no exact size before, so files count as much as bytes
    const share = Math.max(p.done / Math.max(1, p.total), p.copiedBytes / Math.max(1, p.neededBytes));
    progressFill.style.width = `${Math.min(100, share * 100)}%`;
  });
}
