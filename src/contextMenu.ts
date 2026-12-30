/** Right-click menus in the look of Phazmo, and what stands in place of the menu of the browser. */
import { $ } from "./dom";

export interface MenuItem {
  label: string;
  run: () => void;
  danger?: boolean;
  disabled?: boolean;
  /** Shows a check mark. */
  isOn?: boolean;
}
/** A row of color dots under a label. */
export interface MenuColors {
  label: string;
  colors: { name: string; value: string }[];
  current: string;
  pick: (color: string) => void;
}
export type MenuEntry = MenuItem | MenuColors | { sep: true };

const menu = $<HTMLDivElement>("lib-ctx-menu");
const EDGE_PX = 8;
let request = 0;

export const isMenuOpen = () => !menu.classList.contains("hidden");

export function closeMenu() {
  request++;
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
  b.className = `dm-select-opt${item.danger ? " danger" : ""}${item.isOn ? " is-selected" : ""}`;
  b.setAttribute("role", "menuitem");
  b.disabled = item.disabled === true;
  const label = document.createElement("span");
  label.textContent = item.label;
  const check = document.createElement("span");
  check.className = "dm-select-check";
  check.textContent = "✓";
  b.append(label, check);
  // The item may open another menu, so this one is closed before
  b.addEventListener("click", (e) => { e.stopPropagation(); closeMenu(); item.run(); });
  return b;
}

function createColors({ label, colors, current, pick }: MenuColors): HTMLElement {
  const row = document.createElement("div");
  row.className = "ctx-colors";
  row.setAttribute("role", "group");
  row.setAttribute("aria-label", label);
  const name = document.createElement("span");
  name.textContent = label;
  const dots = document.createElement("div");
  dots.className = "ctx-dots";
  dots.append(...colors.map((color) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "ctx-dot";
    b.style.color = color.value;
    b.setAttribute("role", "menuitemradio");
    b.setAttribute("aria-label", color.name);
    b.setAttribute("aria-checked", String(color.value === current));
    b.addEventListener("click", (e) => { e.stopPropagation(); closeMenu(); pick(color.value); });
    return b;
  }));
  row.append(name, dots);
  // A click beside the dots leaves the menu open
  row.addEventListener("click", (e) => e.stopPropagation());
  return row;
}

/** Shows the menu at the mouse, inside of the window. */
export function openMenu(at: { clientX: number; clientY: number }, entries: MenuEntry[], asked = requestMenu()) {
  if (asked !== request) return;
  menu.replaceChildren(...entries.map((entry) => {
    if ("colors" in entry) return createColors(entry);
    if (!("sep" in entry)) return createItem(entry);
    const sep = document.createElement("div");
    sep.className = "lib-ctx-sep";
    return sep;
  }));
  menu.classList.remove("hidden");
  placeInWindow(menu, at.clientX, at.clientY);
}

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
  menu.addEventListener("mousedown", (e) => e.preventDefault());
  menu.addEventListener("contextmenu", (e) => { e.preventDefault(); e.stopPropagation(); });
  document.addEventListener("click", closeMenu);
  window.addEventListener("resize", closeMenu);
  window.addEventListener("blur", closeMenu);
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
