/** The round dot at the end of a row of colors that opens the color window of the system. */
interface ColorWellHost {
  onOpen?(): void;
  /** Shows a color on the way, at most every `LIVE_MS`. Nothing is to be saved here: a mouse sends up to 1000 colors a second. */
  onPreview(color: string): void;
  /** The chosen color, once, after its preview. */
  onCommit(color: string): void;
}

/** 25 colors a second look like a steady change and leave the rest of the frames free. */
export const LIVE_MS = 40;

export function colorWell(label: string, value: string, { onOpen, onPreview, onCommit }: ColorWellHost) {
  const el = document.createElement("label");
  el.className = "ctx-dot color-well";
  const input = document.createElement("input");
  input.type = "color";
  input.value = value;
  input.setAttribute("aria-label", label);

  let previewedMs = -Infinity;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let frame = 0;
  let isWaiting = false;
  let isDirty = false;
  const preview = () => {
    isWaiting = false;
    previewedMs = performance.now();
    onPreview(input.value);
  };
  const commit = () => {
    if (!isDirty) return;
    isDirty = false;
    clearTimeout(timer);
    cancelAnimationFrame(frame);
    preview();
    onCommit(input.value);
  };
  input.addEventListener("click", () => onOpen?.());
  input.addEventListener("input", () => {
    isDirty = true;
    if (isWaiting) return;
    isWaiting = true;
    timer = setTimeout(() => { frame = requestAnimationFrame(preview); }, Math.max(0, previewedMs + LIVE_MS - performance.now()));
  });
  // The color window was closed after a change
  input.addEventListener("change", () => {
    isDirty = true;
    commit();
  });
  el.append(input);
  return {
    el,
    /** Keeps the last color when the dot goes away before its color window is closed. */
    commit,
    /** With `isCustom` the dot has the color itself; otherwise all colors, as one of the others is chosen. */
    show(color: string, isCustom: boolean) {
      if (input.value !== color) input.value = color; // Setting it also moves the open color window
      el.style.color = color;
      el.classList.toggle("is-custom", isCustom);
    },
  };
}
