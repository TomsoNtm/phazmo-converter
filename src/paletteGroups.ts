/** What the command palette shows for the typed words, and in what order. No DOM here. */
import { matchLabels, type MatchRange } from "./textMatch.ts";

/** In the order they are shown. */
export const PALETTE_GROUPS = ["Actions", "Navigation", "Recent tracks"] as const;
export type PaletteGroup = (typeof PALETTE_GROUPS)[number];

export interface PaletteCommand {
  /** Heading the command stands under */
  group: PaletteGroup;
  label: string;
  sub?: string;
  kbd?: string;
  /** Rarely used: left out until something is typed, so all groups can be seen. */
  isRare?: boolean;
  run: () => void;
}

export interface PaletteRow { command: PaletteCommand; inLabel: MatchRange[]; inSub: MatchRange[] }

export interface PaletteView {
  groups: { name: string; rows: PaletteRow[] }[];
  /** No song of the Library has these words, so the list ends with a search online. */
  offersOnline: boolean;
}

export function arrangePalette(commands: PaletteCommand[], words: string[]): PaletteView {
  const groups = PALETTE_GROUPS.map((group) => ({
    // With a search these are all songs of the Library, not only the last ones
    name: group === "Recent tracks" && words.length > 0 ? "Tracks" : group,
    group,
    rows: commands.filter((c) => c.group === group && (words.length > 0 || !c.isRare)).flatMap((command): PaletteRow[] => {
      const ranges = matchLabels([command.label, command.sub ?? ""], words);
      return ranges ? [{ command, inLabel: ranges[0], inSub: ranges[1] }] : [];
    }),
  }));
  return {
    groups: groups.filter((g) => g.rows.length > 0).map(({ name, rows }) => ({ name, rows })),
    offersOnline: words.length > 0 && !groups.some((g) => g.group === "Recent tracks" && g.rows.length > 0),
  };
}
