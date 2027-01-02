/** Cards of the cover grid. The same few elements show the whole Library: a scroll moves them and changes what they show, and makes none. */
import { type CoverGate, type GridSize, hasSeenThumb, isSmallCover, rememberSeenThumb } from "./coverGrid";
import { HEART_FILLED_ICON, HEART_ICON, NOTE_ICON, PAUSE_ICON, PLAY_ICON } from "./icons";
import { hasNoThumb, rememberNoThumb, thumbUrl } from "./localAudio";
import type { LibraryTrack } from "./types";

interface CardHost {
  gate: CoverGate;
  play(item: LibraryTrack): void;
  menu(e: MouseEvent, item: LibraryTrack): void;
  drag(e: DragEvent, item: LibraryTrack): void;
  select(e: MouseEvent, item: LibraryTrack, checkbox: HTMLInputElement): void;
  like(item: LibraryTrack): void;
  /** A click on the card with Ctrl, Cmd or Shift marks it. Without this it plays, like any click. */
  modifiedClick?(e: MouseEvent, item: LibraryTrack, checkbox: HTMLInputElement): void;
}

interface CardLook {
  isDup: boolean;
  /** How the track fits in Harmonic Mix */
  note: string | null;
  isLiked: boolean;
  /** The tile is small enough for the picture of 128 px */
  isSmall?: boolean;
  /** The collection a track of a playlist comes from */
  collection?: string | null;
  /** Tells copies of one song apart in the list of duplicates: FLAC, MP3, M4A, STREAM */
  format?: string | null;
}

const make = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, html = ""): HTMLElementTagNameMap[K] => {
  const el = document.createElement(tag);
  el.className = className;
  el.innerHTML = html;
  return el;
};
const FADE_MS = 100;

/** Changed through `data`, a text keeps its node. */
const textIn = (el: HTMLElement) => el.appendChild(document.createTextNode(""));

export class CoverCard {
  readonly el = make("div", "lib-item lib-card is-off");
  item: LibraryTrack | null = null;
  private readonly img = make("img", "lib-art");
  private readonly meta = make("div", "lib-item-meta");
  private readonly titleRow = make("div", "lib-item-title");
  private readonly title = textIn(this.titleRow);
  private readonly dup = make("span", "lib-dup-tag is-off", "DUP");
  private readonly formatTag = make("span", "lib-dup-tag lib-format-tag is-off");
  private readonly format = textIn(this.formatTag);
  private readonly collectionTag = make("span", "track-col-tag is-off");
  private readonly collection = textIn(this.collectionTag);
  private readonly noteLine = make("span", "lib-mix-note is-off");
  private readonly note = textIn(this.noteLine);
  private readonly artist: Text;
  private readonly heart = make("button", "lib-heart heart-btn", HEART_ICON + HEART_FILLED_ICON);
  private readonly checkbox = make("input", "");
  private url = "";
  private fade: Animation | undefined;
  private look: CardLook | null = null;
  private isSelected = false;
  private isPlaying = false;
  private isRunning = false;
  private x = NaN;
  private y = NaN;

  constructor(private readonly gate: CoverGate) {
    const { el, img, meta, heart, checkbox } = this;
    const lead = make("div", "lib-lead");
    const label = make("label", "check-row lib-select-cb");
    checkbox.type = "checkbox";
    label.append(checkbox, make("span", "check-box"));
    lead.append(label);

    const art = make("div", "lib-art-wrap");
    Object.assign(img, { alt: "", draggable: false, decoding: "async" });
    img.addEventListener("load", () => this.showLoaded(true));
    img.addEventListener("error", () => {
      if (!this.isCurrent()) return;
      rememberNoThumb(this.url);
      el.classList.remove("art-loading");
      el.classList.add("no-cover");
    });
    art.append(
      img, make("div", "lib-art-placeholder", NOTE_ICON), make("div", "lib-eq-overlay", "<span></span><span></span><span></span>"),
      make("span", "lib-tile-play", PLAY_ICON + PAUSE_ICON),
    );

    this.titleRow.append(this.dup, this.formatTag);
    const sub = make("div", "lib-item-sub");
    const artistEl = make("span", "lib-sub-artist");
    this.artist = textIn(artistEl);
    sub.append(this.noteLine, artistEl, this.collectionTag);
    meta.append(this.titleRow, sub);
    heart.type = "button";
    el.append(lead, art, meta, heart);
    el.draggable = true;
  }

