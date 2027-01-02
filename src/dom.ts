export const $ = <T extends Element>(id: string) => document.getElementById(id) as unknown as T;

/** The name of an icon button, in its bubble and for screen readers. */
export function setTip(el: HTMLElement, name: string) {
  el.dataset.tip = name;
  el.setAttribute("aria-label", name);
}

/** For labels updated on every frame: writing the same text again would still cost a layout. */
export function setText(el: Element, text: string) {
  if (el.textContent !== text) el.textContent = text;
}
