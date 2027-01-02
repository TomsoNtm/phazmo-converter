/** Command palette (Ctrl+K): a filtered list of commands and Library tracks. */
import { $ } from "./dom";
import { arrangePalette, type PaletteCommand, type PaletteRow } from "./paletteGroups";
import { searchWords, type MatchRange } from "./textMatch";

const modal = $<HTMLDivElement>("cmd-modal");
const input = $<HTMLInputElement>("cmd-input");
const list = $<HTMLDivElement>("cmd-list");
let commandsFor: (words: string[]) => PaletteCommand[];
let searchOnline: (text: string) => void;
let items: HTMLButtonElement[] = [];
let active = 0;
/** What had the focus when the palette opened; it gets it back when nothing was run. */
let previousFocus: HTMLElement | null = null;

export const isCommandPaletteOpen = () => !modal.classList.contains("hidden");
export function closeCommandPalette() {
  const hadFocus = modal.contains(document.activeElement);
  modal.classList.add("hidden");
  const back = previousFocus;
  previousFocus = null;
  // The focus has gone elsewhere meanwhile, and stays there
  if (!hadFocus) return;
  // A hidden field with the focus would still take the keys
  (document.activeElement as HTMLElement).blur();
  if (back?.isConnected) back.focus({ preventScroll: true });
}

function setActive(index: number, scroll = true) {
  if (items.length === 0) return;
  active = (index + items.length) % items.length;
  items.forEach((b, i) => b.classList.toggle("active", i === active));
  if (!scroll) return;
  // The heading of the first group stands over the first command
  if (active === 0) list.scrollTop = 0;
  else items[active].scrollIntoView({ block: "nearest" });
}

/** Text with the matched parts in <mark>. */
function highlighted(className: string, text: string, ranges: MatchRange[]): HTMLSpanElement {
  const el = document.createElement("span");
  el.className = className;
  let at = 0;
  for (const [start, end] of ranges) {
    const mark = document.createElement("mark");
    mark.textContent = text.slice(start, end);
    el.append(text.slice(at, start), mark);
    at = end;
  }
  el.append(text.slice(at));
  return el;
}

function createItem({ command, inLabel, inSub }: PaletteRow, index: number): HTMLButtonElement {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "cmd-item";
  b.append(highlighted("cmd-item-label", command.label, inLabel));
  const side = document.createElement("span");
  side.className = "cmd-item-sub";
  if (command.sub) side.append(highlighted("", command.sub, inSub));
  if (command.kbd) {
    side.append(...command.kbd.split(" ").map((key) => {
      const kbd = document.createElement("kbd");
      kbd.className = "cmd-kbd";
      kbd.textContent = key;
      return kbd;
    }));
  }
  b.append(side);
  // The browser repeats the last move when the arrows scroll the list under a resting mouse
  b.addEventListener("mousemove", (e) => { if (active !== index && (e.movementX !== 0 || e.movementY !== 0)) setActive(index, false); });
  b.addEventListener("focus", () => setActive(index, false)); // with Tab
  // The command decides where the focus goes
  b.addEventListener("click", () => { previousFocus = null; closeCommandPalette(); command.run(); });
  return b;
}

function render() {
  const words = searchWords(input.value);
  const { groups, offersOnline } = arrangePalette(commandsFor(words), words);
  items = [];
  const rows: HTMLElement[] = [];
  const addItem = (row: PaletteRow) => {
    const item = createItem(row, items.length);
    items.push(item);
    rows.push(item);
    return item;
  };
  for (const group of groups) {
    const head = document.createElement("div");
    head.className = "cmd-group";
    head.textContent = group.name;
    rows.push(head);
    group.rows.forEach(addItem);
  }
  if (offersOnline) {
    const text = input.value.trim();
    addItem({ command: { group: "Actions", label: `Search “${text}” online`, run: () => searchOnline(text) }, inLabel: [], inSub: [] }).classList.add("cmd-online");
  }
  list.replaceChildren(...rows);
  list.scrollTop = 0;
  setActive(0, false);
}

export function toggleCommandPalette() {
  if (isCommandPaletteOpen()) { closeCommandPalette(); return; }
  input.value = "";
  render();
  previousFocus = document.activeElement as HTMLElement | null;
  modal.classList.remove("hidden");
  input.focus();
}

/** `onSearchOnline` gets the typed text when the Library has no such song. */
export function bindCommandPalette(commands: (words: string[]) => PaletteCommand[], onSearchOnline: (text: string) => void) {
  commandsFor = commands;
  searchOnline = onSearchOnline;
  $<HTMLButtonElement>("btn-cmd-open").addEventListener("click", toggleCommandPalette);
  input.addEventListener("input", render);
  // On the whole window: Tab moves the focus from the field to a command
  modal.addEventListener("keydown", (e) => {
    if (e.isComposing || e.altKey) return;
    if (e.key === "Tab") {
      // The focus stays in the palette: from the field through the commands and back
      const stops: HTMLElement[] = [input, ...items];
      const at = stops.indexOf(document.activeElement as HTMLElement);
      stops[at < 0 ? 0 : (at + (e.shiftKey ? -1 : 1) + stops.length) % stops.length].focus();
    } else if (e.key === "ArrowDown") setActive(active + 1);
    else if (e.key === "ArrowUp") setActive(active - 1);
    else if (e.key === "Enter" && items[active]) { if (!e.repeat) items[active].click(); }
    else return;
    e.preventDefault();
    e.stopPropagation(); // the palette is closed by now, and the key must not mean anything under it
  });
  // A click beside a command keeps the focus in the field
  modal.addEventListener("mousedown", (e) => { if (e.target !== input) e.preventDefault(); });
  modal.addEventListener("click", (e) => { if (e.target === modal) closeCommandPalette(); });
}
