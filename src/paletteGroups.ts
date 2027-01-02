/** What the command palette shows for the typed words, and in what order. No DOM here. */
import { matchLabels, searchWords, type MatchRange } from "./textMatch.ts";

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
  /** The words may be a song that is wanted from elsewhere, so the list ends with a search online. */
  offersOnline: boolean;
}

const MIN_ONLINE_LENGTH = 2;

/** The typed text is the name of this command: all of it (also the part before a colon), or at least half of it from its start. */
function isNamed({ group, label }: PaletteCommand, typed: string): boolean {
  if (group === "Recent tracks") return false;
  const fold = (text: string) => searchWords(text).join(" ");
  const name = fold(label).replace(/^toggle /, "");
  return name === typed || fold(label.split(":")[0]) === typed || (name.startsWith(typed) && typed.length * 2 >= name.length);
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
  const typed = words.join(" ");
  return {
    groups: groups.filter((g) => g.rows.length > 0).map(({ name, rows }) => ({ name, rows })),
    offersOnline: typed.length >= MIN_ONLINE_LENGTH && !commands.some((c) => isNamed(c, typed)),
  };
}
