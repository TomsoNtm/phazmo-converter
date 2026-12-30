/** Colors of the user's folders, kept in the window by the id of the folder. */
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
const KEY = "phazmo_folder_colors";

function load(): Record<string, unknown> {
  try {
    return { ...JSON.parse(localStorage.getItem(KEY) ?? "{}") };
  } catch {
    return {};
  }
}

export function folderColor(id: string): string {
  const saved = load()[id];
  return FOLDER_COLORS.find((c) => c.value === saved)?.value ?? DEFAULT;
}

export function saveFolderColor(id: string, color: string) {
  const { [id]: _, ...others } = load();
  localStorage.setItem(KEY, JSON.stringify(color === DEFAULT ? others : { ...others, [id]: color }));
}

export const forgetFolderColor = (id: string) => saveFolderColor(id, DEFAULT);
