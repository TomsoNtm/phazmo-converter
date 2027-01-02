/** Right-click menus in the look of Phazmo, and what stands in place of the menu of the browser. */
import { colorWell } from "./colorWell";
import { $ } from "./dom";

export interface MenuItem {
  label: string;
  run: () => void;
  danger?: boolean;
  /** Takes something away that can be put back, for example from a playlist: amber, where `danger` is red. */
  warn?: boolean;
  /** A second, quiet line that says what happens, for example to the file. */
  hint?: string;
  disabled?: boolean;
  /** Shows a check mark. */
  isOn?: boolean;
}
/** A small quiet label over the entries of one kind. */
export interface MenuHeading { heading: string }
/** An item that opens more of them at its side. It has no action of its own, and there is only one level. */
export interface MenuBranch {
  label: string;
  submenu: (MenuItem | MenuHeading | MenuSeparator)[];
  disabled?: boolean;
}
export interface MenuSeparator { sep: true }
/** A row of color dots under a label, with one for any other color at its end. */
export interface MenuColors {
  label: string;
  colors: { name: string; value: string }[];
  current: string;
  /** Shows a color while it is still being chosen; `pick` saves it. */
  preview: (color: string) => void;
  pick: (color: string) => void;
}
/** Small icons under a label. */
export interface MenuIcons {
  label: string;
  icons: { name: string; svg: string }[];
  current: string;
  pick: (name: string) => void;
}
export type MenuEntry = MenuItem | MenuBranch | MenuHeading | MenuColors | MenuIcons | MenuSeparator;

const menu = $<HTMLDivElement>("lib-ctx-menu");
/** Beside the menu and not in it, because the menu scrolls and would cut it off. */
const sub = document.createElement("div");
sub.className = "dm-select-menu lib-ctx-menu lib-ctx-sub hidden";
sub.setAttribute("role", "menu");
menu.after(sub);
const EDGE_PX = 8;
/** The mouse only passes over an item on its way. */
const OPEN_MS = 90;
/** The way to the submenu may lead over the items below. */
const CLOSE_MS = 260;
let request = 0;
/** The color window of the system takes the focus, and the menu has to wait for it. */
let isPickingColor = false;
/** Saves a color that the menu closes on before its color window has. */
let commitColor = () => {};

export const isMenuOpen = () => !menu.classList.contains("hidden");

/** The item whose submenu is open. */
let branch: HTMLButtonElement | null = null;
let branchTimer: ReturnType<typeof setTimeout> | undefined;
/** Chosen with the arrow keys. Not the focus, which stays in the text field that the menu is for. */
let marked: HTMLButtonElement | null = null;
/** Opens the submenu of an item. */
const openers = new WeakMap<HTMLElement, () => void>();

function mark(el: HTMLButtonElement | null) {
  marked?.classList.remove("is-marked");
  marked = el;
  marked?.classList.add("is-marked");
  marked?.scrollIntoView({ block: "nearest" });
}

function closeSubmenu() {
  clearTimeout(branchTimer);
  if (!branch) return;
  branch.classList.remove("is-open");
  branch.setAttribute("aria-expanded", "false");
  branch = null;
  sub.classList.add("hidden");
  sub.replaceChildren();
}

export function closeMenu() {
  request++;
  closeSubmenu();
  mark(null);
  isPickingColor = false;
  commitColor();
  commitColor = () => {};
  menu.classList.add("hidden");
  menu.replaceChildren();
}

/** For a menu that has to read something first: closes the old one. The answer goes to `openMenu`, which skips it when it came too late. */
export function requestMenu(): number {
  closeMenu();
  return request;
}

