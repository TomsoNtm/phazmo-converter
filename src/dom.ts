export const $ = <T extends Element>(id: string) => document.getElementById(id) as unknown as T;

/** For labels updated on every frame: writing the same text again would still cost a layout. */
export function setText(el: Element, text: string) {
  if (el.textContent !== text) el.textContent = text;
}
