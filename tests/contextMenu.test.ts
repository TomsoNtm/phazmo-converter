import test from "node:test";
import assert from "node:assert/strict";
import { loadModule } from "./bundle.ts";
import type { MenuEntry } from "../src/contextMenu.ts";

type Handler = (e: Record<string, unknown>) => void;
/** As much of an element as a menu uses. */
class FakeElement {
  children: FakeElement[] = [];
  parent: FakeElement | null = null;
  attributes = new Map<string, string>();
  listeners = new Map<string, Handler[]>();
  style: Record<string, string> = {};
  names = new Set<string>();
  text = "";
  disabled = false;
  offsetTop = 0;
  offsetWidth = 150;
  offsetHeight = 100;
  rect = { left: 100, right: 250, top: 40 };
  classList = {
    add: (name: string) => { this.names.add(name); },
    remove: (name: string) => { this.names.delete(name); },
    contains: (name: string) => this.names.has(name),
    toggle: (name: string, on: boolean) => { if (on) this.names.add(name); else this.names.delete(name); },
  };
  set className(value: string) { this.names = new Set(value.split(" ")); }
  set textContent(value: string) { this.text = value; }
  get textContent(): string { return this.text + this.children.map((c) => c.textContent).join(""); }
  get firstElementChild() { return this.children[0] ?? null; }
  after(el: FakeElement) { page.push(el); }
  append(...els: FakeElement[]) { for (const el of els) { el.parent = this; this.children.push(el); } }
  replaceChildren(...els: FakeElement[]) { this.children = []; this.append(...els); }
  contains(el: FakeElement | null): boolean { return el === this || this.children.some((c) => c.contains(el)); }
  querySelectorAll() { return this.children.filter((c) => c.names.has("dm-select-opt")); }
  closest() { return this.names.has("dm-select-opt") ? this : null; }
  getBoundingClientRect() { return this.rect; }
  scrollIntoView() {}
  setAttribute(name: string, value: string) { this.attributes.set(name, value); }
  addEventListener(type: string, run: Handler) { this.listeners.set(type, [...(this.listeners.get(type) ?? []), run]); }
  fire(type: string, target: FakeElement = this) { this.listeners.get(type)?.forEach((run) => run({ target, stopPropagation() {}, preventDefault() {}, movementX: 1, movementY: 0 })); }
  click() { this.fire("click"); }
}
const page: FakeElement[] = [];
const menu = new FakeElement();
menu.className = "hidden";
const document = { getElementById: () => menu, createElement: () => new FakeElement(), activeElement: null, addEventListener() {} };
const { bindContextMenus, closeMenu, handleMenuKey, isMenuOpen, openMenu, submenuLeft } =
  await loadModule<typeof import("../src/contextMenu.ts")>("src/contextMenu.ts", () => null, { document, innerWidth: 1000, innerHeight: 700 });
const sub = page[0];
bindContextMenus(() => {});

const press = (key: string, more = {}) => handleMenuKey({ key, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...more });
const marked = () => [...menu.children, ...sub.children].filter((el) => el.names.has("is-marked")).map((el) => el.children[0].text);
const isSubOpen = () => !sub.names.has("hidden");

let ran: string[] = [];
const item = (label: string) => ({ label, run: () => { ran.push(label); } });
function show(entries: MenuEntry[] = [
  item("Play"),
  { heading: "Edit" },
  { label: "Audio Tools", submenu: [item("Trim"), { sep: true }, { ...item("Analyze"), disabled: true }, item("Spectrum")] },
  { sep: true },
  item("Delete"),
]) {
  ran = [];
  openMenu({ clientX: 100, clientY: 40 }, entries);
}

test("a submenu opens with a click, runs its item and closes with the menu", () => {
  show();
  const branch = menu.children[2];
  assert.ok(!isSubOpen());
  assert.equal(branch.attributes.get("aria-haspopup"), "menu");
  assert.equal(branch.textContent, "Audio Tools›");
  branch.click();
  assert.deepEqual([isSubOpen(), isMenuOpen(), branch.attributes.get("aria-expanded")], [true, true, "true"]);
  assert.deepEqual([sub.style.left, sub.style.top], ["247px", "40px"]);
  sub.children[0].click();
  assert.deepEqual([ran, isSubOpen(), isMenuOpen()], [["Trim"], false, false]);
});

