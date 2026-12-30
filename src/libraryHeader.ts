/** Head of the open place of the Library: picture, name, totals and Play. It scrolls away with the list. */
import { createArt, type ArtKind, type CoverLoader } from "./containerArt";
import { $ } from "./dom";
import { MORE_ICON, PLAY_ICON, SHUFFLE_ICON } from "./icons";

export interface HeaderPlace {
  key: string;
  name: string;
  /** Null for All Tracks, which has no picture. */
  art: { kind: ArtKind; label: string; paths: string[]; file?: string | null; color?: string } | null;
  /** Folders above a nested folder */
  crumbs: { name: string; path: string }[];
  stats: string;
  canPlay: boolean;
}

interface HeaderHost {
  play(isShuffled: boolean): void;
  menu(e: MouseEvent): void;
  back(): void;
  openDir(path: string): void;
  loadCover: CoverLoader;
}
let host: HeaderHost;

const hero = $<HTMLElement>("lib-hero");
const artSlot = $<HTMLDivElement>("lib-hero-art");
const kindEl = $<HTMLSpanElement>("lib-hero-kind");
const nameEl = $<HTMLHeadingElement>("lib-hero-name");
const crumbsEl = $<HTMLElement>("lib-crumbs");
const statsEl = $<HTMLSpanElement>("lib-summary");
const btnPlay = $<HTMLButtonElement>("btn-hero-play");
const btnShuffle = $<HTMLButtonElement>("btn-hero-shuffle");
const btnMore = $<HTMLButtonElement>("btn-hero-more");

let shownArt = "";

export function renderHeader(place: HeaderPlace) {
  hero.classList.toggle("is-plain", place.art === null);
  const art = JSON.stringify([place.key, place.art]);
  if (art !== shownArt) {
    shownArt = art;
    artSlot.replaceChildren(...(place.art ? [createArt(place.art.kind, place.art.paths, host.loadCover, place.art.file, place.art.color)] : []));
  }
  kindEl.textContent = place.art?.label ?? "";
  nameEl.textContent = place.name;
  statsEl.textContent = place.stats;
  btnPlay.disabled = btnShuffle.disabled = !place.canPlay;
  crumbsEl.replaceChildren(...place.crumbs.flatMap(({ name, path }) => {
    const crumb = document.createElement("button");
    crumb.type = "button";
    crumb.className = "lib-crumb";
    crumb.textContent = name;
    crumb.addEventListener("click", () => host.openDir(path));
    const sep = document.createElement("span");
    sep.className = "lib-crumb-sep";
    sep.textContent = "/";
    return [crumb, sep];
  }));
}

export function bindHeader(headerHost: HeaderHost) {
  host = headerHost;
  btnPlay.innerHTML = `${PLAY_ICON}<span>Play</span>`;
  btnShuffle.innerHTML = `${SHUFFLE_ICON}<span>Shuffle</span>`;
  btnMore.innerHTML = MORE_ICON;
  btnPlay.addEventListener("click", () => host.play(false));
  btnShuffle.addEventListener("click", () => host.play(true));
  btnMore.addEventListener("click", (e) => { e.stopPropagation(); host.menu(e); });
  artSlot.addEventListener("contextmenu", (e) => host.menu(e));
  $<HTMLButtonElement>("btn-lib-back").addEventListener("click", () => host.back());
}
