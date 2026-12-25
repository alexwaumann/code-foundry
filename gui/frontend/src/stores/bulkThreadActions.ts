/**
 * What the sidebar's selection runs: its bulk menu, its snooze dialog and the Archived and
 * Snoozed headers as drop targets. Each is one registry command given every thread (thread.snooze,
 * thread.unread, thread.archive, thread.remove, thread.space.move), never a loop of single
 * commands, so the daemon asks one question for all of them (its DynamicConfirm names the
 * count and the busy ones). The rows show the result (they move or go), so no success toast.
 * Only successful rows leave the selection. A declined question keeps it.
 */
import { afterRev, layoutResultOf, runLayoutCommand, type LayoutCommandResult } from "@/shell/commands";
import { deselectSidebarRows } from "./sidebarSelection";
import { runCommandForResult, type CommandResult } from "./commands";
import { THREAD_COMMANDS, threadContext } from "./threadActions";

/** Both the menu and a drop deselect only the rows the daemon accepted. */
async function runSelected(name: string, ids: readonly string[], args: Record<string, string>): Promise<CommandResult | null> {
  const first = ids[0];
  if (first === undefined) return null;
  const res = await runCommandForResult(name, { ...args, thread: ids.join(",") }, { ctx: threadContext(first), inView: true });
  if (res) deselectSidebarRows(res.batch?.done ?? ids);
  return res;
}

async function onIds(name: string, ids: readonly string[], args: Record<string, string>): Promise<boolean> {
  const res = await runSelected(name, ids, args);
  return res !== null && !res.batch?.failed.length;
}

/** thread.snooze a,b,c: until a time (epoch ms). */
export function snoozeThreads(ids: readonly string[], untilMs: number): Promise<boolean> {
  return onIds(THREAD_COMMANDS.snooze, ids, { at: new Date(untilMs).toISOString() });
}

/** thread.snooze a,b,c --snoozed=false: each back in the list, with its tabs. */
export function unsnoozeThreads(ids: readonly string[]): Promise<boolean> {
  return onIds(THREAD_COMMANDS.snooze, ids, { snoozed: "false" });
}

/** thread.snooze a,b,c --save: each saved for later (no alarm). */
export function saveThreadsForLater(ids: readonly string[]): Promise<boolean> {
  return onIds(THREAD_COMMANDS.snooze, ids, { save: "true" });
}

/** thread.unread a,b,c: each goes back to Done, as after a turn not seen. */
export function markThreadsUnread(ids: readonly string[]): Promise<boolean> {
  return onIds(THREAD_COMMANDS.markUnread, ids, {});
}

/** thread.archive a,b,c: archive each, or unarchive each with false. */
export function archiveThreads(ids: readonly string[], archived: boolean): Promise<boolean> {
  return onIds(THREAD_COMMANDS.archive, ids, { archived: String(archived) });
}

/** thread.remove a,b,c. */
export function removeThreads(ids: readonly string[]): Promise<boolean> {
  return onIds(THREAD_COMMANDS.remove, ids, {});
}

/** thread.space.move a,b,c: every one to the space, with its linked tabs; the window stays where it is. */
export async function moveThreadsToSpace(ids: readonly string[], space: string): Promise<boolean> {
  return (await moveThreadGroup(ids, space)) !== null;
}

/** Wait for any committed moves, even on partial failure. Only a complete move
 * returns the revision the space tab can use to verify the destination. */
export async function moveThreadGroup(ids: readonly string[], space: string): Promise<LayoutCommandResult | null> {
  const res = await runSelected("thread.space.move", ids, { space });
  if (!res) return null;
  // thread.space.move given several threads answers its SpaceMoveResult: the last move's revision.
  const result = layoutResultOf(res.resultJson) ?? { revision: 0, changed: false };
  if (result.revision > 0) await afterRev(result.revision);
  return res.batch?.failed.length ? null : result;
}

/** Move to space ▸ New space: a new space after the others (not shown), then every one moves there. */
export async function moveThreadsToNewSpace(ids: readonly string[]): Promise<boolean> {
  const made = await runLayoutCommand("space.new", { focus: "false" });
  if (!made?.spaceId) return false;
  await afterRev(made.revision);
  return moveThreadsToSpace(ids, made.spaceId);
}
