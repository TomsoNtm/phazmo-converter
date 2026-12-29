/**
 * Small movements shared by the window. Windows' "no animations" setting is not asked on purpose, like for the ASCII art.
 * What only appears and goes away does it in styles.css.
 */
const EASE = "cubic-bezier(0.22, 1, 0.36, 1)";

/** Runs `change`; the parts of `box` that it moved glide from their old places. */
export function flip(box: HTMLElement, selector: string, change: () => void, ms: number) {
  const view = box.getBoundingClientRect();
  const isSeen = (r: DOMRect) => r.width > 0 && r.bottom > view.top && r.top < view.bottom;
  const before = new Map<HTMLElement, DOMRect>();
  for (const el of box.querySelectorAll<HTMLElement>(selector)) {
    const rect = el.getBoundingClientRect();
    if (isSeen(rect)) before.set(el, rect);
  }
  change();
  const moves: [HTMLElement, number, number][] = [];
  for (const [el, old] of before) {
    const now = el.getBoundingClientRect();
    const [x, y] = [old.left - now.left, old.top - now.top];
    if (el.isConnected && now.width > 0 && (Math.abs(x) >= 1 || Math.abs(y) >= 1)) moves.push([el, x, y]);
  }
  for (const [el, x, y] of moves) {
    el.animate([{ transform: `translate(${x}px, ${y}px)` }, { transform: "none" }], { duration: ms, easing: EASE });
  }
}

const CROSSFADE_MS = 120;
/** Runs `change`; the old look of the element fades out over the new one. Its parent has to be positioned. */
export function crossfade(el: HTMLElement, change: () => void) {
  if (!el.offsetWidth) return change();
  const old = el.cloneNode(true) as HTMLElement;
  for (const part of [old, ...old.querySelectorAll("[id]")]) part.removeAttribute("id");
  Object.assign(old.style, {
    position: "absolute", left: `${el.offsetLeft}px`, top: `${el.offsetTop}px`, width: `${el.offsetWidth}px`, height: `${el.offsetHeight}px`, pointerEvents: "none",
  });
  change();
  el.after(old);
  old.animate({ opacity: [1, 0] }, { duration: CROSSFADE_MS, fill: "forwards" }).onfinish = () => old.remove();
  // A picture stays opaque under the old one, or the bar would shine through both
  if (!(el instanceof HTMLImageElement)) el.animate({ opacity: [0, 1] }, { duration: CROSSFADE_MS });
}

const FLASH_MS = 1400;
/** Shows the user which row was meant. */
export function flashRow(el: HTMLElement) {
  el.classList.remove("setting-row-flash");
  void el.offsetWidth;
  el.classList.add("setting-row-flash");
  window.setTimeout(() => el.classList.remove("setting-row-flash"), FLASH_MS);
}

/** Moves the `.tab-indicator` of these tabs under the active button, also when a button changes its width. */
export function bindTabIndicator(tabs: HTMLElement) {
  const pill = tabs.querySelector<HTMLElement>(".tab-indicator")!;
  let isPlaced = false;
  const place = () => {
    const active = tabs.querySelector<HTMLElement>(".active");
    if (!active?.offsetWidth) {
      isPlaced = false; // The window with these tabs is closed
      return;
    }
    pill.style.transition = isPlaced ? "" : "none";
    pill.style.width = `${active.offsetWidth}px`;
    pill.style.transform = `translateX(${active.offsetLeft}px)`;
    isPlaced = true;
  };
  const sizes = new ResizeObserver(place);
  sizes.observe(tabs);
  tabs.querySelectorAll("button").forEach((b) => sizes.observe(b));
  new MutationObserver(place).observe(tabs, { subtree: true, attributeFilter: ["class"] });
}
