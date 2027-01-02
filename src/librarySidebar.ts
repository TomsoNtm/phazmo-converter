/** Sidebar of the Library: All Tracks, Favorites, the playlists of the user and the collections on the disk. */
import { createArt, tintFolderArt, type CoverLoader } from "./containerArt";
import { setDetails } from "./details";
import { $, setTip } from "./dom";
import { HEART_FILLED_ICON, LIBRARY_ICON, PLUS_ICON, SIDEBAR_ICON } from "./icons";
import { folderColor, getFolderIcon } from "./folderColors";
import { endLibraryDrag, libraryDrag, makeSideItemDraggable, type LibraryDrag } from "./libraryDrag";
import { askForNewFolder, favorites, FAVORITES_ID, reorderFolders, userFolders } from "./playlists";
import { loadSidebarCollapsed, saveSidebarCollapsed } from "./sessionState";
import { moveKey } from "./sideOrder";
import type { LibraryFolder, LocalPlaylist } from "./types";

/** What a click opens and a double click plays. */
export type SideTarget = { kind: "all" } | { kind: "list"; list: LocalPlaylist } | { kind: "disk"; folder: LibraryFolder };

interface SidebarHost {
  open(target: SideTarget): void;
  play(target: SideTarget): void;
  menu(e: MouseEvent, target: SideTarget): void;
  /** Right click in the sidebar beside its items. */
  backgroundMenu(e: MouseEvent): void;
  isActive(target: SideTarget): boolean;
  /** Songs in a playlist of the user */
  countOf(list: LocalPlaylist): number;
  /** Put the dragged tracks, and those of a dragged collection, on a playlist. */
  addToPlaylist(id: string, drag: LibraryDrag): void;
  /** Move files on the disk; an empty `dir` is the library folder itself. */
  moveTracks(paths: string[], dir: string): void;
  /** All collections in the order the user has just set */
  reorderCollections(paths: string[]): void;
  loadCover: CoverLoader;
  changeRoot(): void;
}
let host: SidebarHost;

const view = $<HTMLDivElement>("view-library");
const main = $<HTMLDivElement>("side-main");
const foldersEl = $<HTMLDivElement>("side-folders");
const collectionsEl = $<HTMLDivElement>("side-collections");
const rootEl = $<HTMLSpanElement>("side-root");
const statsEl = $<HTMLSpanElement>("side-stats");
const btnCollapse = $<HTMLButtonElement>("btn-side-collapse");

let isCollapsed = loadSidebarCollapsed();
/** An item stays as long as what it shows, so its picture does not blink. */
const items = new Map<string, { el: HTMLElement; signature: string }>();

const icon = (html: string, className: string) => {
  const el = document.createElement("span");
  el.className = `side-icon ${className}`;
  el.innerHTML = html;
  return el;
};

function createItem(target: SideTarget, name: string, count: number | null, art: HTMLElement): HTMLElement {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "side-item";
  b.setAttribute("aria-label", name);
  b.dataset.tip = name; // shown while the sidebar has only the icons
  const label = document.createElement("span");
  label.className = "side-name";
  label.textContent = name;
  b.append(art, label);
  if (count !== null) {
    const n = document.createElement("span");
    n.className = "side-count";
    n.textContent = String(count);
    b.append(n);
  }
  // The second click of a double click has nothing more to open
  b.addEventListener("click", (e) => { if (e.detail < 2) host.open(target); });
  b.addEventListener("dblclick", () => host.play(target));
  b.addEventListener("contextmenu", (e) => host.menu(e, target));
  if (target.kind === "disk") makeSideItemDraggable(b, "collections", target.folder.path);
  if (target.kind === "list" && target.list.id !== FAVORITES_ID) makeSideItemDraggable(b, "folders", target.list.id);
  if (target.kind === "list") b.dataset.drop = target.list.id;
  else b.dataset.move = target.kind === "disk" ? target.folder.path : "";
  return b;
}

