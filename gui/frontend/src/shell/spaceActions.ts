/**
 * What the top bar's controls run: each is a layout verb (internal/command commands_space.go,
 * commands_layout_threads.go, commands_tab.go, commands_pane.go), invoked from the window as a
 * key or the palette would.
 */
import { guardRemoveSpace } from "@/stores/fileEditGuards";
import { moveThreadGroup } from "@/stores/bulkThreadActions";
import type { NoticeButton } from "@/lib/notify";
import { errorMessage } from "@/api/stream";
import { invokeConfirmed, runCommandForResult } from "@/stores/commands";
import { getUiContext } from "@/stores/context";
import type { AskedRun } from "@/stores/askedOpenDialog";
import { inOrder, useLayoutStore } from "@/stores/layout";
import { keyboardIntoFocusedPane } from "./keyboardReturn";
import { afterRev, runLayoutCommand, type LayoutCommandResult } from "./commands";
import type { DropPlan } from "./drag/dropPlan";
import { beginSpaceDrop, landed } from "./drag/spaceDropCue";
import { resolveStep, type DropStep } from "./drag/groupDrop";
import { removeSpaceArgs, spaceAtIndex, type RemoveChoice } from "./spaces";

/** After a commit that showed another space, the keyboard goes into its focused pane. */
async function keyboardInto(res: LayoutCommandResult | null): Promise<void> {
  if (!res) return;
  await afterRev(res.revision);
  keyboardIntoFocusedPane();
}

/**
 * Shows a space (space.focus), the keyboard following into its focused pane. After the window's
 * focus writes before it (inOrder): a pane or tab focused a moment ago that reached the daemon
 * after it would show that pane's space again.
 */
export async function switchSpace(id: string): Promise<void> {
  if (useLayoutStore.getState().currentSpaceId === id) return;
  await keyboardInto(await inOrder(() => runLayoutCommand("space.focus", { space: id, focus: "true" })));
}

/** ctrl+cmd+n: the nth space in the top bar, when there is one. */
export function switchSpaceAt(n: number): void {
  const id = spaceAtIndex(useLayoutStore.getState().spaceOrder, n);
  if (id) void switchSpace(id);
}

/** "+": a new space after the others, shown at once (space.new --focus). Resolves its id, "" when it failed. */
export async function newSpace(): Promise<string> {
  const res = await runLayoutCommand("space.new", { focus: "true" });
  if (!res) return "";
  await afterRev(res.revision);
  return res.spaceId ?? "";
}

/**
 * Move to space ▸ <space> from a thread's menu: thread.space.move, which takes its linked tabs
 * along. The thread's tab and row leave this space, and the Undo toast says where they went, with
 * Go to space after its Undo. A drop on a space tab (runSpaceDrop) offers Undo alone: the tab it
 * was dropped on is the way there.
 */
export async function moveThreadToSpace(thread: string, space: string): Promise<void> {
  await runCommandForResult("thread.space.move", { thread, space }, { quiet: true, undoToast: goToSpace(space), ctx: getUiContext({ kind: "thread", id: thread }) });
}

/** thread.space.move a,b,c from the selection's menu: every one to the space, with its linked tabs; the window stays where it is, and the Undo toast has Go to space. */
export async function moveThreadsToSpace(ids: readonly string[], space: string): Promise<boolean> {
  return (await moveThreadGroup(ids, space, { undoToast: goToSpace(space) })) !== null;
}

/** The selection's Move to space ▸ New space: a new space after the others (not shown), then every one moves there. */
export async function moveThreadsToNewSpace(ids: readonly string[]): Promise<boolean> {
  const made = await runLayoutCommand("space.new", { focus: "false" });
  if (!made?.spaceId) return false;
  await afterRev(made.revision);
  return moveThreadsToSpace(ids, made.spaceId);
}

