/** Icons of the parts built in code. The same shapes stand in index.html for the fixed buttons. */
const svg = (size: number, stroke: number, body: string, fill = "none") =>
  `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="${fill}" stroke="currentColor" stroke-width="${stroke}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
const action = (body: string) => svg(15, 2.25, body);

const FOLDER = `<path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/>`;

export const PLAY_ICON = svg(12, 3, `<path d="M8 5.6v12.8L18.6 12z"/>`, "currentColor");
export const PAUSE_ICON = svg(12, 0, `<rect x="4.6" y="3.8" width="5.4" height="16.4" rx="1.9"/><rect x="14" y="3.8" width="5.4" height="16.4" rx="1.9"/>`, "currentColor");
export const EDIT_ICON = svg(14, 2.25, `<path d="M4 20h4L19.5 8.5a2.8 2.8 0 0 0-4-4L4 16zM13.5 6.5l4 4"/>`);
export const CLOSE_ICON = svg(12, 2.6, `<path d="M6 6l12 12M18 6 6 18"/>`);
export const NOTE_ICON = svg(16, 2.5, `<path d="M9 18V5.4l11.5-2V16"/><path d="M9 5.4l11.5-2v3.4L9 8.8z" fill="currentColor"/><g fill="currentColor" stroke="none"><circle cx="6" cy="18" r="4"/><circle cx="17.5" cy="16" r="4"/></g>`);
export const FOLDER_ICON = svg(16, 2, FOLDER, "currentColor");
const HEART = `<path d="M12 20.3 4.3 12.7a4.9 4.9 0 0 1 0-7 4.9 4.9 0 0 1 7 0l.7.8.7-.8a4.9 4.9 0 0 1 7 0 4.9 4.9 0 0 1 0 7z"/>`;
export const HEART_ICON = svg(15, 2.1, HEART);
export const HEART_FILLED_ICON = svg(15, 2.1, HEART, "currentColor");
export const PLUS_ICON = svg(14, 2.4, `<path d="M12 5v14M5 12h14"/>`);
export const LIBRARY_ICON = svg(16, 2.2, `<path d="M4 4v16M9 4v16"/><path d="m14 4.8 5.6 14.6"/>`);
export const SIDEBAR_ICON = svg(15, 2, `<rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M9 4v16"/>`);
export const SHUFFLE_ICON = svg(13, 2.4, `<path d="M16 3h5v5M4 20 21 3M21 16v5h-5M15 15l6 6M4 4l5 5"/>`);
export const MORE_ICON = svg(15, 0, `<circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/>`, "currentColor");
export const UP_ICON = svg(11, 2.6, `<path d="m6 15 6-6 6 6"/>`);
export const DOWN_ICON = svg(11, 2.6, `<path d="m6 9 6 6 6-6"/>`);
export const SPINNER = `<span class="spinner spinner-xs"></span>`;

/** Buttons of a Library row. */
export const ACTION_ICONS = {
  add: action(`<path d="M12 5v14M5 12h14"/>`),
  tags: action(`<path d="M3 12V4a1 1 0 0 1 1-1h8l9 9-9 9z"/><circle cx="8" cy="8" r="1.2" fill="currentColor"/>`),
  trim: action(`<circle cx="6" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M20 4 8.12 15.88M14.47 14.48 20 20M8.12 8.12 12 12"/>`),
  bpm: action(`<path d="M2 12h4l3-8 5 16 3-8h5"/>`),
  spectrum: action(`<path d="M4 20v-6M9 20V8M14 20V4M19 20v-9"/>`),
  folder: action(FOLDER),
  delete: action(`<path d="M4 6.5h16M9 6V3.5h6V6M6.5 6.5 7.5 21h9l1-14.5M10.5 11v5.5M13.5 11v5.5"/>`),
};
