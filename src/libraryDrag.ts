/** What is being dragged out of the Library, for the playlists of the sidebar. */
export interface LibraryDrag {
  /** Audio files */
  paths: string[];
  /** Whole folders of the disk */
  dirs: string[];
  /** An item of the sidebar that can also take another place in its section */
  moving?: { section: SideSection; key: string };
}
export type SideSection = "folders" | "collections";

let current: LibraryDrag | null = null;

export const libraryDrag = () => current;

export function beginLibraryDrag(drag: LibraryDrag) {
  current = drag;
  document.body.classList.add("lib-dragging");
  document.body.classList.toggle("lib-dragging-tracks", drag.paths.length > 0);
  for (const section of ["folders", "collections"]) document.body.classList.toggle(`lib-moving-${section}`, drag.moving?.section === section);
}

/** `drag`: ends only this one, when a newer one may have started since then. */
export function endLibraryDrag(drag?: LibraryDrag) {
  if (drag && drag !== current) return;
  current = null;
  document.body.classList.remove("lib-dragging", "lib-dragging-tracks", "lib-moving-folders", "lib-moving-collections");
}

const COLLECTION_TYPE = "application/x-phazmo-collection";
/** Makes an element that stands for a folder of the disk draggable. It never leaves the window as a file. */
export const makeCollectionDraggable = (el: HTMLElement, dir: string) =>
  makeDraggable(el, COLLECTION_TYPE, dir, "copy", { paths: [], dirs: [dir] });

/** An item of the sidebar: it changes its place there, and a collection also goes into playlists of the user. */
export const makeSideItemDraggable = (el: HTMLElement, section: SideSection, key: string) =>
  section === "collections"
    ? makeDraggable(el, COLLECTION_TYPE, key, "copyMove", { paths: [], dirs: [key], moving: { section, key } })
    : makeDraggable(el, "application/x-phazmo-folder", key, "move", { paths: [], dirs: [], moving: { section, key } });

function makeDraggable(el: HTMLElement, type: string, value: string, effect: DataTransfer["effectAllowed"], drag: LibraryDrag) {
  el.draggable = true;
  el.addEventListener("dragstart", (e) => {
    e.stopPropagation();
    e.dataTransfer!.setData(type, value);
    e.dataTransfer!.effectAllowed = effect;
    beginLibraryDrag(drag);
  });
  el.addEventListener("dragend", () => endLibraryDrag());
}
