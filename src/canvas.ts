export interface SharpCanvas { ctx: CanvasRenderingContext2D; w: number; h: number; dpr: number }

interface Size { w: number; h: number }
/** Sizes on the page, kept by the observer: measuring on every frame would force a layout. */
let sizes = new WeakMap<Element, Size>();
const observed = new WeakSet<Element>();
// Made before every other observer of the app, so a redraw that one of them asks for already finds the new size here
const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver((entries) => {
  for (const { target, borderBoxSize: [box] } of entries) sizes.set(target, { w: box.inlineSize, h: box.blockSize });
});
// This event comes before the observer, and a picture may be drawn in between
window.addEventListener("resize", () => { sizes = new WeakMap(); }, true);

function sizeOf(box: Element): Size {
  const known = sizes.get(box);
  // An element that was hidden may be drawn right after it is shown, before the observer has seen it
  if (known && known.w > 0 && known.h > 0) return known;
  const rect = box.getBoundingClientRect();
  const size = { w: rect.width, h: rect.height };
  sizes.set(box, size);
  if (observer && !observed.has(box)) {
    observed.add(box);
    observer.observe(box, { box: "border-box" });
  }
  return size;
}

/** Gives the canvas one pixel per screen pixel of `box`. Null while it is not on the screen. */
export function fitCanvas(canvas: HTMLCanvasElement, box: Element = canvas): SharpCanvas | null {
  const size = sizeOf(box);
  if (size.w <= 0 || size.h <= 0) return null;
  const dpr = window.devicePixelRatio || 1;
  const w = Math.round(size.w * dpr);
  const h = Math.round(size.h * dpr);
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  const ctx = canvas.getContext("2d");
  return ctx && { ctx, w, h, dpr };
}
