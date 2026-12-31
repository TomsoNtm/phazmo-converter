/** Pictures of albums, playlists and folders: the chosen one, then the cover from the source, then one made here. Three shapes tell them apart; the source of the music is never shown. */
import { invoke } from "@tauri-apps/api/core";
import { HEART_FILLED_ICON, FOLDER_ICON, NOTE_ICON } from "./icons";
import { folderIconSvg } from "./folderColors";
import type { LibraryFolder } from "./types";

export type ArtKind = LibraryFolder["kind"] | "favorites";
/** Cover of a song as a data URL, or null when it has none. */
export type CoverLoader = (path: string) => Promise<string | null>;

const COLLAGE = 4;
const pending = new WeakMap<Element, () => void>();
/** Covers are read when their picture comes near the screen. */
const observer = new IntersectionObserver((entries) => {
  for (const { isIntersecting, target } of entries) {
    if (!isIntersecting) continue;
    observer.unobserve(target);
    pending.get(target)?.();
    pending.delete(target);
  }
}, { rootMargin: "200px" });

export function whenSeen(el: Element, run: () => void) {
  pending.set(el, run);
  observer.observe(el);
}

const part = (tag: string, className: string) => {
  const el = document.createElement(tag);
  el.className = className;
  return el;
};

function picture(src: string): HTMLImageElement {
  const img = document.createElement("img");
  img.src = src;
  img.alt = "";
  img.draggable = false;
  return img;
}

/** Two or three covers are repeated, so the collage has no holes and no two neighbours are the same. */
function collageOf(covers: string[]): string[] {
  if (covers.length === 2) return [covers[0], covers[1], covers[1], covers[0]];
  if (covers.length === 3) return [...covers, covers[0]];
  return covers;
}

/** A file never gets another picture, so its name is enough. */
const pictures = new Map<string, Promise<string | null>>();
function loadPicture(file: string): Promise<string | null> {
  let src = pictures.get(file);
  if (!src) {
    src = invoke<string | null>("get_library_picture", { file }).catch(() => null);
    pictures.set(file, src);
  }
  return src;
}

/** `paths` are songs that may have a cover: as many are read as the picture needs. `file` is a picture kept by the engine, which comes first. `color` and `icon` are the look of a playlist of the user. */
export function createArt(kind: ArtKind, paths: string[], load: CoverLoader, file?: string | null, color?: string, icon?: string): HTMLElement {
  if (file) {
    const art = part("span", `c-art ${kind === "folder" ? "is-pictured" : `is-${kind}`}`);
    const cover = part("span", "c-cover");
    if (kind !== "folder") art.append(part("i", kind === "album" ? "c-vinyl" : "c-stack"));
    art.append(cover);
    whenSeen(art, async () => {
      const src = await loadPicture(file);
      if (src) cover.replaceChildren(picture(src));
      else art.replaceWith(createArt(kind, paths, load, null, color, icon));
    });
    return art;
  }
  const art = part("span", `c-art is-${kind}`);
  if (kind === "folder" || kind === "favorites") {
    if (color) art.style.color = color;
    art.innerHTML = kind === "favorites" ? HEART_FILLED_ICON : icon ? folderIconSvg(icon) : FOLDER_ICON;
    return art;
  }
  const cover = part("span", "c-cover");
  cover.innerHTML = NOTE_ICON;
  // The record stands out on the right of its sleeve; a playlist is the first card of a pile
  art.append(part("i", kind === "album" ? "c-vinyl" : "c-stack"), cover);
  whenSeen(art, async () => {
    const wanted = kind === "album" ? 1 : COLLAGE;
    const covers: string[] = [];
    for (const path of paths) {
      const src = await load(path);
      if (src && !covers.includes(src)) covers.push(src);
      if (covers.length === wanted) break;
    }
    if (covers.length === 0) return;
    cover.classList.toggle("is-collage", covers.length > 1);
    cover.replaceChildren(...collageOf(covers).map(picture));
  });
  return art;
}

/** Another color for the folder icon inside of `box`; a picture has none. */
export function tintFolderArt(box: Element | undefined, color: string) {
  const art = box?.querySelector<HTMLElement>(".c-art.is-folder");
  if (art) art.style.color = color;
}
