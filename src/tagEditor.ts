/** Edit Tags window: one file after another, with BPM and key. */
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { setDetails } from "./details";
import { $ } from "./dom";
import { friendlyError } from "./errors";
import { formatBpm, parseBpm, TapTempo } from "./tempo";
import type { EditableFileTags, LibraryTrack } from "./types";

interface TagEditorHost {
  /** The files Save & Next walks through, in on-screen order. Contains `item`. */
  listFor(item: LibraryTrack): LibraryTrack[];
  confirmDialog(opts: { title: string; detail: string; confirmLabel?: string; danger?: boolean }): Promise<boolean>;
  showToast(msg: string, opts?: { type?: "info" | "ok" | "warn" | "error"; key?: string }): void;
  /** Call the result when the file is written. */
  beginFileEdit(): () => void;
  onSaved(oldPath: string, newPath: string, title: string, artist: string): void;
}
let host: TagEditorHost;

const modal = $<HTMLDivElement>("tags-modal");
const fileSub = $<HTMLDivElement>("tags-file-sub");
const counter = $<HTMLSpanElement>("tags-counter");
const art = $<HTMLImageElement>("tags-art");
const filename = $<HTMLInputElement>("tags-filename");
const filenameExt = $<HTMLSpanElement>("tags-filename-ext");
const title = $<HTMLInputElement>("tags-title");
const artist = $<HTMLInputElement>("tags-artist");
const album = $<HTMLInputElement>("tags-album");
const year = $<HTMLInputElement>("tags-year");
const genre = $<HTMLInputElement>("tags-genre");
const comment = $<HTMLInputElement>("tags-comment");
const sourceNote = $<HTMLDivElement>("tags-source");
const wavNote = $<HTMLDivElement>("tags-wav-note");
const btnCover = $<HTMLButtonElement>("btn-tags-cover");
const artWrap = $<HTMLDivElement>("tags-art-wrap");
const bpm = $<HTMLInputElement>("tags-bpm");
const key = $<HTMLInputElement>("tags-key");
const btnTap = $<HTMLButtonElement>("btn-tags-tap");
const btnAutoId = $<HTMLButtonElement>("btn-tags-autoid");
const btnSave = $<HTMLButtonElement>("btn-tags-save");
const btnNext = $<HTMLButtonElement>("btn-tags-next");

const TEXT_FIELDS = [filename, title, artist, album, year, genre, comment];

/** Files and their order are fixed when the window opens: saving moves a file in the Newest list. */
let list: LibraryTrack[] = [];
let index = 0;
let currentPath: string | null = null;
let customCover: string | null = null;
let loading: Promise<void> = Promise.resolve();
let saving = false;
/** Field values as they are in the file; null until they are read. */
let saved: { text: string[]; bpm: string; key: string } | null = null;
/** Full precision behind the rounded number in the BPM field. */
let exactBpm: number | null = null;
const tapTempo = new TapTempo();

const textValues = () => TEXT_FIELDS.map((el) => el.value);
const isTextChanged = () => saved !== null && (customCover !== null || textValues().some((v, i) => v !== saved!.text[i]));
const isBpmChanged = () => saved !== null && bpm.value.trim() !== saved.bpm;
const isKeyChanged = () => saved !== null && key.value.trim() !== saved.key;
const isDirty = () => isTextChanged() || isBpmChanged() || isKeyChanged();

export const isTagEditorOpen = () => !modal.classList.contains("hidden");
export const isEditingTagsOf = (path: string) => isTagEditorOpen() && currentPath === path;

export function closeTagEditor() {
  modal.classList.add("hidden");
  currentPath = null;
  customCover = null;
  saved = null;
}

/** Escape, × and a click next to the window. Changes are never dropped without a question. */
export async function requestCloseTagEditor() {
  if (saving) return;
  if (isDirty() && !(await host.confirmDialog({
    title: "Discard Changes?",
    detail: `The changes to "${filename.value}" are not saved.`,
    confirmLabel: "Discard",
    danger: true,
  }))) return;
  closeTagEditor();
}

function setBpm(value: number | null) {
  exactBpm = value;
  bpm.value = value === null ? "" : formatBpm(value);
}

/** What the BPM field stands for: the exact value as long as the shown number was not edited. */
function bpmValue(): number {
  if (bpm.value.trim() === "") return 0;
  return exactBpm !== null && bpm.value.trim() === formatBpm(exactBpm) ? exactBpm : parseBpm(bpm.value);
}