test("the mouse opens a submenu after a moment and closes it over another item", async () => {
  const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
  show();
  const [play, , branch] = menu.children;
  menu.fire("mouseover", branch);
  assert.ok(!isSubOpen(), "the mouse may only pass by");
  await wait(150);
  assert.ok(isSubOpen());
  menu.fire("mouseover", play);
  sub.fire("mouseover");
  await wait(320);
  assert.ok(isSubOpen(), "the mouse went over another item on its way");
  menu.fire("mouseover", play);
  await wait(320);
  assert.ok(!isSubOpen());
  menu.fire("mouseover", branch);
  closeMenu();
  await wait(150);
  assert.ok(!isSubOpen(), "the menu has gone");
});

test("the arrow keys walk through the menu and into a submenu", () => {
  show();
  press("ArrowDown");
  press("ArrowDown");
  assert.deepEqual(marked(), ["Audio Tools"], "headings are skipped");
  press("ArrowRight");
  assert.deepEqual([isSubOpen(), marked()], [true, ["Trim"]]);
  press("ArrowDown");
  assert.deepEqual(marked(), ["Spectrum"], "disabled items are skipped");
  press("ArrowDown");
  assert.deepEqual(marked(), ["Trim"]);
  press("ArrowLeft");
  assert.deepEqual([isSubOpen(), marked()], [false, ["Audio Tools"]]);
  press("Enter");
  assert.deepEqual([isSubOpen(), marked()], [true, ["Trim"]]);
  press("Enter");
  assert.deepEqual([ran, isMenuOpen()], [["Trim"], false]);
  show();
  press("ArrowUp");
  assert.deepEqual(marked(), ["Delete"]);
  press("ArrowRight");
  assert.ok(!isSubOpen());
  closeMenu();
});

test("other keys stay with the app", () => {
  assert.equal(press("ArrowDown"), false, "no menu is open");
  show();
  assert.equal(press("ArrowLeft", { altKey: true }), false);
  assert.equal(press(" "), false);
  assert.equal(press("Enter"), false, "nothing is chosen");
  closeMenu();
});

test("an empty or disabled submenu does not open", () => {
  show([{ label: "Empty", submenu: [] }, { label: "Off", submenu: [item("x")], disabled: true }]);
  assert.deepEqual(menu.children.map((b) => b.disabled), [true, true]);
  closeMenu();
});

test("a submenu goes to the side with room", () => {
  assert.equal(submenuLeft(100, 250, 150, 1000), 247);
  assert.equal(submenuLeft(700, 850, 150, 1000), 553);
  assert.equal(submenuLeft(60, 210, 180, 300), 207, "no room at all: placeInWindow moves it");
});

test("a mild removal, and a deletion that says what happens to the file", () => {
  show([
    { label: "Remove from Playlist", warn: true, run: () => {} },
    { sep: true },
    { label: "Delete File from Disk", danger: true, hint: "Moves it to the Recycle Bin", run: () => {} },
  ]);
  const [remove, , erase] = menu.children;
  assert.equal(remove.names.has("warn"), true);
  assert.equal(remove.names.has("danger"), false);
  assert.equal(erase.names.has("warn"), false);
  assert.deepEqual(erase.children[0].children.map((c) => c.textContent), ["Delete File from Disk", "Moves it to the Recycle Bin"]);
  closeMenu();
});

test("a color or an icon is picked without closing the menu", () => {
  const picked: string[] = [];
  show([
    { label: "Color", colors: [{ name: "Red", value: "#ff0000" }, { name: "Blue", value: "#0000ff" }], current: "#ff0000", preview: () => {}, pick: (c) => picked.push(c) },
    { label: "Icon", icons: [{ name: "disc", svg: "" }, { name: "star", svg: "" }], current: "disc", pick: (n) => picked.push(n) },
  ]);
  const [dots, icons] = menu.children.map((group) => group.children[1].children);
  const checked = (buttons: FakeElement[]) => buttons.slice(0, 2).map((b) => b.attributes.get("aria-checked"));
  dots[1].click();
  icons[1].click();
  dots[0].click();
  assert.deepEqual(picked, ["#0000ff", "star", "#ff0000"]);
  assert.ok(isMenuOpen());
  assert.deepEqual([checked(dots), checked(icons)], [["true", "false"], ["false", "true"]]);
  assert.deepEqual([dots[0].names.has("is-active"), dots[1].names.has("is-active")], [true, false]);
  closeMenu();
});
