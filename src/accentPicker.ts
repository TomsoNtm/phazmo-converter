/** Accent Color in Settings: the ready colors, any other one, and Reset accent. */
import { ACCENT_PRESETS, activeAccent, applyAccentColor, DEFAULT_ACCENT, loadAccentColor, resetAccentColor, saveAccentColor } from "./accentTheme";
import { colorWell } from "./colorWell";
import { $ } from "./dom";

/** The color stands still for this long: the canvases may follow it. */
const SETTLE_MS = 250;

/** `onSettled` draws the canvases again, which do not follow CSS variables. It does not run for the colors on the way. */
export function bindAccentPicker(onSettled: () => void) {
  const box = $<HTMLDivElement>("accent-colors");
  const btnReset = $<HTMLButtonElement>("btn-accent-reset");
  const root = document.documentElement;
  let settleTimer: number | undefined;
  const dots = ACCENT_PRESETS.map(({ name, value }) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "ctx-dot";
    b.style.color = value;
    b.setAttribute("role", "radio");
    b.setAttribute("aria-label", name);
    b.addEventListener("click", () => choose(saveAccentColor(value)));
    return b;
  });
  const well = colorWell("Custom accent color", loadAccentColor(), {
    onPreview: (color) => {
      // Otherwise every step starts the color transitions of the page again, and they repaint it on every frame
      root.classList.add("is-accent-live");
      show(color);
      window.clearTimeout(settleTimer);
      settleTimer = window.setTimeout(settle, SETTLE_MS);
    },
    onCommit: (color) => choose(saveAccentColor(color)),
  });
  /** A new accent restyles the whole page, so the same one is not set twice. */
  const show = (color: string) => {
    if (color !== activeAccent().primary) applyAccentColor(color);
    dots.forEach((b, i) => b.setAttribute("aria-checked", String(ACCENT_PRESETS[i].value === color)));
    well.show(color, !ACCENT_PRESETS.some(({ value }) => value === color));
    btnReset.classList.toggle("hidden", color === DEFAULT_ACCENT);
  };
  const settle = () => {
    window.clearTimeout(settleTimer);
    root.classList.remove("is-accent-live");
    onSettled();
  };
  const choose = (color: string) => {
    show(color);
    settle();
  };
  btnReset.addEventListener("click", () => choose(resetAccentColor()));
  box.append(...dots, well.el);
  show(loadAccentColor());
}
