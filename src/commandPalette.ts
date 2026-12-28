/** Command palette (Ctrl+K): a filtered list of commands and Library tracks. */
import { $ } from "./dom";

export interface PaletteCommand { label: string; sub: string; kbd?: string; run: () => void }

const modal = $<HTMLDivElement>("cmd-modal");
const input = $<HTMLInputElement>("cmd-input");
const list = $<HTMLDivElement>("cmd-list");
let commandsFor: (text: string) => PaletteCommand[];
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

function render() {
  const text = input.value.trim().toLowerCase();
  items = commandsFor(text)
    .filter((c) => !text || c.label.toLowerCase().includes(text) || c.sub.toLowerCase().includes(text))
    .map((command, i) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "cmd-item";
      const label = document.createElement("span");
      label.textContent = command.label;
      const sub = document.createElement("span");
      sub.className = "cmd-item-sub";
      sub.textContent = command.sub;
      if (command.kbd) {
        const kbd = document.createElement("kbd");
        kbd.className = "cmd-kbd";
        kbd.textContent = command.kbd;
        sub.append(" ", kbd);
      }
      b.append(label, sub);
      b.addEventListener("mouseenter", () => setActive(i));
      b.addEventListener("click", () => { closeCommandPalette(); command.run(); });
      return b;
    });
  list.replaceChildren(...items);
  setActive(0, false);
}

export function toggleCommandPalette() {
  if (isCommandPaletteOpen()) { closeCommandPalette(); return; }
  input.value = "";
  render();
  modal.classList.remove("hidden");
  input.focus();
}

export function bindCommandPalette(commands: (text: string) => PaletteCommand[]) {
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
