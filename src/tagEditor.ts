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
  /** The three cover buttons; each one is there only with its callback. */
  copyCover?(cover: CoverSource): Promise<void>;
  /** An image file with the copied cover, which is then saved like a picked one. Null when there is none. */
  pasteCover?(): Promise<string | null>;
  /** Asks where to, then writes the picture; false when the user cancels. */
  exportCover?(cover: CoverSource): Promise<boolean>;
}
/** Where the shown picture is: in the tags of `path`, or in a picked image that is not saved yet. */
export interface CoverSource { path: string; customCoverPath: string | null }
/** A picture that came from the clipboard or the web: it is no file, so its bytes are kept until Save. */
interface CoverData { mime: string; base64: string }
let host: TagEditorHost;

/** The same rule as in Batch Tag Tools. */
export const isYearText = (text: string) => /^[1-9]\d{3}$/.test(text);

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
const coverButton = (label: string) => {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "btn-sec btn-sm";
  b.textContent = label;
  return b;
};
const bpm = $<HTMLInputElement>("tags-bpm");
const key = $<HTMLInputElement>("tags-key");
const btnTap = $<HTMLButtonElement>("btn-tags-tap");
const btnAutoId = $<HTMLButtonElement>("btn-tags-autoid");
const btnSave = $<HTMLButtonElement>("btn-tags-save");
const btnNext = $<HTMLButtonElement>("btn-tags-next");
const btnCancel = $<HTMLButtonElement>("btn-tags-cancel");
/** What Auto-ID found, waiting for Apply or Dismiss. */
const matchPanel = document.createElement("div");
matchPanel.className = "tags-autoid hidden";

/** Cover types that the engine takes as they are; anything else is saved as JPEG. */
const COVER_MIMES = ["image/jpeg", "image/png", "image/webp"];
const MAX_COVER_BYTES = 8 * 1024 * 1024;

const TEXT_FIELDS = [filename, title, artist, album, year, genre, comment];

/** Files and their order are fixed when the window opens: saving moves a file in the Newest list. */
let list: LibraryTrack[] = [];
let index = 0;
let currentPath: string | null = null;
let customCover: string | null = null;
let coverData: CoverData | null = null;
let loading: Promise<void> = Promise.resolve();
let saving = false;
/** Field values as they are in the file; null until they are read. */
let saved: { text: string[]; bpm: string; key: string } | null = null;
/** Full precision behind the rounded number in the BPM field. */
let exactBpm: number | null = null;
const tapTempo = new TapTempo();
let btnCopyCover: HTMLButtonElement;
let btnPasteCover: HTMLButtonElement;
let btnExportCover: HTMLButtonElement;
let hasArt = false;
/** Kept while the app runs, so a cover goes from one file to another. "host" is the picture that `copyCover` took. */
let copied: "host" | CoverData | null = null;

const isCoverPending = () => customCover !== null || coverData !== null;

function syncCoverButtons() {
  btnCopyCover.disabled = !hasArt;
  // A new picture is not in the file yet, so there is nothing to write out
  btnExportCover.disabled = !hasArt || isCoverPending();
  // `btnCover` is off for a file that takes no cover
  btnPasteCover.disabled = !copied || btnCover.disabled;
}

/** Shows a picture, or none. */
function setArt(dataUrl: string | null) {
  hasArt = Boolean(dataUrl);
  if (dataUrl) art.src = dataUrl;
  else art.removeAttribute("src");
  syncCoverButtons();
}

const textValues = () => TEXT_FIELDS.map((el) => el.value);
const isTextChanged = () => saved !== null && (customCover !== null || textValues().some((v, i) => v !== saved!.text[i]));
const isBpmChanged = () => saved !== null && bpm.value.trim() !== saved.bpm;
const isKeyChanged = () => saved !== null && key.value.trim() !== saved.key;
const isDirty = () => isTextChanged() || coverData !== null || isBpmChanged() || isKeyChanged();

export const isTagEditorOpen = () => !modal.classList.contains("hidden");
export const isEditingTagsOf = (path: string) => isTagEditorOpen() && currentPath === path;

export function closeTagEditor() {
  modal.classList.add("hidden");
  currentPath = null;
  customCover = null;
  coverData = null;
  saved = null;
  hideMatch();
}