export function openTagEditor(item: LibraryTrack): Promise<void> {
  list = host.listFor(item);
  index = Math.max(0, list.findIndex((t) => t.path === item.path));
  modal.classList.remove("hidden");
  return showFile();
}

function showFile(): Promise<void> {
  const item = list[index];
  currentPath = item.path;
  customCover = null;
  saved = null;
  tapTempo.reset();
  const dot = item.filename.lastIndexOf(".");
  filename.value = dot > 0 ? item.filename.slice(0, dot) : item.filename;
  filenameExt.textContent = dot > 0 ? item.filename.slice(dot) : item.ext ? `.${item.ext}` : "";
  fileSub.textContent = `${item.filename} · lossless in-place update`;
  counter.textContent = `${index + 1} / ${list.length}`;
  counter.classList.toggle("hidden", list.length < 2);
  btnNext.classList.toggle("hidden", list.length < 2);
  btnNext.disabled = index >= list.length - 1;
  title.value = item.title;
  artist.value = item.artist;
  album.value = item.album ?? "";
  year.value = item.year ? String(item.year) : "";
  genre.value = comment.value = "";
  sourceNote.classList.add("hidden");
  setBpm(item.bpm ?? null);
  key.value = item.initialKey ?? "";
  // The app writes no text tags to WAV, so typing them in would only end with an error
  const isWav = item.ext.toLowerCase() === "wav";
  wavNote.classList.toggle("hidden", !isWav);
  TEXT_FIELDS.forEach((el) => { el.disabled = isWav; });
  btnCover.disabled = btnAutoId.disabled = isWav;
  artWrap.classList.toggle("editable", !isWav);
  art.removeAttribute("src");
  loading = readFile(item.path);
  return loading;
}

async function readFile(path: string) {
  try {
    const tags = await invoke<EditableFileTags>("read_file_tags", { path });
    if (currentPath !== path) return;
    title.value = tags.title;
    artist.value = tags.artist;
    album.value = tags.album;
    year.value = tags.year ? String(tags.year) : "";
    genre.value = tags.genre;
    comment.value = tags.comment;
    sourceNote.classList.toggle("hidden", !tags.sourceLink);
    sourceNote.textContent = tags.sourceLink ? `Source link stays: ${tags.sourceLink}` : "";
    setDetails(sourceNote, tags.sourceLink);
    setBpm(tags.bpm ?? null);
    key.value = tags.initialKey ?? "";
    if (tags.artworkDataUrl) art.src = tags.artworkDataUrl;
    saved = { text: textValues(), bpm: bpm.value, key: key.value };
  } catch (err) {
    if (currentPath === path) host.showToast(`Tags could not be read: ${friendlyError(err).text}`, { type: "error" });
  }
}

/** Write the open file. False when nothing was written because of an error. */
async function saveFile(): Promise<boolean> {
  await loading;
  const oldPath = currentPath;
  if (!oldPath) return false;
  if (!saved) {
    // Without the values from the file, saving could erase its album or year
    host.showToast("Tags were not saved, because the file could not be read", { type: "error", key: "tags" });
    return false;
  }
  if (!isDirty()) return true;
  const bpmChanged = isBpmChanged();
  const keyChanged = isKeyChanged();
  const newBpm = bpmValue();
  if (bpmChanged && Number.isNaN(newBpm)) {
    host.showToast("BPM has to be a number, for example 128 or 127.5", { type: "error", key: "tags" });
    bpm.focus();
    return false;
  }
  const years = year.value.trim();
  if (years && !/^[1-9]\d{3}$/.test(years)) {
    host.showToast("Year has to have 4 digits, for example 2003", { type: "error", key: "tags" });
    year.focus();
    return false;
  }
  const editDone = host.beginFileEdit();
  let path = oldPath;
  let failure = "Tags were not saved";
  try {
    // First, because it can refuse a wrong value before anything is written
    if (bpmChanged || keyChanged) {
      await invoke("set_bpm_key", { path, bpm: bpmChanged ? newBpm : null, key: keyChanged ? key.value.trim() : null });
      saved.bpm = bpm.value.trim();
      saved.key = key.value.trim();
      failure = "BPM and key were saved, the other tags were not";
    }
    if (isTextChanged()) {
      path = await invoke<string>("save_file_tags", {
        path,
        title: title.value.trim(),
        artist: artist.value.trim(),
        album: album.value.trim() || null,
        year: years ? Number(years) : null,
        genre: genre.value,
        // Only when changed: the field shows line breaks of other programs as one line
        comment: comment.value !== saved.text[TEXT_FIELDS.indexOf(comment)] ? comment.value : null,
        customCoverPath: customCover,
        newFilename: filename.value.trim() || null,
      });
    }
  } catch (err) {
    host.showToast(`${failure}: ${friendlyError(err).text}`, { type: "error", key: "tags" });
    return false;
  } finally {
    editDone();
  }
  host.onSaved(oldPath, path, title.value.trim(), artist.value.trim());
  return true;
}

