import test from "node:test";
import assert from "node:assert/strict";
import { loadModule } from "./bundle.ts";
import type { LibraryTrack } from "../src/types.ts";

/** As much of an element as a card uses. */
class FakeElement {
  static all: FakeElement[] = [];
  classes = new Set<string>();
  attributes = new Map<string, string>();
  listeners = new Map<string, () => void>();
  style = {};
  complete = false;
  naturalWidth = 0;
  fades = 0;
  classList = {
    add: (name: string) => { this.classes.add(name); },
    remove: (name: string) => { this.classes.delete(name); },
    contains: (name: string) => this.classes.has(name),
    toggle: (name: string, on: boolean) => { if (on) this.classes.add(name); else this.classes.delete(name); },
  };
  readonly tag: string;
  constructor(tag: string) {
    this.tag = tag;
    FakeElement.all.push(this);
  }
  set className(names: string) { this.classes = new Set(names.split(" ")); }
  set src(url: string) { this.attributes.set("src", url); }
  getAttribute(name: string) { return this.attributes.get(name) ?? null; }
  setAttribute(name: string, value: string) { this.attributes.set(name, value); }
  removeAttribute(name: string) { this.attributes.delete(name); }
  addEventListener(type: string, run: () => void) { this.listeners.set(type, run); }
  append() {}
  appendChild<T>(child: T) { return child; }
  contains() { return false; }
  animate() { this.fades++; return { cancel() {} }; }
  fire(type: string) { this.listeners.get(type)!(); }
}

const { CoverCard } = await loadModule<typeof import("../src/coverCards.ts")>("src/coverCards.ts", () => null);
Object.assign(globalThis, { document: { createElement: (tag: string) => new FakeElement(tag), createTextNode: () => ({ data: "" }), activeElement: null } });

const look = { isDup: false, note: null, isLiked: false };
const song = (path: string) => ({ path, title: path, artist: "", ext: "mp3", sizeBytes: 1, modifiedMs: 1 }) as LibraryTrack;

function makeCard(load = (img: { src: string }, url: string) => { img.src = url; }) {
  FakeElement.all = [];
  const card = new CoverCard({ load, cancel() {} } as never);
  const el = card.el as unknown as FakeElement;
  const img = FakeElement.all.find(({ tag }) => tag === "img")!;
  const state = () => ["art-loading", "no-cover"].filter((name) => el.classes.has(name));
  return { card, img, state };
}

test("a cover fades in only the first time", () => {
  const { card, img, state } = makeCard();
  card.show(song("a"), look);
  assert.deepEqual(state(), ["art-loading"]);
  img.fire("load");
  assert.deepEqual([state(), img.fades], [[], 1]);

  card.show(song("b"), look);
  assert.deepEqual(state(), ["art-loading"]);
  card.show(song("a"), look);
  assert.deepEqual(state(), [], "seen before");
  img.fire("load");
  assert.equal(img.fades, 1);
});

test("a cover the browser has ready is shown at once", () => {
  const { card, img, state } = makeCard();
  Object.assign(img, { complete: true, naturalWidth: 256 });
  card.show(song("ready"), look);
  assert.deepEqual([state(), img.fades], [[], 0]);
});

test("the note is only for songs without a cover", () => {
  const { card, img, state } = makeCard();
  card.show(song("none"), look);
  assert.deepEqual(state(), ["art-loading"]);
  img.fire("error");
  assert.deepEqual(state(), ["no-cover"]);
  card.show(song("other"), look);
  assert.deepEqual(state(), ["art-loading"]);
  card.show(song("none"), look);
  assert.deepEqual(state(), ["no-cover"], "not asked for again");
});

test("events of the cover before say nothing about one that still waits", () => {
  const { card, img, state } = makeCard(() => {});
  card.show(song("waits"), look);
  img.fire("load");
  img.fire("error");
  assert.deepEqual(state(), ["art-loading"]);
});

test("a card that keeps its track and look writes nothing", () => {
  const { card } = makeCard();
  const el = card.el as unknown as FakeElement;
  const item = song("kept");
  card.show(item, look);
  card.showSelected(true);
  card.moveTo(10, 20);
  const checkbox = FakeElement.all.find(({ tag }) => tag === "input") as unknown as { checked: boolean };
  assert.deepEqual([el.classes.has("is-selected"), checkbox.checked, (el.style as { transform: string }).transform], [true, true, "translate3d(10px, 20px, 0)"]);

  let writes = 0;
  const { toggle, remove } = el.classList;
  el.classList.toggle = (name, on) => { writes++; toggle(name, on); };
  el.classList.remove = (name) => { writes++; remove(name); };
  el.style = new Proxy({}, { set: () => { writes++; return true; } });
  card.show(item, { ...look });
  card.showSelected(true);
  card.showPlaying(false, false);
  card.moveTo(10, 20);
  assert.equal(writes, 0);

  card.hide();
  assert.ok(!FakeElement.all.some(({ classes }) => classes.has("hidden")), "the :has(:not(.hidden)) rules would style the whole window again");
  assert.ok(el.classes.has("is-off"));
  card.show(item, look);
  assert.ok(!el.classes.has("is-off"), "comes back after it was hidden");
});

test("the collection and the format are shown only when given", () => {
  const { card } = makeCard();
  const tag = (name: string) => FakeElement.all.find(({ classes }) => classes.has(name))!;
  const item = song("tagged");
  card.show(item, look);
  const [collection, format] = [tag("track-col-tag"), tag("lib-format-tag")];
  assert.deepEqual([collection.classes.has("is-off"), format.classes.has("is-off")], [true, true]);
  card.show(item, { ...look, collection: "Techno", format: "FLAC" });
  assert.deepEqual([collection.classes.has("is-off"), format.classes.has("is-off")], [false, false]);
  card.show(item, look);
  assert.deepEqual([collection.classes.has("is-off"), format.classes.has("is-off")], [true, true]);
});

test("a click with Ctrl or Shift marks the card, when the list can do that", () => {
  const { card } = makeCard();
  card.show(song("marked"), look);
  const marked: string[] = [];
  const click = (more: Partial<MouseEvent>) => ({ ctrlKey: false, metaKey: false, shiftKey: false, preventDefault() {}, stopPropagation() {}, ...more }) as MouseEvent;
  const host = { modifiedClick: (_: MouseEvent, item: LibraryTrack) => { marked.push(item.path); } } as never;
  assert.equal(card.modifiedClick(click({}), host), false);
  for (const key of ["ctrlKey", "metaKey", "shiftKey"]) assert.equal(card.modifiedClick(click({ [key]: true }), host), true);
  assert.equal(card.modifiedClick(click({ ctrlKey: true }), {} as never), false, "without it the click plays");
  assert.deepEqual(marked, ["marked", "marked", "marked"]);
});
