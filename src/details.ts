/** The full text behind a short one: the words of an error, a path, a cut-off name. A click shows it; the tooltips of the browser are not used in Phazmo. */

const isButton = (el: Element) => el.tagName === "BUTTON";

/** Without `text` the element is plain again. */
export function setDetails(el: HTMLElement, text?: string | null) {
  if (text) el.dataset.details = text;
  else delete el.dataset.details;
  if (isButton(el)) return;
  if (text) {
    el.setAttribute("role", "button");
    el.tabIndex = 0;
  } else {
    el.removeAttribute("role");
    el.removeAttribute("tabindex");
  }
}

export function bindDetails(show: (text: string) => void) {
  const open = (e: Event) => {
    const el = (e.target as Element).closest<HTMLElement>("[data-details]");
    if (!el) return;
    // Capture phase: a row or card around it must not take the click too
    e.preventDefault();
    e.stopPropagation();
    show(el.dataset.details!);
  };
  document.addEventListener("click", open, true);
  document.addEventListener("keydown", (e) => {
    const el = e.target as HTMLElement;
    if ((e.key === "Enter" || e.key === " ") && el.dataset?.details && !isButton(el)) open(e);
  }, true);
}
