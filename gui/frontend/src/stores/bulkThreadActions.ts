/**
 * What the sidebar's selection runs (docs/notes/sidebar-bulk-select.md): its bulk menu, its
 * snooze dialog and the Archived and Snoozed headers as drop targets. Each is one registry
 * command given `ids` (thread.snooze, thread.unread, thread.archive, thread.remove, thread.space.move), never a
 * loop of single commands, so the daemon asks one question for all of them (its DynamicConfirm
 * names the count and the busy ones). The rows show the result (they move or go), so no success
 * toast. Only successful rows leave the selection. A declined question keeps it.
 */
import { afterRev, runLayoutCommand, type LayoutCommandResult } from "@/shell/commands";
import { deselectSidebarRows } from "./sidebarSelection";
import { runCommandForResult, type CommandResult } from "./commands";
import { THREAD_COMMANDS, threadContext } from "./threadActions";

/** Both the menu and a drop deselect only the rows the daemon accepted. */
async function runSelected(name: string, ids: readonly string[], args: Record<string, string>): Promise<CommandResult | null> {
  const first = ids[0];
  if (first === undefined) return null;
  const res = await runCommandForResult(name, { ...args, ids: ids.join(",") }, { ctx: threadContext(first), inView: true });
  if (res) deselectSidebarRows(res.batch?.done ?? ids);
  return res;
}

async function onIds(name: string, ids: readonly string[], args: Record<string, string>): Promise<boolean> {
  const res = await runSelected(name, ids, args);
  return res !== null && !res.batch?.failed.length;
}

/** thread.snooze --ids: until a time (epoch ms), or unsnooze each with null. */
export function snoozeThreads(ids: readonly string[], untilMs: number | null): Promise<boolean> {
  return onIds(THREAD_COMMANDS.snooze, ids, untilMs === null ? { clear: "true" } : { until: new Date(untilMs).toISOString() });
}

/** thread.snooze --ids --save: each saved for later (no alarm). */
export function saveThreadsForLater(ids: readonly string[]): Promise<boolean> {
  return onIds(THREAD_COMMANDS.snooze, ids, { save: "true" });
}

/** thread.unread --ids: each goes back to Done, as after a turn not seen. */
export function markThreadsUnread(ids: readonly string[]): Promise<boolean> {
  return onIds(THREAD_COMMANDS.markUnread, ids, {});
}

/** thread.archive --ids: archive each, or unarchive each with false. */
export function archiveThreads(ids: readonly string[], archived: boolean): Promise<boolean> {
  return onIds(THREAD_COMMANDS.archive, ids, { archived: String(archived) });
}

/** thread.remove --ids. */
export function removeThreads(ids: readonly string[]): Promise<boolean> {
  return onIds(THREAD_COMMANDS.remove, ids, {});
}

/** thread.space.move --ids: every one to the space, with its linked tabs; the window stays where it is. */
export async function moveThreadsToSpace(ids: readonly string[], space: string): Promise<boolean> {
  return (await moveThreadGroup(ids, space)) !== null;
}

/** Wait for any committed moves, even on partial failure. Only a complete move
 * returns the revision the space tab can use to verify the destination. */
export async function moveThreadGroup(ids: readonly string[], space: string): Promise<LayoutCommandResult | null> {
  const res = await runSelected("thread.space.move", ids, { space });
  if (!res) return null;
  // thread.space.move given ids answers its SpaceMoveResult: the last move's rev.
  const result = spaceMoved(res.resultJson);
  if (result.revision > 0) await afterRev(result.revision);
  return res.batch?.failed.length ? null : result;
}

/** The last move's rev and whether it changed anything, from thread.space.move's result for ids. */
function spaceMoved(json: string): LayoutCommandResult {
  try {
    const v = JSON.parse(json || "null") as { rev?: unknown; changed?: unknown } | null;
    return { revision: typeof v?.rev === "number" ? v.rev : 0, changed: v?.changed === true };
  } catch {
    return { revision: 0, changed: false };
  }
}

/** Move to space ▸ New space: a new space after the others (not shown), then every one moves there. */
export async function moveThreadsToNewSpace(ids: readonly string[]): Promise<boolean> {
  const made = await runLayoutCommand("space.new", { focus: "false" });
  if (!made?.spaceId) return false;
  await afterRev(made.revision);
  return moveThreadsToSpace(ids, made.spaceId);
}