function createItem(item: MenuItem): HTMLButtonElement {
  const b = document.createElement("button");
  b.type = "button";
  b.className = `dm-select-opt${item.danger ? " danger" : ""}${item.warn ? " warn" : ""}${item.isOn ? " is-selected" : ""}`;
  b.setAttribute("role", "menuitem");
  b.disabled = item.disabled === true;
  const label = document.createElement("span");
  label.textContent = item.label;
  const check = document.createElement("span");
  check.className = "dm-select-check";
  check.textContent = "✓";
  if (item.hint) {
    const text = document.createElement("span");
    text.className = "ctx-text";
    const hint = document.createElement("span");
    hint.className = "ctx-hint";
    hint.textContent = item.hint;
    text.append(label, hint);
    b.append(text, check);
  } else b.append(label, check);
  // The item may open another menu, so this one is closed before
  b.addEventListener("click", (e) => { e.stopPropagation(); closeMenu(); item.run(); });
  return b;
}

function createBranch({ label, submenu, disabled }: MenuBranch): HTMLButtonElement {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "dm-select-opt";
  b.setAttribute("role", "menuitem");
  b.setAttribute("aria-haspopup", "menu");
  b.setAttribute("aria-expanded", "false");
  b.disabled = disabled === true || submenu.length === 0;
  const name = document.createElement("span");
  name.textContent = label;
  const arrow = document.createElement("span");
  arrow.className = "ctx-arrow";
  arrow.setAttribute("aria-hidden", "true");
  arrow.textContent = "›";
  b.append(name, arrow);
  const open = () => {
    clearTimeout(branchTimer);
    if (branch === b) return;
    closeSubmenu();
    branch = b;
    b.classList.add("is-open");
    b.setAttribute("aria-expanded", "true");
    sub.setAttribute("aria-label", label);
    sub.replaceChildren(...submenu.map(createEntry));
    sub.classList.remove("hidden");
    const own = menu.getBoundingClientRect();
    // The first item of the submenu stands level with this one
    const padding = sub.firstElementChild ? (sub.firstElementChild as HTMLElement).offsetTop : 0;
    placeInWindow(sub, submenuLeft(own.left, own.right, sub.offsetWidth, innerWidth), b.getBoundingClientRect().top - padding);
  };
  openers.set(b, open);
  b.addEventListener("click", (e) => { e.stopPropagation(); open(); });
  return b;
}

function createEntry(entry: MenuEntry): HTMLElement {
  if ("colors" in entry) return createColors(entry);
  if ("icons" in entry) return createIcons(entry);
  if ("submenu" in entry) return createBranch(entry);
  const isHeading = "heading" in entry;
  if (!isHeading && !("sep" in entry)) return createItem(entry);
  const el = document.createElement("div");
  el.className = isHeading ? "lib-ctx-head" : "lib-ctx-sep";
  if (isHeading) el.textContent = entry.heading;
  return el;
}

/** A click beside its buttons leaves the menu open. */
function createGroup(label: string, content: HTMLElement): HTMLElement {
  const row = document.createElement("div");
  row.className = "ctx-colors";
  row.setAttribute("role", "group");
  row.setAttribute("aria-label", label);
  const name = document.createElement("span");
  name.textContent = label;
  row.append(name, content);
  row.addEventListener("click", (e) => e.stopPropagation());
  return row;
}

/** Marks the chosen one of a row of colors or icons, which stays open to try another. */
function check(buttons: HTMLElement[], chosen: HTMLElement | null) {
  for (const b of buttons) {
    b.setAttribute("aria-checked", String(b === chosen));
    b.classList.toggle("is-active", b === chosen);
  }
}

function createIcons({ label, icons, current, pick }: MenuIcons): HTMLElement {
  const box = document.createElement("div");
  box.className = "ctx-icons";
  const buttons = icons.map(({ name, svg }) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "ctx-icon";
    b.innerHTML = svg;
    b.setAttribute("role", "menuitemradio");
    b.setAttribute("aria-label", name);
    b.setAttribute("aria-checked", String(name === current));
    b.classList.toggle("is-active", name === current);
    b.addEventListener("click", (e) => { e.stopPropagation(); check(buttons, b); pick(name); });
    return b;
  });
  box.append(...buttons);
  return createGroup(label, box);
}

