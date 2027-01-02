/** Up Next drawer: what plays now, what the user has added, and the rest of the list. */
import { $, setText } from "./dom";
import { CLOSE_ICON, DOWN_ICON, NOTE_ICON, UP_ICON } from "./icons";
import { endLibraryDrag, libraryDrag } from "./libraryDrag";
import { createThumb, thumbUrl } from "./localAudio";
import type { PlayQueue } from "./playQueue";
import { formatSec } from "./text";
import type { LibraryTrack } from "./types";

interface UpNextHost {
  queue: PlayQueue;
  isPlaying(): boolean;
  /** `take` moves the queue to the track that was clicked. */
  jump(take: () => LibraryTrack | null): void;
  /** The order was changed here, so the badge has to follow. */
  onChange(): void;
  /** Gives the rows of "Next from" a button that takes the song out; `onChange` follows. */
  onRemoveNext?(path: string): void;
  /** Tracks of the Library were dropped on the panel. */
  onDropTrack?(paths: string[]): void;
}
let host: UpNextHost;

/** The end of a long list is only counted: nobody scrolls through thousands of songs here. */
const UPCOMING_SHOWN = 100;
const DRAG_TYPE = "application/x-phazmo-up-next";

const drawer = $<HTMLElement>("up-next-drawer");
const list = $<HTMLDivElement>("up-next-list");
/** In the bottom player and in the listening mode. */
const toggles = [$<HTMLButtonElement>("btn-mini-queue"), $<HTMLButtonElement>("btn-ls-queue")];
const badges = [$<HTMLSpanElement>("up-next-badge"), $<HTMLSpanElement>("ls-queue-badge")];

export const isUpNextOpen = () => !drawer.classList.contains("hidden");

function setOpen(isOpen: boolean) {
  drawer.classList.toggle("hidden", !isOpen);
  // The views under the drawer make room for it
  document.body.classList.toggle("has-up-next", isOpen);
  for (const btn of toggles) {
    btn.classList.toggle("active", isOpen);
    btn.setAttribute("aria-pressed", String(isOpen));
  }
  renderUpNext();
}
export const closeUpNext = () => setOpen(false);
export const toggleUpNext = () => setOpen(!isUpNextOpen());

function head(text: string, button?: HTMLElement): HTMLElement {
  const el = document.createElement("div");
  el.className = "un-head";
  const label = document.createElement("span");
  label.className = "un-head-text";
  label.textContent = text;
  el.append(label, ...(button ? [button] : []));
  return el;
}

function smallButton(icon: string, name: string, run: () => void): HTMLButtonElement {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "un-btn";
  b.innerHTML = icon;
  b.setAttribute("aria-label", name);
  b.addEventListener("click", (e) => { e.stopPropagation(); run(); });
  return b;
}

type RowKind = "now" | "added" | "next";
/** A row on the screen. Its place may change, so its buttons read `index` at the click. */
interface Row {
  el: HTMLElement;
  art: HTMLElement;
  kind: RowKind;
  /** Everything it shows besides its place */
  signature: string;
  cover: string;
  index: number;
  /** Brings the arrows up to date; only rows added by hand have them. */
  syncPlace?: (count: number) => void;
}
let rows = new Map<string, Row[]>();

function createCover(track: LibraryTrack): HTMLElement {
  const art = document.createElement("span");
  art.className = "un-art";
  const showNote = () => { art.innerHTML = NOTE_ICON; };
  const img = createThumb(track, showNote);
  if (img) art.append(img);
  else showNote();
  return art;
}

function change(edit: () => unknown) {
  edit();
  host.onChange();
}

