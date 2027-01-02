/**
 * What a thread changed on its own shows in that thread (internal/command/undo_lines.go): each
 * undo recorded for a thread's call is a line of the turn's changes item, and undo.run says on
 * the line what it came to, whoever ran it. A plugin page's act is the user's in the mock, which
 * has no plugin principal, so it shows none.
 */
import { timestampFromMs } from "@bufbuild/protobuf/wkt";
import type { ChangeInit } from "./thread";
import type { World } from "./world";

/** Registry.showChange for every record. */
export function followUndoLines(world: World): void {
  world.undos.onRecord = (u) => {
    if (!u.principal.startsWith("thread:")) return;
    const thread = u.principal.slice("thread:".length);
    // After the verb's run, as the registry shows it after Run: a card the run shows (a theme
    // save's) is in the thread by then and carries the undo, so the line is not shown twice.
    queueMicrotask(() => {
      world.logs.showChange(thread, {
        undoId: u.id,
        command: u.command,
        label: u.label,
        ...(u.loses && { loses: u.loses }),
        madeAt: timestampFromMs(u.createdAt),
        ...(u.expiresAt !== undefined && { expiresAt: timestampFromMs(u.expiresAt) }),
      });
    });
  };
}

/** What undo.run came to, on its line: undone (undo.Manager.OnUndone), or what it left and why (Registry.noteUndo). */
export function noteUndo(world: World, undoId: string, ran: { done: string[]; refused: { error: string }[] }): void {
  if (ran.refused.length === 0) {
    world.logs.markUndo(undoId, true, "");
    return;
  }
  const why = [...new Set(ran.refused.map((f) => f.error))].join("; ");
  world.logs.markUndo(undoId, false, `${ran.done.length === 0 ? "Nothing put back" : "Left as it is"}: ${why}`);
}

/** One change a scripted thread made: its verb, label, what its undo loses, and the page it came from. */
type Seed = [command: string, label: string, loses?: string, page?: string];

const THREE: Seed[] = [
  ["workspace.rename", "Renamed “Web” to “Storefront”"],
  ["workspace.edit", "Took docs-old out of Storefront", "", "Project tidy-up"],
  ["workspace.remove", "Removed the workspace Scratch", "its threads stay in no workspace"],
];

const SEVEN: Seed[] = [
  ["workspace.rename", "Renamed “Web” to “Storefront”"],
  ["workspace.edit", "Took docs-old out of Storefront"],
  ["project.rename", "Renamed “api” to “backend”"],
  ["project.edit", "Left ignored files out of search in backend"],
  ["thread.pin", "Pinned “Move the docs”"],
  ["thread.snooze", "Snoozed “Move the docs” until checks finish on #812"],
  ["workspace.remove", "Removed the workspace Scratch", "its threads stay in no workspace"],
];

/**
 * The undos of a scripted thread's own changes (the changes and changes-many states), recorded
 * as its own: each puts back nothing here but says it did. Their lines, the oldest first, at.
 */
export function seedChanges(world: World, threadId: string, many: boolean, at: number): ChangeInit[] {
  return (many ? SEVEN : THREE).map(([command, label, loses = "", page = ""], i) => {
    const json = world.undos.record(`thread:${threadId}`, command, label, () => Promise.resolve({ done: [command], refused: [] }), loses ? { loses } : {});
    const undoId = json ? (JSON.parse(json) as { undoId: string }).undoId : "";
    return { undoId, command, label, loses, page, madeAt: timestampFromMs(at + i * 1000), expiresAt: timestampFromMs(Date.now() + 10 * 60_000) };
  });
}
