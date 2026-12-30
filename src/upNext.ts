/** Up Next drawer: what plays now, what the user has added, and the rest of the list. */
import { whenSeen, type CoverLoader } from "./containerArt";
import { $ } from "./dom";
import { CLOSE_ICON, DOWN_ICON, NOTE_ICON, UP_ICON } from "./icons";
import type { PlayQueue } from "./playQueue";
import { formatSec } from "./text";
import type { LibraryTrack } from "./types";

interface UpNextHost {
  queue: PlayQueue;
  loadCover: CoverLoader;
  isPlaying(): boolean;
  /** `take` moves the queue to the track that was clicked. */
  jump(take: () => LibraryTrack | null): void;
  /** The order was changed here, so the badge has to follow. */
  onChange(): void;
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

function trackRow(track: LibraryTrack, onClick: (() => void) | null): HTMLElement {
  const row = document.createElement("div");
  row.className = "un-item";
  const pick = document.createElement(onClick ? "button" : "div");
  pick.className = "un-pick";
  const art = document.createElement("span");
  art.className = "un-art";
  art.innerHTML = NOTE_ICON;
  whenSeen(art, async () => {
    const src = await host.loadCover(track.path);
    if (!src) return;
    const img = document.createElement("img");
    img.src = src;
    img.alt = "";
    img.draggable = false;
    art.replaceChildren(img);
  });
  const names = document.createElement("span");
  names.className = "un-names";
  for (const [className, text] of [["un-title", track.title], ["un-artist", track.artist || track.ext.toUpperCase()]]) {
    const el = document.createElement("span");
    el.className = className;
    el.textContent = text;
    names.append(el);
  }
  const time = document.createElement("span");
  time.className = "un-time";
  time.textContent = track.durationSec > 0 ? formatSec(track.durationSec) : "";
  pick.append(art, names, time);
  if (onClick) {
    pick.addEventListener("click", onClick);
  }
  row.append(pick);
  return row;
}

function change(edit: () => unknown) {
  edit();
  host.onChange();
}

function upNextRow(track: LibraryTrack, index: number, count: number): HTMLElement {
  const { queue } = host;
  const row = trackRow(track, () => host.jump(() => queue.jumpToUpNext(index)));
  row.dataset.index = String(index);
  row.draggable = true;
  row.addEventListener("dragstart", (e) => {
    e.dataTransfer!.setData(DRAG_TYPE, String(index));
    e.dataTransfer!.effectAllowed = "copyMove";
    row.classList.add("is-dragged");
  });
  row.addEventListener("dragend", () => { row.classList.remove("is-dragged"); markDrop(null); });
  const buttons = document.createElement("span");
  buttons.className = "un-buttons";
  const up = smallButton(UP_ICON, "Move up", () => change(() => queue.moveUpNext(index, index - 1)));
  const down = smallButton(DOWN_ICON, "Move down", () => change(() => queue.moveUpNext(index, index + 1)));
  up.disabled = index === 0;
  down.disabled = index === count - 1;
  buttons.append(up, down, smallButton(CLOSE_ICON, "Remove from Up Next", () => change(() => queue.removeUpNext(index))));
  row.append(buttons);
  return row;
}

let shownSignature = "";
/** Brings the badge and the open drawer up to date. */
export function renderUpNext() {
  const { current, upNext, upcoming, contextLabel } = host.queue.snapshot();
  for (const badge of badges) {
    badge.textContent = String(upNext.length);
    badge.classList.toggle("hidden", upNext.length === 0);
  }
  if (!isUpNextOpen()) return;
  drawer.classList.toggle("is-playing", host.isPlaying());
  // Play and pause must not build the list again, or a drag in it would be lost
  const signature = JSON.stringify([current, upNext, upcoming.slice(0, UPCOMING_SHOWN), upcoming.length, contextLabel]);
  if (signature === shownSignature) return;
  shownSignature = signature;
  const { scrollTop } = list;
  const note = (text: string) => {
    const el = document.createElement("div");
    el.className = "un-note";
    el.textContent = text;
    return el;
  };
  const els: HTMLElement[] = [];
  if (current) {
    const row = trackRow(current, null);
    row.classList.add("is-now");
    els.push(head("Now Playing"), row);
  }
  const clear = document.createElement("button");
  clear.type = "button";
  clear.className = "text-btn";
  clear.textContent = "Clear";
  clear.addEventListener("click", () => change(() => host.queue.clearUpNext()));
  const added = document.createElement("div");
  added.id = "up-next-added";
  added.append(...upNext.map((track, i) => upNextRow(track, i, upNext.length)));
  els.push(head("Up Next", upNext.length > 0 ? clear : undefined), upNext.length > 0 ? added : note("Right-click a track and pick Play Next or Add to Up Next."));
  if (upcoming.length > 0) {
    els.push(
      head(contextLabel ? `Next from: ${contextLabel}` : "Next"),
      ...upcoming.slice(0, UPCOMING_SHOWN).map((track, i) => trackRow(track, () => host.jump(() => host.queue.jumpToUpcoming(i)))),
    );
    if (upcoming.length > UPCOMING_SHOWN) els.push(note(`+ ${upcoming.length - UPCOMING_SHOWN} more`));
  }
  list.replaceChildren(...els);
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

export function bindUpNext(upNextHost: UpNextHost) {
  host = upNextHost;
  for (const btn of toggles) btn.addEventListener("click", toggleUpNext);
  $<HTMLButtonElement>("btn-up-next-close").addEventListener("click", closeUpNext);
  bindReorder();
  renderUpNext();
}