async function save(goNext: boolean) {
  if (saving || !currentPath) return;
  saving = true;
  btnSave.disabled = btnNext.disabled = true;
  if (!goNext) btnSave.textContent = "SAVING…";
  try {
    const changed = isDirty();
    if (!(await saveFile())) return;
    if (goNext && index < list.length - 1) {
      index++;
      await showFile();
    } else {
      closeTagEditor();
      if (changed) host.showToast("Tags saved (lossless)", { type: "ok", key: "tags" });
    }
  } finally {
    saving = false;
    btnSave.textContent = "SAVE TAGS";
    btnSave.disabled = false;
    btnNext.disabled = index >= list.length - 1;
  }
}

async function pickCover() {
  if (btnCover.disabled) return;
  const path = currentPath;
  try {
    const picked = await open({ multiple: false, filters: [{ name: "Cover Image", extensions: ["jpg", "jpeg", "png", "webp"] }] });
    if (typeof picked !== "string" || !picked) return;
    const dataUrl = await invoke<string>("read_local_image_data_url", { path: picked });
    if (currentPath !== path) return;
    customCover = picked;
    art.src = dataUrl;
  } catch (err) {
    host.showToast(`Cover error: ${friendlyError(err).text}`, { type: "error" });
  }
}

/** Fill the fields from the acoustic fingerprint. The user saves them. */
export async function autoIdentify() {
  const path = currentPath;
  if (!path || btnAutoId.disabled) return;
  btnAutoId.disabled = true;
  btnAutoId.textContent = "Identifying…";
  try {
    const id = await invoke<{ title: string; artist: string; album?: string; year?: number; source: string; hint?: string }>("identify_audio_track", { path });
    if (currentPath !== path) return;
    title.value = id.title;
    artist.value = id.artist;
    if (id.album) album.value = id.album;
    if (id.year) year.value = String(id.year);
    const note = id.hint ? ` · ${id.hint}` : "";
    host.showToast(`Identified via ${id.source}: ${id.artist} — ${id.title}${note}`, { type: "ok" });
  } catch (err) {
    host.showToast(`Auto-ID: ${friendlyError(err).text}`, { type: "error" });
  } finally {
    btnAutoId.disabled = false;
    btnAutoId.textContent = "Auto-ID";
  }
}

export function bindTagEditor(tagHost: TagEditorHost) {
  host = tagHost;
  $<HTMLButtonElement>("btn-tags-close").addEventListener("click", requestCloseTagEditor);
  $<HTMLButtonElement>("btn-tags-cancel").addEventListener("click", closeTagEditor);
  modal.addEventListener("click", (e) => { if (e.target === modal) requestCloseTagEditor(); });
  artWrap.addEventListener("click", pickCover);
  btnCover.addEventListener("click", pickCover);
  btnAutoId.addEventListener("click", autoIdentify);
  btnSave.addEventListener("click", () => save(false));
  btnNext.addEventListener("click", () => save(true));

  const scale = (factor: number) => {
    const value = bpmValue();
    if (value > 0) setBpm(value * factor);
  };
  $<HTMLButtonElement>("btn-tags-bpm-double").addEventListener("click", () => scale(2));
  $<HTMLButtonElement>("btn-tags-bpm-half").addEventListener("click", () => scale(0.5));
  const tap = (timeMs: number) => {
    const value = tapTempo.tap(timeMs);
    if (value !== null) setBpm(Math.round(value * 10) / 10);
  };
  // The press itself is the beat; a click event comes only when the button goes up
  btnTap.addEventListener("pointerdown", (e) => { if (e.button === 0) tap(e.timeStamp); });
  btnTap.addEventListener("click", (e) => { if (e.detail === 0) tap(e.timeStamp); });

  window.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" || !(e.ctrlKey || e.metaKey) || e.repeat || !isTagEditorOpen()) return;
    if (!$<HTMLDivElement>("confirm-modal").classList.contains("hidden")) return;
    e.preventDefault();
    save(true);
  });
}
