/** The list behind the Keyboard Shortcuts command. */
import { $ } from "./dom";

const GROUPS: [string, [string[], string][]][] = [
  ["Anywhere", [
    [["Ctrl", "K"], "Command palette"],
    [["G", "D"], "Go to the Downloader (one key after the other)"],
    [["G", "L"], "Go to the Library"],
    [["G", "S"], "Go to Settings"],
    [["Ctrl", "J"], "Downloads"],
    [["Ctrl", "V"], "Analyze the link in the clipboard"],
    [["Space"], "Play or pause"],
    [["←", "→"], "Skip 2 s, with Shift 10 s"],
    [["Ctrl", "↑ ↓"], "Volume"],
    [["M"], "Mute"],
    [["F"], "Fullscreen in Listening Mode"],
    [["Q"], "Up Next"],
    [["Alt", "← →"], "Back and forward, like the side buttons of the mouse"],
    [["Backspace"], "Back; closes what is on top first"],
    [["?"], "Show this list"],
    [["Esc"], "Close the open window"],
  ]],
  ["Downloader", [
    [["Enter"], "Open the link, or search YouTube for a song name"],
    [["Ctrl", "Enter"], "Download or export what is on the deck; in the link field, open the link and download it at once"],
  ]],
  ["Trimming", [
    [["I"], "Set the start at the playhead"],
    [["O"], "Set the end at the playhead"],
    [["Alt", "← →"], "Move the edge by 10 ms, with Shift 100 ms (on the deck and in Quick Trim)"],
    [["L"], "Loop the selection (on the deck and in Quick Trim)"],
    [["S"], "Snap to beat on or off (Beat Tools)"],
    [["1–4"], "Set a hot cue or jump to it (Beat Tools)"],
    [["Shift", "1–4"], "Remove a hot cue, also with a right click on it"],
    [["Click"], "Move the playhead; Space plays from there"],
    [["Scroll"], "Zoom the waveform"],
    [["Shift", "Scroll"], "Move the zoomed view"],
    [["Double-click"], "Zoom out"],
  ]],
  ["Library", [
    [["Ctrl", "F"], "Search"],
    [["Ctrl", "A"], "Select all tracks of the list"],
    [["Shift", "Click"], "Select a range with the checkboxes"],
    [["Delete"], "Remove from the playlist; in a collection, delete the file"],
    [["Shift", "Delete"], "Delete the file to the Recycle Bin"],
    [["L"], "Lyrics beside the list"],
    [["Ctrl", "Enter"], "Edit Tags: save and open the next file"],
  ]],
];

const modal = $<HTMLDivElement>("shortcuts-modal");
const listEl = $<HTMLDivElement>("shortcuts-list");

export const isShortcutsOpen = () => !modal.classList.contains("hidden");
export const closeShortcuts = () => modal.classList.add("hidden");

export function openShortcuts() {
  if (listEl.childElementCount === 0) {
    for (const [name, rows] of GROUPS) {
      const head = document.createElement("div");
      head.className = "mono-label";
      head.textContent = name.toUpperCase();
      listEl.appendChild(head);
      for (const [keys, text] of rows) {
        const row = document.createElement("div");
        row.className = "shortcut-row";
        const label = document.createElement("span");
        label.textContent = text;
        const keysEl = document.createElement("span");
        keysEl.className = "shortcut-keys";
        keys.forEach((k) => {
          const kbd = document.createElement("kbd");
          kbd.className = "cmd-kbd";
          kbd.textContent = k;
          keysEl.appendChild(kbd);
        });
        row.append(label, keysEl);
        listEl.appendChild(row);
      }
    }
  }
  modal.classList.remove("hidden");
}

export function bindShortcuts() {
  $<HTMLButtonElement>("btn-shortcuts-close").addEventListener("click", closeShortcuts);
  modal.addEventListener("click", (e) => { if (e.target === modal) closeShortcuts(); });
}
