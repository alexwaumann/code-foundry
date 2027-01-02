/**
 * The actions of a theme a thread saved: the thread's theme card offers Undo and Edit
 * (theme.open, the Themes page's editor on it), and the "<name> applied to dark" toast Edit; a
 * card saved without applying offers Apply (theme.set-<scheme>); and the Themes page's Ask the
 * model opens the composer of the thread (composer.open).
 *
 * The card's Undo is the daemon's undo of the save (internal/command commands_theme_undo.go),
 * which lasts as long as what it puts back and which undo.list says where it stands: it puts
 * back what the slot showed immediately before that save, another theme or the colours the
 * save replaced, only while the slot still shows the card's colours.
 */
import type { UndoView } from "@/api/undo";
import { themeById, type ThemeScheme } from "@/themes";
import { runCommandForResult } from "./commands";
import { closeSheet } from "./views";

/** What a card knows of its undo: the save's theme, what the slot showed before, and its item's undo. */
export interface ThemeCardUndo {
  scheme: ThemeScheme;
  /** The theme the card saved. */
  id: string;
  /** What the slot showed before the save: another theme's id, or `id` for its earlier colours. */
  previous: string;
  /** The save's undo; "" for none (nothing to put back, or a card from before undos). */
  undoId: string;
  /** The undo was used, whoever used it. */
  undone: boolean;
}

/**
 * The Undo button's state, and its tooltip. Undo of the card's own colours has none: the
 * button's label says it all, while "Back to <name>" names what comes back.
 */
export type ThemeUndoState =
  | { kind: "none" }
  | { kind: "undo"; undo: UndoView; tip: string | null }
  | { kind: "gone"; tip: string }
  | { kind: "undone"; tip: string };

/** A theme's name by id, the id for one the app does not know. */
const appName = (id: string): string => themeById.get(id)?.name ?? id;

const sentence = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * The card's Undo, from its undo as undo.list has it (undefined when the list does not): "Undone"
 * once it was used, or once the slot is back on what it puts back; hidden once the slot moved on;
 * disabled with why once what it puts back is gone; none for a card without one.
 */
export function themeCardUndo(card: ThemeCardUndo, u: UndoView | undefined, name: (id: string) => string = appName): ThemeUndoState {
  const own = card.previous === card.id;
  const back = own ? `${name(card.id)} has its previous colors again` : `The ${card.scheme} theme is ${name(card.previous)} again`;
  if (card.undone) return { kind: "undone", tip: back };
  if (!card.undoId || !u) return { kind: "none" };
  switch (u.stands) {
    case "as-before":
      return { kind: "undone", tip: back };
    case "moved":
      return { kind: "none" };
    case "gone":
      return { kind: "gone", tip: sentence(u.why ?? "It can no longer be put back") };
    default:
      return { kind: "undo", undo: u, tip: own ? null : `Back to ${name(card.previous)}` };
  }
}

/** What Ask the model fills the composer in with (the daemon's command.AskThemeText, the palette's Ask the Model for a Theme). */
export const ASK_THEME_TEXT = "Make a color theme for Code Foundry and apply it: ";

/**
 * Opens a new thread's composer in no project, filled in to ask the model for a theme
 * (composer.open, which focuses it), and closes the sheet over it: the user goes on in their
 * words and sends, and the code-foundry skill tells the model how. With `pair`, one of the
 * user's themes, it asks for that theme's pair of the other scheme. False when it failed.
 */
export async function askForTheme(pair?: { id: string; name: string; scheme: "dark" | "light" }): Promise<boolean> {
  const text = pair ? `Make a ${pair.scheme === "dark" ? "light" : "dark"} pair for my theme ${pair.name} (${pair.id}) and apply it.` : ASK_THEME_TEXT;
  if ((await runCommandForResult("composer.open", { "no-project": "true", text, focus: "true" }, { quiet: true })) === null) return false;
  closeSheet();
  return true;
}