/** Escape, ×, Cancel and a click next to the window. Changes are never dropped without a question. */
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
  coverData = null;
  saved = null;
  hideMatch();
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
  // WAV takes text tags like in Batch Tag Tools, but no cover
  const isWav = item.ext.toLowerCase() === "wav";
  wavNote.textContent = "WAV files keep no cover here.";
  wavNote.classList.toggle("hidden", !isWav);
  TEXT_FIELDS.forEach((el) => { el.disabled = false; });
  btnAutoId.disabled = false;
  btnCover.disabled = isWav;
  artWrap.classList.toggle("editable", !isWav);
  setArt(null);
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
    // A picture that was picked or pasted while the file was read stays
    if (tags.artworkDataUrl && !isCoverPending()) setArt(tags.artworkDataUrl);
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
  if (years && !isYearText(years)) {
    host.showToast("Year has to have 4 digits, for example 2003", { type: "error", key: "tags" });
    year.focus();
    return false;
  }
  const editDone = host.beginFileEdit();
  let path = oldPath;
  let failure = "Tags were not saved";
  let isCoverWritten = false;
  try {
    // First, because it can refuse a wrong value before anything is written
    if (bpmChanged || keyChanged) {
      await invoke("set_bpm_key", { path, bpm: bpmChanged ? newBpm : null, key: keyChanged ? key.value.trim() : null });
      saved.bpm = bpm.value.trim();
      saved.key = key.value.trim();
      failure = "BPM and key were saved, the other tags were not";
    }
    // Before the text tags: saving those keeps the cover that the file has
    if (coverData) {
      await invoke("set_track_cover_base64", { path, mime: coverData.mime, dataBase64: coverData.base64 });
      coverData = null;
      isCoverWritten = true;
      failure = "The cover was saved, the other tags were not";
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
    if (isCoverWritten) host.onSaved(oldPath, oldPath, title.value.trim(), artist.value.trim());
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
  btnSave.disabled = btnNext.disabled = btnCancel.disabled = true;
  if (!goNext) btnSave.textContent = "SAVING…";
  try {
    const changed = isDirty();
    if (!(await saveFile())) return;
    if (goNext && index < list.length - 1) {
      index++;
      await showFile();
    } else {
      closeTagEditor();
      if (changed) host.showToast("Tags saved", { type: "ok", key: "tags" });
    }
  } finally {
    saving = false;
    btnSave.textContent = "SAVE TAGS";
    btnSave.disabled = btnCancel.disabled = false;
    btnNext.disabled = index >= list.length - 1;
  }
}

async function pickCover() {
  if (btnCover.disabled) return;
  const path = currentPath;
  try {
    const picked = await open({ multiple: false, filters: [{ name: "Cover Image", extensions: ["jpg", "jpeg", "png", "webp"] }] });
    if (typeof picked !== "string" || !picked) return;
    await useCover(picked, path);
  } catch (err) {
    host.showToast(`Cover error: ${friendlyError(err).text}`, { type: "error" });
  }
}

/** Takes an image file as the new cover of `path`, if that file is still the open one. */
async function useCover(image: string, path: string | null) {
  const dataUrl = await invoke<string>("read_local_image_data_url", { path: image });
  if (currentPath !== path) return;
  customCover = image;
  coverData = null;
  setArt(dataUrl);
}

/** Takes a picture that is no file, as a data URL. */
function useCoverData(dataUrl: string) {
  const comma = dataUrl.indexOf(",");
  coverData = { mime: dataUrl.slice("data:".length, dataUrl.indexOf(";")), base64: dataUrl.slice(comma + 1) };
  customCover = null;
  setArt(dataUrl);
}

/** The picture drawn again, to change its type. A web address has to allow that (CORS). */
async function drawPicture(src: string): Promise<HTMLCanvasElement> {
  const image = new Image();
  if (!src.startsWith("data:")) image.crossOrigin = "anonymous";
  image.src = src;
  await image.decode();
  const canvas = document.createElement("canvas");
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  canvas.getContext("2d")!.drawImage(image, 0, 0);
  return canvas;
}

const jpegOf = async (src: string) => (await drawPicture(src)).toDataURL("image/jpeg", 0.92);

async function pngOf(src: string): Promise<Blob> {
  const canvas = await drawPicture(src);
  return new Promise((done, fail) => canvas.toBlob((blob) => (blob ? done(blob) : fail(new Error("No picture"))), "image/png"));
}

/** So that Ctrl+V works in other programs too. It must start in the click itself; without it the copy inside Phazmo still works. */
async function writeSystemClipboard(src: string) {
  try {
    await navigator.clipboard.write([new ClipboardItem({ "image/png": pngOf(src) })]);
  } catch (err) {
    console.warn("The cover is not on the Windows clipboard", err);
  }
}

const shownCover = (): CoverSource | null => (currentPath && hasArt ? { path: currentPath, customCoverPath: customCover } : null);

async function copyCover() {
  const cover = shownCover();
  if (!cover) return;
  const data = coverData;
  const onClipboard = writeSystemClipboard(art.src);
  try {
    if (data) await onClipboard;
    else await host.copyCover!(cover);
    copied = data ?? "host";
    syncCoverButtons();
    host.showToast("Cover copied", { type: "ok", key: "cover" });
  } catch (err) {
    host.showToast(`Cover was not copied: ${friendlyError(err).text}`, { type: "error", key: "cover" });
  }
}

async function pasteCover() {
  const path = currentPath;
  if (!path || saving) return;
  try {
    if (copied && copied !== "host") return useCoverData(`data:${copied.mime};base64,${copied.base64}`);
    const image = await host.pasteCover!();
    if (image) await useCover(image, path);
  } catch (err) {
    host.showToast(`Cover was not pasted: ${friendlyError(err).text}`, { type: "error", key: "cover" });
  }
}

/** Ctrl+V with a picture on the Windows clipboard, for example one copied in a browser. */
async function pasteFromClipboard(e: ClipboardEvent) {
  const path = currentPath;
  if (!path || !isTagEditorOpen() || saving || btnCover.disabled) return;
  if (!$<HTMLDivElement>("confirm-modal").classList.contains("hidden")) return;
  // A field takes the text, if there is any
  if (e.target instanceof HTMLInputElement && e.clipboardData?.getData("text/plain")) return;
  const picture = Array.from(e.clipboardData?.items ?? []).find((it) => it.type.startsWith("image/"))?.getAsFile();
  if (!picture) return;
  e.preventDefault();
  try {
    let dataUrl = await new Promise<string>((done, fail) => {
      const reader = new FileReader();
      reader.onload = () => done(reader.result as string);
      reader.onerror = () => fail(reader.error);
      reader.readAsDataURL(picture);
    });
    if (!COVER_MIMES.includes(picture.type) || picture.size > MAX_COVER_BYTES) dataUrl = await jpegOf(dataUrl);
    if (currentPath === path) useCoverData(dataUrl);
  } catch (err) {
    host.showToast(`Cover was not pasted: ${friendlyError(err).text}`, { type: "error", key: "cover" });
  }
}

async function exportCover() {
  const cover = shownCover();
  if (!cover || isCoverPending()) return;
  try {
    if (await host.exportCover!(cover)) host.showToast("Cover saved", { type: "ok", key: "cover" });
  } catch (err) {
    host.showToast(`Cover was not saved: ${friendlyError(err).text}`, { type: "error", key: "cover" });
  }
}

interface Identified {
  title: string;
  artist: string;
  album?: string | null;
  year?: number | null;
  artworkUrl?: string | null;
  source: string;
  hint?: string;
}

function hideMatch() {
  matchPanel.classList.add("hidden");
  matchPanel.replaceChildren();
}

/** A checked line of the panel. */
function createChoice(...content: (Node | string)[]) {
  const row = document.createElement("label");
  row.className = "check-row";
  const box = document.createElement("input");
  box.type = "checkbox";
  box.checked = true;
  const mark = document.createElement("span");
  mark.className = "check-box";
  const text = document.createElement("span");
  text.append(...content);
  row.append(box, mark, text);
  return { row, box };
}

/** A name from iTunes is only a search by the file name, so it may be another song or another version. */
const matchHeading = (source: string) =>
  /itunes|catalog/i.test(source) ? "Possible match · iTunes" : `Match · ${/acoustid/i.test(source) ? "AcoustID fingerprint" : source}`;

/** Shows "was → new" for everything that differs. Nothing changes before Apply. */
function showMatch(found: Identified, path: string) {
  const fields: [label: string, input: HTMLInputElement, next: string][] = [
    ["Title", title, found.title], ["Artist", artist, found.artist], ["Album", album, found.album ?? ""], ["Year", year, found.year ? String(found.year) : ""],
  ];
  const changes = fields.filter(([, input, next]) => next && next !== input.value);
  const artworkUrl = !btnCover.disabled && found.artworkUrl ? found.artworkUrl : null;
  if (changes.length === 0 && !artworkUrl) {
    hideMatch();
    host.showToast(`Auto-ID: the tags already match${found.hint ? ` · ${found.hint}` : ""}`, { type: "ok" });
    return;
  }
  const head = document.createElement("div");
  head.className = "tags-autoid-head";
  head.textContent = `${matchHeading(found.source)}${found.hint ? ` · ${found.hint}` : ""}`;
  const choices = changes.map(([label, input, next]) => {
    const old = document.createElement("s");
    old.className = "tags-autoid-old";
    old.textContent = input.value || "(empty)";
    const now = document.createElement("span");
    now.className = "tags-autoid-new";
    now.textContent = next;
    return { ...createChoice(`${label}: `, old, " → ", now), apply: () => { input.value = next; } };
  });
  let cover: HTMLInputElement | null = null;
  const rows = choices.map((c) => c.row);
  if (artworkUrl) {
    const picture = document.createElement("img");
    picture.className = "tags-autoid-art";
    picture.alt = "";
    picture.width = picture.height = 48;
    // The same mode as the load on Apply, or the cached picture cannot be read then
    picture.crossOrigin = "anonymous";
    picture.src = artworkUrl;
    const choice = createChoice("New cover ", picture);
    cover = choice.box;
    rows.push(choice.row);
  }
  const button = (label: string, style: string, run: () => void) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = style;
    b.textContent = label;
    b.addEventListener("click", run);
    return b;
  };
  const actions = document.createElement("div");
  actions.className = "tags-actions";
  actions.append(
    button("Dismiss", "btn-sec btn-sm", hideMatch),
    button("Apply", "btn-sec btn-sm", async () => {
      if (saving || currentPath !== path) return;
      choices.filter((c) => c.box.checked).forEach((c) => c.apply());
      const wantsCover = cover?.checked;
      hideMatch();
      if (!wantsCover) return;
      try {
        const dataUrl = await jpegOf(artworkUrl!);
        if (currentPath === path) useCoverData(dataUrl);
      } catch {
        host.showToast("The cover could not be downloaded", { type: "warn", key: "cover" });
      }
    }),
  );
  matchPanel.replaceChildren(head, ...rows, actions);
  matchPanel.classList.remove("hidden");
}