function createColors({ label, colors, current, preview, pick }: MenuColors): HTMLElement {
  const dots = document.createElement("div");
  dots.className = "ctx-dots";
  const buttons = colors.map((color) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "ctx-dot";
    b.style.color = color.value;
    b.setAttribute("role", "menuitemradio");
    b.setAttribute("aria-label", color.name);
    b.setAttribute("aria-checked", String(color.value === current));
    b.classList.toggle("is-active", color.value === current);
    b.addEventListener("click", (e) => {
      e.stopPropagation();
      // A color still waiting in the color window must not be saved over this one later
      commitColor = () => {};
      isPickingColor = false;
      well.show(color.value, false);
      check(buttons, b);
      pick(color.value);
    });
    return b;
  });
  dots.append(...buttons);
  const isCustom = !colors.some(({ value }) => value === current);
  const well = colorWell("Custom color", current, {
    onOpen: () => { isPickingColor = true; },
    onPreview: (color) => {
      check(buttons, null);
      well.show(color, true);
      preview(color);
    },
    onCommit: (color) => { closeMenu(); pick(color); },
  });
  commitColor = well.commit;
  well.show(current, isCustom);
  dots.append(well.el);
  return createGroup(label, dots);
}

/** Shows the menu at the mouse, inside of the window. */
export function openMenu(at: { clientX: number; clientY: number }, entries: MenuEntry[], asked = requestMenu()) {
  if (asked !== request) return;
  menu.replaceChildren(...entries.map(createEntry));
  menu.classList.remove("hidden");
  placeInWindow(menu, at.clientX, at.clientY);
}

/** Submenus overlap their menu a little, so the mouse does not cross a gap. */
const OVERLAP_PX = 3;
/** To the right of the menu; to the left when only there is enough room. */
export function submenuLeft(menuLeft: number, menuRight: number, width: number, room: number): number {
  const right = menuRight - OVERLAP_PX;
  const left = menuLeft - width + OVERLAP_PX;
  return right + width + EDGE_PX > room && left >= EDGE_PX ? left : right;
}

/** The mouse opens a submenu when it rests on its item, and closes it over another one. */
function bindSubmenu() {
  // Only a real move: the browser also tells of a menu that opened under a resting mouse
  for (const el of [menu, sub]) el.addEventListener("mousemove", (e) => { if (e.movementX !== 0 || e.movementY !== 0) mark(null); });
  menu.addEventListener("mouseover", (e) => {
    const item = (e.target as Element).closest<HTMLButtonElement>(".dm-select-opt");
    clearTimeout(branchTimer);
    if (!item || item === branch) return;
    const open = item.disabled ? undefined : openers.get(item);
    if (open) branchTimer = setTimeout(open, branch ? CLOSE_MS : OPEN_MS);
    else if (branch) branchTimer = setTimeout(closeSubmenu, CLOSE_MS);
  });
  sub.addEventListener("mouseover", () => clearTimeout(branchTimer));
  menu.addEventListener("scroll", closeSubmenu);
}

const itemsOf = (box: HTMLElement) => [...box.querySelectorAll<HTMLButtonElement>(".dm-select-opt")].filter((b) => !b.disabled);

/** The arrow keys walk through the open menu. True when the key was for it. */
export function handleMenuKey(e: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey">): boolean {
  if (!isMenuOpen() || isPickingColor || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return false;
  // The menu may have the focus from the Tab key
  const focused = document.activeElement as HTMLElement | null;
  const now = marked ?? (focused && (menu.contains(focused) || sub.contains(focused)) ? focused as HTMLButtonElement : null);
  const isInSub = now !== null && sub.contains(now);
  const items = itemsOf(isInSub ? sub : menu);
  const at = now ? items.indexOf(now) : -1;
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    const next = e.key === "ArrowDown" ? at + 1 : at < 0 ? -1 : at - 1;
    if (!isInSub) closeSubmenu();
    mark(items.at(next % items.length) ?? null);
  } else if (e.key === "ArrowRight") {
    // Without a mark it goes into the submenu that the mouse has opened
    const parent = now ?? branch;
    const open = parent && openers.get(parent);
    if (open) {
      open();
      mark(itemsOf(sub)[0] ?? null);
    }
  } else if (e.key === "ArrowLeft") {
    const parent = branch;
    closeSubmenu();
    if (parent) mark(parent);
  } else if (e.key === "Enter" && marked) {
    if (openers.has(marked)) return handleMenuKey({ ...PLAIN_KEY, key: "ArrowRight" });
    marked.click();
  } else return false;
  return true;
}
const PLAIN_KEY = { ctrlKey: false, metaKey: false, altKey: false, shiftKey: false };