  show(item: LibraryTrack, look: CardLook) {
    const { isDup, note, isLiked, isSmall, collection = null, format = null } = look;
    const was = this.look;
    // A changed track comes as a new object, so the same one with the same look has nothing new to write
    if (this.item === item && was && was.isDup === isDup && was.note === note && was.isLiked === isLiked && was.isSmall === isSmall
      && (was.collection ?? null) === collection && (was.format ?? null) === format) return;
    this.look = look;
    if (this.item?.path !== item.path) {
      // The keyboard focus belongs to the song, not to the element
      if (this.el.contains(document.activeElement)) (document.activeElement as HTMLElement).blur();
      this.el.classList.remove("setting-row-flash");
    }
    this.item = item;
    this.title.data = item.title;
    this.artist.data = item.artist || item.ext.toUpperCase();
    this.note.data = note ?? "";
    this.noteLine.classList.toggle("is-off", note === null);
    this.dup.classList.toggle("is-off", !isDup);
    this.format.data = format ?? "";
    this.formatTag.classList.toggle("is-off", !format);
    this.collection.data = collection ?? "";
    this.collectionTag.classList.toggle("is-off", !collection);
    this.heart.classList.toggle("is-liked", isLiked);
    this.heart.setAttribute("aria-label", isLiked ? "Remove from Favorites" : "Add to Favorites");
    this.heart.setAttribute("aria-pressed", String(isLiked));
    this.el.classList.remove("is-off");

    const url = thumbUrl(item, isSmall);
    if (url === this.url) return;
    this.url = url;
    // Until the new cover is there, the empty background is better than the cover of another song
    this.gate.cancel(this.img);
    this.fade?.cancel();
    this.img.removeAttribute("src");
    const isMissing = hasNoThumb(url);
    this.el.classList.toggle("no-cover", isMissing);
    this.el.classList.toggle("art-loading", !isMissing && !hasSeenThumb(url));
    if (isMissing) return;
    this.gate.load(this.img, url);
    // The browser may have it ready, from another list for example
    if (this.img.complete && this.img.naturalWidth > 0) this.showLoaded(false);
  }

  /** Not a late event of the cover before. */
  private isCurrent = () => this.img.getAttribute("src") === this.url;

  private showLoaded(canFade: boolean) {
    if (!this.isCurrent()) return;
    rememberSeenThumb(this.url);
    if (!this.el.classList.contains("art-loading")) return;
    this.el.classList.remove("art-loading");
    // Not a CSS transition: that would fade the hover too. Without an end the fade goes to whatever the CSS says
    if (canFade) this.fade = this.img.animate([{ opacity: 0, offset: 0 }], { duration: FADE_MS, easing: "ease-out" });
  }

  showPlaying(isPlaying: boolean, isRunning: boolean) {
    if (this.isPlaying === isPlaying && this.isRunning === isRunning) return;
    this.isPlaying = isPlaying;
    this.isRunning = isRunning;
    this.el.classList.toggle("playing", isPlaying);
    this.el.classList.toggle("is-running", isRunning);
  }

  showSelected(isSelected: boolean) {
    if (this.isSelected === isSelected) return;
    this.isSelected = isSelected;
    this.el.classList.toggle("is-selected", isSelected);
    this.checkbox.checked = isSelected;
  }

  moveTo(x: number, y: number) {
    if (this.x === x && this.y === y) return;
    this.x = x;
    this.y = y;
    this.el.style.transform = `translate3d(${x}px, ${y}px, 0)`;
  }

  hide() {
    if (this.item === null) return;
    this.item = null;
    this.el.classList.add("is-off");
  }

  /** The part of the card that has its own click. */
  partOf(target: Element): "checkbox" | "heart" | null {
    if (this.heart.contains(target)) return "heart";
    return this.checkbox.parentElement!.contains(target) ? "checkbox" : null;
  }