/** Looks the song up by its sound or its name. The user takes over what is right and saves. */
async function autoIdentify() {
  const path = currentPath;
  if (!path || btnAutoId.disabled) return;
  btnAutoId.disabled = true;
  btnAutoId.textContent = "Identifying…";
  try {
    // "was" has to be what the file says
    await loading;
    const found = await invoke<Identified>("identify_audio_track", { path });
    if (currentPath === path) showMatch(found, path);
  } catch (err) {
    host.showToast(`Auto-ID: ${friendlyError(err).text}`, { type: "error" });
  } finally {
    btnAutoId.disabled = false;
    btnAutoId.textContent = "Auto-ID";
  }
}

export function bindTagEditor(tagHost: TagEditorHost) {
  host = tagHost;
  btnCopyCover = coverButton("Copy");
  btnPasteCover = coverButton("Paste");
  btnExportCover = coverButton("Save…");
  btnCopyCover.addEventListener("click", copyCover);
  btnPasteCover.addEventListener("click", pasteCover);
  btnExportCover.addEventListener("click", exportCover);
  btnCover.after(...[
    host.copyCover && btnCopyCover, host.pasteCover && btnPasteCover, host.exportCover && btnExportCover,
  ].filter((b): b is HTMLButtonElement => Boolean(b)));
  $<HTMLButtonElement>("btn-tags-close").addEventListener("click", requestCloseTagEditor);
  btnCancel.addEventListener("click", requestCloseTagEditor);
  artWrap.parentElement!.after(matchPanel);
  window.addEventListener("paste", pasteFromClipboard);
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