/** `art` comes from another row of the same song, so its cover does not load again. */
function createRow(track: LibraryTrack, kind: RowKind, signature: string, art = createCover(track)): Row {
  const { queue } = host;
  const el = document.createElement("div");
  el.className = `un-item${kind === "now" ? " is-now" : ""}`;
  const row: Row = { el, art, kind, signature, cover: thumbUrl(track), index: 0 };
  const pick = document.createElement(kind === "now" ? "div" : "button");
  pick.className = "un-pick";
  const names = document.createElement("span");
  names.className = "un-names";
  for (const [className, text] of [["un-title", track.title], ["un-artist", track.artist || track.ext.toUpperCase()]]) {
    const name = document.createElement("span");
    name.className = className;
    name.textContent = text;
    names.append(name);
  }
  const time = document.createElement("span");
  time.className = "un-time";
  time.textContent = track.durationSec > 0 ? formatSec(track.durationSec) : "";
  pick.append(art, names, time);
  if (kind !== "now") {
    pick.addEventListener("click", () => host.jump(() => (kind === "added" ? queue.jumpToUpNext(row.index) : queue.jumpToUpcoming(row.index))));
  }
  el.append(pick);
  if (kind === "added") makeMovable(row);
  else if (kind === "next" && host.onRemoveNext) {
    const buttons = document.createElement("span");
    buttons.className = "un-buttons";
    buttons.append(smallButton(CLOSE_ICON, "Remove from the list", () => change(() => host.onRemoveNext?.(track.path))));
    el.append(buttons);
  }
  return row;
}

function makeMovable(row: Row) {
  const { queue } = host;
  const { el } = row;
  el.draggable = true;
  el.addEventListener("dragstart", (e) => {
    e.dataTransfer!.setData(DRAG_TYPE, String(row.index));
    e.dataTransfer!.effectAllowed = "copyMove";
    el.classList.add("is-dragged");
  });
  el.addEventListener("dragend", () => { el.classList.remove("is-dragged"); markDrop(null); });
  const buttons = document.createElement("span");
  buttons.className = "un-buttons";
  const up = smallButton(UP_ICON, "Move up", () => change(() => queue.moveUpNext(row.index, row.index - 1)));
  const down = smallButton(DOWN_ICON, "Move down", () => change(() => queue.moveUpNext(row.index, row.index + 1)));
  buttons.append(up, down, smallButton(CLOSE_ICON, "Remove from Up Next", () => change(() => queue.removeUpNext(row.index))));
  el.append(buttons);
  row.syncPlace = (count) => {
    el.dataset.index = String(row.index);
    up.disabled = row.index === 0;
    down.disabled = row.index === count - 1;
  };
}

/** Makes `els` the content of `box`. Those already in place are not touched. */
function place(box: HTMLElement, els: HTMLElement[]) {
  const wanted = new Set<Element>(els);
  for (const el of [...box.children]) if (!wanted.has(el)) el.remove();
  let next = box.firstElementChild;
  for (const el of els) {
    if (el === next) next = next.nextElementSibling;
    else box.insertBefore(el, next);
  }
}

const added = document.createElement("div");
added.id = "up-next-added";