  select(e: MouseEvent, host: CardHost) {
    host.select(e, this.item!, this.checkbox);
  }

  /** True when the click was taken as a mark. */
  modifiedClick(e: MouseEvent, host: CardHost): boolean {
    if (!host.modifiedClick || !(e.ctrlKey || e.metaKey || e.shiftKey)) return false;
    e.preventDefault();
    e.stopPropagation();
    host.modifiedClick(e, this.item!, this.checkbox);
    return true;
  }

  /** Height of the names under the cover, with their margin. */
  metaHeight = () => this.meta.offsetTop + this.meta.offsetHeight - this.img.parentElement!.offsetHeight;
}

/** The box in the list that holds the cards, as high as all of them would be. */
export class CardPool {
  readonly el = make("div", "lib-pool");
  private cards: CoverCard[] = [];
  private byEl = new WeakMap<Element, CoverCard>();
  private heads: HTMLElement[] = [];
  private shownHeads: { text: string; y: number }[] = [];
  /** The covers are small enough for the pictures of 128 px */
  isSmall = false;

  constructor(private readonly host: CardHost, private readonly makeHead: (text: string) => HTMLElement) {
    // One listener for all the cards
    const on = <E extends Event>(type: string, run: (e: E, item: LibraryTrack, card: CoverCard) => void) =>
      this.el.addEventListener(type, (e) => {
        const card = this.cardOf((e.target as Element).closest(".lib-card") ?? undefined);
        if (card?.item) run(e as E, card.item, card);
      });
    on<DragEvent>("dragstart", host.drag);
    on<MouseEvent>("contextmenu", host.menu);
    on<MouseEvent>("click", (e, item, card) => {
      const part = card.partOf(e.target as Element);
      if (part === "checkbox") return card.select(e, host);
      if (part === null) return card.modifiedClick(e, host) ? undefined : host.play(item);
      e.stopPropagation();
      host.like(item);
    });
  }

  /** Never during a scroll. */
  setSize(count: number, { tile, card }: GridSize, height: number) {
    this.isSmall = isSmallCover(tile, window.devicePixelRatio);
    while (this.cards.length < count) this.add();
    for (const extra of this.cards.splice(count)) extra.el.remove();
    this.el.style.height = `${height}px`;
    this.el.style.setProperty("--card-w", `${tile}px`);
    this.el.style.setProperty("--card-h", `${card}px`);
  }

  private add(): CoverCard {
    const card = new CoverCard(this.host.gate);
    this.cards.push(card);
    this.byEl.set(card.el, card);
    this.el.append(card.el);
    return card;
  }

  cardOf = (el: Element | undefined): CoverCard | undefined => el && this.byEl.get(el);

  /** The card of every path. A song that already has one keeps it; the others take those that are free now. */
  assign(paths: string[]): Map<string, CoverCard> {
    const wanted = new Set(paths);
    const found = new Map<string, CoverCard>();
    const free: CoverCard[] = [];
    for (const card of this.cards) {
      const path = card.item?.path;
      if (path !== undefined && wanted.has(path) && !found.has(path)) found.set(path, card);
      else free.push(card);
    }
    for (const path of wanted) if (!found.has(path)) found.set(path, free.pop() ?? this.add());
    free.forEach((card) => card.hide());
    return found;
  }

  /** Headings of duplicate groups. */
  showHeads(heads: { text: string; y: number }[]) {
    const was = this.shownHeads;
    if (heads.length === was.length && heads.every(({ text, y }, i) => text === was[i].text && y === was[i].y)) return;
    this.shownHeads = heads;
    while (this.heads.length < heads.length) {
      const head = this.makeHead("");
      this.heads.push(head);
      this.el.append(head);
    }
    this.heads.forEach((el, i) => {
      el.classList.toggle("is-off", i >= heads.length);
      if (i >= heads.length) return;
      el.firstElementChild!.textContent = heads[i].text;
      el.style.transform = `translate3d(0, ${heads[i].y}px, 0)`;
    });
  }

  metaHeight = () => Math.max(0, ...this.cards.filter((card) => card.item).map((card) => card.metaHeight()));
  headHeight = () => this.heads[0]?.offsetHeight ?? 0;
}
