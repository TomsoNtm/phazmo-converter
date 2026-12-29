/** Command palette (Ctrl+K): a filtered list of commands and Library tracks. */
import { $ } from "./dom";
import { matchLabels, searchWords, type MatchRange } from "./textMatch";

export interface PaletteCommand {
  /** Heading the command stands under */
  group: string;
  label: string;
  sub?: string;
  kbd?: string;
  run: () => void;
}

const modal = $<HTMLDivElement>("cmd-modal");
const input = $<HTMLInputElement>("cmd-input");
const list = $<HTMLDivElement>("cmd-list");
let commandsFor: (words: string[]) => PaletteCommand[];
let items: HTMLButtonElement[] = [];
let active = 0;

export const isCommandPaletteOpen = () => !modal.classList.contains("hidden");
export const closeCommandPalette = () => modal.classList.add("hidden");

function setActive(index: number, scroll = true) {
  if (items.length === 0) return;
  active = (index + items.length) % items.length;
  items.forEach((b, i) => b.classList.toggle("active", i === active));
  if (scroll) items[active].scrollIntoView({ block: "nearest" });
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

function createItem(command: PaletteCommand, [inLabel, inSub]: MatchRange[][], index: number): HTMLButtonElement {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "cmd-item";
  b.append(highlighted("cmd-item-label", command.label, inLabel));
  const side = document.createElement("span");
  side.className = "cmd-item-sub";
  if (command.sub) side.append(highlighted("", command.sub, inSub));
  if (command.kbd) {
    const kbd = document.createElement("kbd");
    kbd.className = "cmd-kbd";
    kbd.textContent = command.kbd;
    side.append(" ", kbd);
  }
  b.append(side);
  b.addEventListener("mousemove", () => { if (active !== index) setActive(index, false); });
  b.addEventListener("click", () => { closeCommandPalette(); command.run(); });
  return b;
}

function render() {
  const words = searchWords(input.value);
  const groups = new Map<string, { command: PaletteCommand; ranges: MatchRange[][] }[]>();
  for (const command of commandsFor(words)) {
    const ranges = matchLabels([command.label, command.sub ?? "", command.group], words);
    if (ranges) groups.set(command.group, [...(groups.get(command.group) ?? []), { command, ranges }]);
  }
  items = [];
  const rows: HTMLElement[] = [];
  groups.forEach((found, group) => {
    const head = document.createElement("div");
    head.className = "cmd-group";
    head.textContent = group;
    rows.push(head);
    for (const { command, ranges } of found) {
      const item = createItem(command, ranges, items.length);
      items.push(item);
      rows.push(item);
    }
  });
  if (items.length === 0) {
    const empty = document.createElement("div");
    empty.className = "lib-empty";
    empty.textContent = `Nothing found for "${input.value.trim()}".`;
    rows.push(empty);
  }
  list.replaceChildren(...rows);
  list.scrollTop = 0;
  setActive(0, false);
}

export function toggleCommandPalette() {
  if (isCommandPaletteOpen()) { closeCommandPalette(); return; }
  input.value = "";
  render();
  modal.classList.remove("hidden");
  input.focus();
}

export function bindCommandPalette(commands: (words: string[]) => PaletteCommand[]) {
  commandsFor = commands;
  $<HTMLButtonElement>("btn-cmd-open").addEventListener("click", toggleCommandPalette);
  input.addEventListener("input", render);
  input.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown") setActive(active + 1);
    else if (e.key === "ArrowUp") setActive(active - 1);
    else if (e.key === "Enter" && items[active]) items[active].click();
    else return;
    e.preventDefault();
  });
  modal.addEventListener("click", (e) => { if (e.target === modal) closeCommandPalette(); });
}