let shownSignature = "";
/** Brings the badge and the open drawer up to date. */
export function renderUpNext() {
  const addedCount = host.queue.upNext.length;
  for (const badge of badges) {
    setText(badge, String(addedCount));
    badge.classList.toggle("hidden", addedCount === 0);
  }
  if (!isUpNextOpen()) return;
  drawer.classList.toggle("is-playing", host.isPlaying());
  const { current, upNext, upcoming, contextLabel } = host.queue.snapshot();
  const shownUpcoming = upcoming.slice(0, UPCOMING_SHOWN);
  // Play and pause must not touch the list, or a drag in it would be lost
  const signature = JSON.stringify([current, upNext, shownUpcoming, upcoming.length, contextLabel]);
  if (signature === shownSignature) return;
  shownSignature = signature;
  const { scrollTop } = list;

  // Rows of songs that stay are used again, so their covers neither load nor blink
  const old = rows;
  rows = new Map();
  const rowsOf = (tracks: LibraryTrack[], kind: RowKind) => tracks.map((track, index) => {
    const sig = JSON.stringify([track.title, track.artist, track.ext, track.durationSec, thumbUrl(track)]);
    const known = old.get(track.path) ?? [];
    const same = known.findIndex((row) => row.kind === kind && row.signature === sig);
    let row = same >= 0 ? known.splice(same, 1)[0] : undefined;
    if (!row) {
      const other = known.findIndex(({ cover }) => cover === thumbUrl(track));
      row = createRow(track, kind, sig, other >= 0 ? known.splice(other, 1)[0].art : undefined);
    }
    row.index = index;
    row.syncPlace?.(tracks.length);
    const kept = rows.get(track.path);
    if (kept) kept.push(row);
    else rows.set(track.path, [row]);
    return row.el;
  });
  const note = (text: string) => {
    const el = document.createElement("div");
    el.className = "un-note";
    el.textContent = text;
    return el;
  };
  const els: HTMLElement[] = [];
  if (current) els.push(head("Now Playing"), ...rowsOf([current], "now"));
  const clear = document.createElement("button");
  clear.type = "button";
  clear.className = "text-btn";
  clear.textContent = "Clear";
  clear.addEventListener("click", () => change(() => host.queue.clearUpNext()));
  place(added, rowsOf(upNext, "added"));
  els.push(head("Up Next", upNext.length > 0 ? clear : undefined), upNext.length > 0 ? added : note("Right-click a track and pick Play Next or Add to Up Next."));
  if (upcoming.length > 0) {
    els.push(head(contextLabel ? `Next from: ${contextLabel}` : "Next"), ...rowsOf(shownUpcoming, "next"));
    if (upcoming.length > UPCOMING_SHOWN) els.push(note(`+ ${upcoming.length - UPCOMING_SHOWN} more`));
  }
  place(list, els);
  list.scrollTop = scrollTop;
}

function markDrop(row: HTMLElement | null, isAfter = false) {
  list.querySelectorAll(".drop-before, .drop-after").forEach((el) => el.classList.remove("drop-before", "drop-after"));
  row?.classList.add(isAfter ? "drop-after" : "drop-before");
}

function bindReorder() {
  const placeOf = (e: DragEvent) => {
    const row = (e.target as Element).closest<HTMLElement>("#up-next-added > .un-item");
    if (!row || !e.dataTransfer?.types.includes(DRAG_TYPE)) return null;
    const { top, height } = row.getBoundingClientRect();
    return { row, isAfter: e.clientY > top + height / 2 };
  };
  list.addEventListener("dragover", (e) => {
    const place = placeOf(e);
    markDrop(place?.row ?? null, place?.isAfter);
    if (!place) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer!.dropEffect = "move";
  });
  list.addEventListener("drop", (e) => {
    const place = placeOf(e);
    markDrop(null);
    if (!place) return;
    e.preventDefault();
    const from = Number(e.dataTransfer!.getData(DRAG_TYPE));
    const gap = Number(place.row.dataset.index) + (place.isAfter ? 1 : 0);
    change(() => host.queue.moveUpNext(from, gap > from ? gap - 1 : gap));
  });
}

/** Tracks dragged out of the Library may be let go anywhere on the panel. */
function bindTrackDrop() {
  const tracksOf = () => {
    const drag = libraryDrag();
    return host.onDropTrack && drag && !drag.moving && drag.paths.length > 0 ? drag.paths : null;
  };
  drawer.addEventListener("dragover", (e) => {
    if (!tracksOf()) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer!.dropEffect = "copy";
    drawer.classList.add("is-drop");
  });
  drawer.addEventListener("dragleave", (e) => { if (!drawer.contains(e.relatedTarget as Node | null)) drawer.classList.remove("is-drop"); });
  drawer.addEventListener("drop", (e) => {
    drawer.classList.remove("is-drop");
    const paths = tracksOf();
    if (!paths) return;
    e.preventDefault();
    e.stopPropagation();
    endLibraryDrag();
    host.onDropTrack!([...paths]);
  });
}

export function bindUpNext(upNextHost: UpNextHost) {
  host = upNextHost;
  for (const btn of toggles) btn.addEventListener("click", toggleUpNext);
  $<HTMLButtonElement>("btn-up-next-close").addEventListener("click", closeUpNext);
  bindReorder();
  bindTrackDrop();
  renderUpNext();
}
