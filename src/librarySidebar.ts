/** Sidebar of the Library: All Tracks, Favorites, the folders of the user and the collections on the disk. */
import { createArt, type CoverLoader } from "./containerArt";
import { setDetails } from "./details";
import { $ } from "./dom";
import { HEART_FILLED_ICON, LIBRARY_ICON, PLUS_ICON, SIDEBAR_ICON } from "./icons";
import { folderColor } from "./folderColors";
import { endLibraryDrag, libraryDrag, makeCollectionDraggable } from "./libraryDrag";
import { addToFolder, askForNewFolder, favorites, userFolders } from "./playlists";
import { loadSidebarCollapsed, saveSidebarCollapsed } from "./sessionState";
import type { LibraryFolder, LocalPlaylist } from "./types";

/** What a click opens. */
export type SideTarget = { kind: "all" } | { kind: "list"; list: LocalPlaylist } | { kind: "disk"; folder: LibraryFolder };

interface SidebarHost {
  open(target: SideTarget): void;
  menu(e: MouseEvent, target: SideTarget): void;
  isActive(target: SideTarget): boolean;
  /** Songs in a folder of the user */
  countOf(list: LocalPlaylist): number;
  /** Move files on the disk; an empty `dir` is the library folder itself. */
  moveTracks(paths: string[], dir: string): void;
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
  b.addEventListener("click", () => host.open(target));
  b.addEventListener("contextmenu", (e) => host.menu(e, target));
  if (target.kind === "disk") makeCollectionDraggable(b, target.folder.path);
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
  trackCount: number;
  collections: LibraryFolder[];
  root: string;
  stats: string;
}
let data: SidebarData = { trackCount: 0, collections: [], root: "", stats: "" };

/** Without `next` only the folders of the user and the open place are brought up to date. */
export function renderSidebar(next: Partial<SidebarData> = {}) {
  data = { ...data, ...next };
  const listItem = (list: LocalPlaylist, art: () => HTMLElement, color?: string) => {
    const target: SideTarget = { kind: "list", list };
    const count = host.countOf(list);
    // The whole list is in the click, so it has to be the newest one
    return itemFor(`list|${list.id}`, target, [list, count, color], () => createItem(target, list.name, count, art()));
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
        return listItem(list, () => createArt("folder", [], host.loadCover, list.picture, color), color);
      })
    : [hint("Mix tracks and collections in one folder")]);
  place(collectionsEl, data.collections.length > 0
    ? data.collections.map((folder) => {
        const target: SideTarget = { kind: "disk", folder };
        return itemFor(`disk|${folder.path}`, target, [folder], () =>
          createItem(target, folder.name, folder.trackCount, createArt(folder.kind, folder.coverPaths, host.loadCover, folder.picture?.file)));
      })
    : [hint("Downloaded albums and playlists show up here")]);
  items.forEach(({ el }, key) => { if (!el.isConnected) items.delete(key); });
  rootEl.textContent = data.root.split(/[\\/]/).filter(Boolean).pop() ?? "";
  setDetails(rootEl, data.root);
  statsEl.textContent = data.stats;
}

function syncCollapsed() {
  view.classList.toggle("side-collapsed", isCollapsed);
  btnCollapse.setAttribute("aria-expanded", String(!isCollapsed));
  btnCollapse.setAttribute("aria-label", isCollapsed ? "Show the names" : "Show only icons");
}

/** Folders of the user and Favorites put what is dragged on their list. Collections and All Tracks move the files, so they take only tracks. */
function bindDrop(sidebar: HTMLElement) {
  let over: HTMLElement | null = null;
  const mark = (el: HTMLElement | null) => {
    if (el === over) return;
    over?.classList.remove("is-drop");
    over = el;
    over?.classList.add("is-drop");
  };
  const targetOf = (e: DragEvent) =>
    (e.target as Element).closest<HTMLElement>(libraryDrag()?.paths.length ? "[data-drop], [data-move]" : "[data-drop]");
  sidebar.addEventListener("dragover", (e) => {
    if (!libraryDrag()) return; // a link from another program goes to the Downloader, as everywhere
    const target = targetOf(e);
    mark(target);
    e.stopPropagation();
    if (target) {
      e.preventDefault();
      e.dataTransfer!.dropEffect = "copy";
    } else e.dataTransfer!.dropEffect = "none";
  });
  sidebar.addEventListener("dragleave", (e) => { if (!sidebar.contains(e.relatedTarget as Node | null)) mark(null); });
  sidebar.addEventListener("drop", (e) => {
    const drag = libraryDrag();
    const target = targetOf(e);
    mark(null);
    if (!drag) return;
    e.preventDefault(); // tells the handler of the window that this drop is done
    endLibraryDrag();
    if (!target) return;
    const { drop: id, move: dir } = target.dataset;
    if (id) addToFolder(id, drag);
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
  btnNew.addEventListener("click", askForNewFolder);
  $<HTMLButtonElement>("btn-lib-folder").addEventListener("click", () => host.changeRoot());
  bindDrop($<HTMLElement>("lib-sidebar"));
  syncCollapsed();
  renderSidebar();
}

