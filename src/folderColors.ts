/** Colors and icons of the user's folders, kept in the window by the id of the folder. */
import { normalizeHexColor } from "./accentTheme.ts";

/** Ready colors to pick from; any other `#RRGGBB` can be saved too. */
export const FOLDER_COLORS = [
  { name: "Amber", value: "#e78a53" },
  { name: "Teal", value: "#5f8787" },
  { name: "Sage", value: "#5ea87a" },
  { name: "Steel Blue", value: "#6b8ec9" },
  { name: "Amethyst", value: "#9a78c4" },
  { name: "Coral", value: "#cf6666" },
  { name: "Silver", value: "#b8b6c2" },
];
const DEFAULT = FOLDER_COLORS[0].value;
const COLOR_KEY = "phazmo_folder_colors";
const ICON_KEY = "phazmo_folder_icons";
const DEFAULT_ICON = "folder";

/** Shapes of the icons on a 24×24 grid. The plain folder is filled, as it always was. */
export const FOLDER_ICONS: Readonly<Record<string, string>> = {
  folder: `<path fill="currentColor" d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/>`,
  music: `<path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/>`,
  headphones: `<path d="M3 18v-6a9 9 0 0 1 18 0v6"/><path d="M21 19a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3zM3 19a2 2 0 0 0 2 2h1a2 2 0 0 0 2-2v-3a2 2 0 0 0-2-2H3z"/>`,
  disc: `<circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="3"/>`,
  flame: `<path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.07-2.14-.22-4.05 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.15.43-2.29 1-3a2.5 2.5 0 0 0 2.5 2.5z"/>`,
  star: `<path d="m12 2 3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01z"/>`,
  bolt: `<path d="M13 2 3 14h9l-1 8 10-12h-9z"/>`,
  moon: `<path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9z"/>`,
  sun: `<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/>`,
  heart: `<path d="M12 20.3 4.3 12.7a4.9 4.9 0 0 1 0-7 4.9 4.9 0 0 1 7 0l.7.8.7-.8a4.9 4.9 0 0 1 7 0 4.9 4.9 0 0 1 0 7z"/>`,
  car: `<path d="M5 17H3v-5l2.5-6h13L21 12v5h-2M9 17h6M3 12h18"/><circle cx="7" cy="17" r="2"/><circle cx="17" cy="17" r="2"/>`,
  dumbbell: `<path d="M6.5 6.5v11M17.5 6.5v11M3 9.5v5M21 9.5v5M6.5 12h11"/>`,
  gamepad: `<rect x="2" y="6" width="20" height="12" rx="6"/><path d="M6 12h4M8 10v4M15 13h.01M18 11h.01"/>`,
  mic: `<rect x="9" y="2" width="6" height="12" rx="3"/><path d="M19 10v1a7 7 0 0 1-14 0v-1M12 18v4M8 22h8"/>`,
  wave: `<path d="M2 10v4M6 6v12M10 3v18M14 8v8M18 5v14M22 10v4"/>`,
  crown: `<path d="m2 7 5 5 5-8 5 8 5-5-2 12H4z"/>`,
  coffee: `<path d="M17 8h1a4 4 0 1 1 0 8h-1M3 8h14v9a4 4 0 0 1-4 4H7a4 4 0 0 1-4-4zM6 2v2M10 2v2M14 2v2"/>`,
  globe: `<circle cx="12" cy="12" r="10"/><path d="M2 12h20M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/>`,
  spark: `<path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9zM19 16v4M17 18h4"/>`,
  ghost: `<path d="M12 2a8 8 0 0 0-8 8v12l3-3 2.5 2.5L12 19l2.5 2.5L17 19l3 3V10a8 8 0 0 0-8-8zM9 10h.01M15 10h.01"/>`,
};

function load(key: string): Record<string, unknown> {
  try {
    return { ...JSON.parse(localStorage.getItem(key) ?? "{}") };
  } catch {
    return {};
  }
}

/** Keeps `value` for this folder; null takes its entry away. */
function store(key: string, id: string, value: string | null) {
  const { [id]: _, ...others } = load(key);
  localStorage.setItem(key, JSON.stringify(value === null ? others : { ...others, [id]: value }));
}

export function folderColor(id: string): string {
  const saved = load(COLOR_KEY)[id];
  return (typeof saved === "string" ? normalizeHexColor(saved) : null) ?? DEFAULT;
}

/** An invalid color changes nothing. */
export function saveFolderColor(id: string, color: string) {
  const value = normalizeHexColor(color);
  if (value) store(COLOR_KEY, id, value === DEFAULT ? null : value);
}

const isIcon = (key: unknown): key is string => typeof key === "string" && Object.hasOwn(FOLDER_ICONS, key);

export function getFolderIcon(id: string): string {
  const saved = load(ICON_KEY)[id];
  return isIcon(saved) ? saved : DEFAULT_ICON;
}

/** An unknown icon changes nothing. */
export function setFolderIcon(id: string, iconKey: string): void {
  if (isIcon(iconKey)) store(ICON_KEY, id, iconKey === DEFAULT_ICON ? null : iconKey);
}

export const removeFolderIcon = (id: string): void => store(ICON_KEY, id, null);

export const folderIconSvg = (iconKey: string): string =>
  `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${FOLDER_ICONS[isIcon(iconKey) ? iconKey : DEFAULT_ICON]}</svg>`;

/** For a deleted folder: nothing of its look stays behind. */
export function forgetFolderColor(id: string) {
  saveFolderColor(id, DEFAULT);
  removeFolderIcon(id);
}