/** The Undo toast's Go to space, after a move to `space` from a menu. */
export function goToSpace(space: string): { more: readonly NoticeButton[] } {
  return {
    more: [
      {
        label: "Go to space",
        onClick: () => {
          void switchSpace(space);
        },
      },
    ],
  };
}

/** Move to space ▸ New space: a new space after the others (not shown), then the thread moves there with its linked tabs (moveThreadToSpace). */
export async function moveToNewSpace(thread: string): Promise<void> {
  const made = await runLayoutCommand("space.new", { focus: "false" });
  if (!made?.spaceId) return;
  await afterRev(made.revision);
  await moveThreadToSpace(thread, made.spaceId);
}

/** Renames a space (space.rename); an empty or unchanged name does nothing. */
export async function renameSpace(id: string, name: string): Promise<void> {
  const next = name.trim();
  if (!next || useLayoutStore.getState().spaces[id]?.name === next) return;
  await runLayoutCommand("space.rename", { name: next, space: id });
}

/** A space tab dropped at another place (space.move --index, from 1). */
export function moveSpace(id: string, index: number): Promise<LayoutCommandResult | null> {
  return runLayoutCommand("space.move", { space: id, index: String(index) });
}

/**
 * Removes a space (space.remove) as the remove dialog chose: its threads move to another space or
 * are archived. The dialog was the question, so the daemon's own confirmation is answered yes.
 * `args` make this run a caller's answer (AskedAnswer.args). Keep editing at the unsaved-files
 * question is a cancel; a refusal is given back for the dialog to show (runAsked).
 */
export async function removeSpace(id: string, choice: RemoveChoice, args: Readonly<Record<string, string>> = {}): Promise<AskedRun<null>> {
  // Unsaved files it would end are asked about first: its threads' when it archives them, and
  // either way the File tabs it closes (unlinked, or "Closes with thread" off).
  if (!(await guardRemoveSpace(id, choice.kind === "archive"))) return { ok: false, refusal: null };
  try {
    const res = await invokeConfirmed("space.remove", { ...removeSpaceArgs(id, choice), ...args }, getUiContext(), undefined, { ask: () => Promise.resolve(true) });
    return res === null ? { ok: false, refusal: null } : { ok: true, value: null };
  } catch (err) {
    return { ok: false, refusal: errorMessage(err) };
  }
}

/** A space drop is one command, including a group (thread.space.move a,b,c).
 * The drag ghost is already gone. Keep the destination marked through its commit. */
export async function runSpaceDrop({ space, commands }: DropPlan): Promise<boolean> {
  const command = commands[0];
  if (!space || commands.length !== 1 || command?.args.space !== space) return false;
  const finish = beginSpaceDrop(space);
  let received = false;
  try {
    // A group's: the threads it names (every space drop of a thread names it, one or several).
    const ids = command.name === "thread.space.move" && command.args.thread?.includes(",") && command.args.thread;
    const result = ids ? await moveThreadGroup(ids.split(","), space) : await inOrder(() => runLayoutCommand(command.name, command.args));
    if (!result) return false;
    if (!ids) await afterRev(result.revision);
    received = result.changed && landed(useLayoutStore.getState(), command, result.revision);
    return received;
  } finally {
    finish(received);
  }
}

/** Grid steps can depend on the tab placed by the previous step. Only a
 * grid drop hands the keyboard to the pane it focused. Each step after the window's focus writes
 * before it (inOrder): the press that began the drag focused the dragged tab's pane, and the
 * daemon decides where a pane has room by the focused pane. */
export async function runGridDrop(cmds: readonly DropStep[]): Promise<boolean> {
  for (const step of cmds) {
    const s = useLayoutStore.getState();
    const c = resolveStep(step, s, s.currentSpaceId);
    if (!c) return false;
    const res = await inOrder(() => runLayoutCommand(c.name, c.args));
    if (!res) return false;
    await afterRev(res.revision);
  }
  keyboardIntoFocusedPane();
  return true;
}
