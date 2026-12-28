export interface SharpCanvas { ctx: CanvasRenderingContext2D; w: number; h: number; dpr: number }

/** Gives the canvas one pixel per screen pixel of `box`. Null while it is not on the screen. */
export function fitCanvas(canvas: HTMLCanvasElement, box: Element = canvas): SharpCanvas | null {
  const rect = box.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return null;
  const dpr = window.devicePixelRatio || 1;
  const w = Math.round(rect.width * dpr);
  const h = Math.round(rect.height * dpr);
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  const ctx = canvas.getContext("2d");
  return ctx && { ctx, w, h, dpr };
}
