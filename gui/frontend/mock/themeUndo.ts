/**
 * The undo of a thread's theme save (internal/command/commands_theme_undo.go), which its card
 * offers: it lasts as long as what it puts back, undo.list says where that stands, and the card's
 * item says undone once it was used with the slot back (internal/daemon undo_follow.go).
 */
import type { ThemeItemInit } from "./thread";
import type { ThemeChange } from "./userThemes";
import type { World } from "./world";

/** Records the undo of change for thread threadId: its id. */
export function recordThemeUndo(world: World, threadId: string, change: ThemeChange): string {
  const name = world.themes.userTheme(change.theme)?.name ?? change.theme;
  const label = change.previous === change.theme ? `New colors for ${name}` : `${name} applied to ${change.scheme}`;
  let undoId = "";
  const json = world.undos.record(
    `thread:${threadId}`,
    "theme.save",
    label,
    () => {
      const ran = world.themes.putBack(change);
      // undo.Undone: the card's item says so, whoever used the undo.
      if (ran.refused.length === 0) world.logs.markUndone(threadId, undoId);
      return Promise.resolve(ran);
    },
    { stands: () => world.themes.undoStands(change) },
  );
  undoId = json ? (JSON.parse(json) as { undoId: string }).undoId : "";
  return undoId;
}

/** Appends the card of a thread's save (ShowTheme), with the undo of change when there is something to put back. */
export function showThemeCard(world: World, threadId: string, card: ThemeItemInit, change?: ThemeChange): void {
  world.logs.showTheme(threadId, change ? { ...card, undoId: recordThemeUndo(world, threadId, change) } : card);
}