function itemFor(key: string, target: SideTarget, shown: unknown[], build: () => HTMLElement): HTMLElement {
  const signature = JSON.stringify(shown);
  let item = items.get(key);
  if (item?.signature !== signature) items.set(key, (item = { el: build(), signature }));
  const isActive = host.isActive(target);
  item.el.classList.toggle("active", isActive);
  if (isActive) item.el.setAttribute("aria-current", "page");
  else item.el.removeAttribute("aria-current");
  return item.el;
}

function place(box: HTMLElement, els: HTMLElement[]) {
  const isSame = els.length === box.childElementCount && els.every((el, i) => box.children[i] === el);
  if (!isSame) box.replaceChildren(...els);
}

function hint(text: string): HTMLElement {
  const el = document.createElement("div");
  el.className = "side-hint";
  el.textContent = text;
  return el;
}

export interface SidebarData {
  /** Null while the library is not read */
  trackCount: number | null;
  collections: LibraryFolder[];
  root: string;
  stats: string;
}
let data: SidebarData = { trackCount: null, collections: [], root: "", stats: "" };

/** Without `next` only the playlists of the user and the open place are brought up to date. */
export function renderSidebar(next: Partial<SidebarData> = {}) {
  data = { ...data, ...next };
  const listItem = (list: LocalPlaylist, art: () => HTMLElement, ...look: string[]) => {
    const target: SideTarget = { kind: "list", list };
    const count = host.countOf(list);
    // The whole list is in the click, so it has to be the newest one
    return itemFor(`list|${list.id}`, target, [list, count, ...look], () => createItem(target, list.name, count, art()));
  };
  const all: SideTarget = { kind: "all" };
  place(main, [
    itemFor("all", all, [data.trackCount], () => createItem(all, "All Tracks", data.trackCount, icon(LIBRARY_ICON, "is-all"))),
    listItem(favorites(), () => icon(HEART_FILLED_ICON, "is-heart")),
  ]);
  const folders = userFolders();
  place(foldersEl, folders.length > 0
    ? folders.map((list) => {
        const color = folderColor(list.id);
        const icon = getFolderIcon(list.id);
        return listItem(list, () => createArt("folder", [], host.loadCover, list.picture, color, icon), color, icon);
      })
    : [hint("Group tracks or albums into playlists")]);
  place(collectionsEl, data.collections.length > 0
    ? data.collections.map((folder) => {
        const target: SideTarget = { kind: "disk", folder };
        return itemFor(`disk|${folder.path}`, target, [folder], () =>
          createItem(target, folder.name, folder.trackCount, createArt(folder.kind, folder.coverPaths, host.loadCover, folder.picture?.file)));
      })
    : data.trackCount === null ? [] : [hint("Downloaded albums and playlists show up here")]);
  items.forEach(({ el }, key) => { if (!el.isConnected) items.delete(key); });
  rootEl.textContent = data.root.split(/[\\/]/).filter(Boolean).pop() ?? "";
  setDetails(rootEl, data.root);
  statsEl.textContent = data.stats;
}

/** Only the look of the icon, for a color that is still being chosen; the next render brings the saved one. */
export function previewPlaylistColor(id: string, color: string) {
  tintFolderArt(items.get(`list|${id}`)?.el, color);
}

function syncCollapsed() {
  view.classList.toggle("side-collapsed", isCollapsed);
  btnCollapse.setAttribute("aria-expanded", String(!isCollapsed));
  const name = isCollapsed ? "Show the names" : "Show only icons";
  setTip(btnCollapse, name);
}

const keyOf = (el: HTMLElement) => el.dataset.drop ?? el.dataset.move ?? "";
/** A line between two items is still meant this far outside of the section. */
const SECTION_MARGIN_PX = 12;

/** Where the dragged item of the sidebar would go in its own section; null when the pointer is not there. */
function newPlaceAt(y: number): { order: string[]; isSame: boolean; line: HTMLElement; isAfter: boolean } | null {
  const moving = libraryDrag()?.moving;
  if (!moving) return null;
  const box = moving.section === "folders" ? foldersEl : collectionsEl;
  const { top, bottom } = box.getBoundingClientRect();
  // Below the last section there is only empty space
  if (y < top - SECTION_MARGIN_PX || (box.nextElementSibling && y > bottom + SECTION_MARGIN_PX)) return null;
  const els = [...box.querySelectorAll<HTMLElement>(".side-item")];
  if (els.length === 0) return null;
  const next = els.find((el) => {
    const rect = el.getBoundingClientRect();
    return y < rect.top + rect.height / 2;
  });
  const keys = els.map(keyOf);
  const order = moveKey(keys, moving.key, next ? keyOf(next) : null);
  return { order, isSame: order === keys, line: next ?? els[els.length - 1], isAfter: !next };
}

