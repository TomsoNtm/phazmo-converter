/** What is being dragged out of the Library, for the folders of the sidebar. */
export interface LibraryDrag {
  /** Audio files */
  paths: string[];
  /** Whole folders of the disk */
  dirs: string[];
}

let current: LibraryDrag | null = null;

export const libraryDrag = () => current;

export function beginLibraryDrag(drag: LibraryDrag) {
  current = drag;
  document.body.classList.add("lib-dragging");
  document.body.classList.toggle("lib-dragging-tracks", drag.paths.length > 0);
}

/** `drag`: ends only this one, when a newer one may have started since then. */
export function endLibraryDrag(drag?: LibraryDrag) {
  if (drag && drag !== current) return;
  current = null;
  document.body.classList.remove("lib-dragging", "lib-dragging-tracks");
}

const COLLECTION_TYPE = "application/x-phazmo-collection";
/** Makes an element that stands for a folder of the disk draggable. It never leaves the window as a file. */
export function makeCollectionDraggable(el: HTMLElement, dir: string) {
  el.draggable = true;
  el.addEventListener("dragstart", (e) => {
    e.stopPropagation();
    e.dataTransfer!.setData(COLLECTION_TYPE, dir);
    e.dataTransfer!.effectAllowed = "copy";
    beginLibraryDrag({ paths: [], dirs: [dir] });
  });
  el.addEventListener("dragend", () => endLibraryDrag());
}