export function placeInWindow(el: HTMLElement, x: number, y: number) {
  const fit = (pos: number, size: number, room: number) => Math.max(EDGE_PX, Math.min(room - size - EDGE_PX, pos));
  el.style.left = `${fit(x, el.offsetWidth, innerWidth)}px`;
  el.style.top = `${fit(y, el.offsetHeight, innerHeight)}px`;
}

type TextBox = HTMLInputElement | HTMLTextAreaElement;
const NO_TEXT = ["checkbox", "radio", "range", "button", "submit", "file", "color"];
export const textBoxOf = (target: EventTarget | null): TextBox | null =>
  target instanceof HTMLTextAreaElement || (target instanceof HTMLInputElement && !NO_TEXT.includes(target.type)) ? target : null;

/** The clipboard is read only here, after a click on Paste. */
async function pasteInto(box: TextBox, onDenied: () => void) {
  let text = "";
  try {
    text = await navigator.clipboard.readText();
  } catch {
    onDenied();
    return;
  }
  box.focus();
  // The link field has its own way to take a paste
  const data = new DataTransfer();
  data.setData("text/plain", text);
  const paste = new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true });
  if (text && box.dispatchEvent(paste)) document.execCommand("insertText", false, text);
}

function editEntries(box: TextBox, onDenied: () => void): MenuEntry[] {
  // Number fields do not tell their selection
  const hasSelection = box.selectionStart === null || box.selectionStart !== box.selectionEnd;
  const canCopy = hasSelection && box.type !== "password" && box.value !== "";
  const isFixed = box.readOnly || box.disabled;
  const command = (name: string) => () => { box.focus(); document.execCommand(name); };
  return [
    { label: "Cut", disabled: !canCopy || isFixed, run: command("cut") },
    { label: "Copy", disabled: !canCopy, run: command("copy") },
    { label: "Paste", disabled: isFixed, run: () => { pasteInto(box, onDenied); } },
    { sep: true },
    { label: "Select All", disabled: box.value === "", run: () => { box.focus(); box.select(); } },
  ];
}

/** `onDenied`: Windows did not let the page read the clipboard. */
export function bindContextMenus(onDenied: () => void) {
  // A click on the menu must not take the focus and the selection from the text field
  for (const el of [menu, sub]) {
    el.addEventListener("mousedown", (e) => e.preventDefault());
    el.addEventListener("contextmenu", (e) => { e.preventDefault(); e.stopPropagation(); });
  }
  bindSubmenu();
  // Capture phase: the arrows would also skip the song and change the volume
  window.addEventListener("keydown", (e) => {
    if (!handleMenuKey(e)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
  }, true);
  document.addEventListener("click", closeMenu);
  window.addEventListener("resize", closeMenu);
  window.addEventListener("blur", () => { if (!isPickingColor) closeMenu(); });
  // Last in the bubble phase: whoever has a menu of its own has already taken the event
  window.addEventListener("contextmenu", (e) => {
    if (e.defaultPrevented) return;
    e.preventDefault();
    const box = textBoxOf(e.target);
    const isTextSelected = !box && String(getSelection()) !== "";
    if (box) openMenu(e, editEntries(box, onDenied));
    else if (isTextSelected) openMenu(e, [{ label: "Copy", run: () => { document.execCommand("copy"); } }]);
    else closeMenu();
  });
}