/** Playlists of the user and Favorites put what is dragged on their list. Collections and All Tracks move the files, so they take only tracks.
 * An item dragged inside of its own section only changes its place there, which a line shows. */
function bindDrop(sidebar: HTMLElement) {
  let over: HTMLElement | null = null;
  let overClass = "";
  const mark = (el: HTMLElement | null, className = "is-drop") => {
    if (el === over && className === overClass) return;
    if (overClass) over?.classList.remove(overClass);
    over = el;
    overClass = className;
    over?.classList.add(className);
  };
  const targetOf = (e: DragEvent) => {
    const drag = libraryDrag();
    if (drag?.moving?.section === "folders") return null; // a playlist does not go into another one
    return (e.target as Element).closest<HTMLElement>(drag?.paths.length ? "[data-drop], [data-move]" : "[data-drop]");
  };
  sidebar.addEventListener("dragover", (e) => {
    if (!libraryDrag()) return; // a link from another program goes to the Downloader, as everywhere
    e.stopPropagation();
    const place = newPlaceAt(e.clientY);
    if (place) {
      mark(place.isSame ? null : place.line, place.isAfter ? "drop-after" : "drop-before");
      e.preventDefault();
      e.dataTransfer!.dropEffect = "move";
      return;
    }
    const target = targetOf(e);
    // On a collection or All Tracks the files go to another folder of the disk; a playlist only lists them
    const isMove = target?.dataset.move !== undefined;
    mark(target, isMove ? "is-drop-move" : "is-drop");
    if (target) {
      e.preventDefault();
      // Windows drags a track as a copy only, and the browser refuses a drop with an effect that is not allowed
      const canMove = /move|all|uninitialized/i.test(e.dataTransfer!.effectAllowed);
      e.dataTransfer!.dropEffect = isMove && canMove ? "move" : "copy";
    } else e.dataTransfer!.dropEffect = "none";
  });
  sidebar.addEventListener("dragleave", (e) => { if (!sidebar.contains(e.relatedTarget as Node | null)) mark(null); });
  sidebar.addEventListener("drop", (e) => {
    const drag = libraryDrag();
    const place = newPlaceAt(e.clientY);
    const target = targetOf(e);
    mark(null);
    if (!drag) return;
    e.preventDefault(); // tells the handler of the window that this drop is done
    endLibraryDrag();
    if (place) {
      if (place.isSame) return;
      if (drag.moving?.section === "collections") return host.reorderCollections(place.order);
      reorderFolders(place.order);
      return renderSidebar();
    }
    if (!target) return;
    const { drop: id, move: dir } = target.dataset;
    if (id) host.addToPlaylist(id, drag);
    else if (dir !== undefined) host.moveTracks(drag.paths, dir);
  });
}

export function bindSidebar(sidebarHost: SidebarHost) {
  host = sidebarHost;
  btnCollapse.innerHTML = SIDEBAR_ICON;
  btnCollapse.addEventListener("click", () => {
    isCollapsed = !isCollapsed;
    saveSidebarCollapsed(isCollapsed);
    syncCollapsed();
  });
  const btnNew = $<HTMLButtonElement>("btn-new-folder");
  btnNew.innerHTML = PLUS_ICON;
  btnNew.dataset.tip = "New Playlist";
  btnNew.addEventListener("click", askForNewFolder);
  $<HTMLButtonElement>("btn-lib-folder").addEventListener("click", () => host.changeRoot());
  const sidebar = $<HTMLElement>("lib-sidebar");
  // The menu of an item stops the event, so this one gets only the rest
  sidebar.addEventListener("contextmenu", (e) => host.backgroundMenu(e));
  bindDrop(sidebar);
  syncCollapsed();
  renderSidebar();
}

