/**
 * The move picker (./MovePicker.tsx) as a call opens it: a No project thread's header crumb
 * (./MoveCrumb.tsx), the menus' Move to project…, the palette's and a chord's thread.move, and a
 * caller's thread.move with ask (stores/views.ts), which for a thread with a project is the
 * palette's Run In page instead (stores/movePicker.ts openRunInPicker). Its opener runs the move
 * picked (stores/movePicker.ts moveThread): with a caller's ask that run is the answer, a refused
 * one opens the picker again for the caller, and closing it without a move is the user's no.
 */
import { useSyncExternalStore } from "react";
import { defineDialog, openedDialogs, type OpenedEntry } from "@/lib/openDialog";
import { couldNotShow, onAskedClose, type AskedDialog } from "@/stores/askedDialog";
import { AskedAnswer, showAsked } from "@/stores/askedOpenDialog";
import { canMoveThread, moveThread, openRunInPicker, runInOpen, whyNoThreadPicker, type MoveAsk } from "@/stores/movePicker";
import { useUiStore } from "@/stores/ui";
import { MoveToProjectDialog, type MoveToProjectProps } from "./MovePicker";

/** The window's move picker, for one thread at a time. */
export const MoveToProject = defineDialog(MoveToProjectDialog);

const isMovePicker = (e: OpenedEntry) => e.open && e.definition === (MoveToProject as unknown);

/** Whether a picker for a thread is open: the move picker, or the palette's Run In page. */
export function threadPickerOpen(): boolean {
  return openedDialogs.getState().some(isMovePicker) || runInOpen();
}

/** Whether the move picker shows for the thread: its crumb is then drawn as pressed. */
export function useMovePickerShows(threadId: string): boolean {
  return useSyncExternalStore(openedDialogs.subscribe, () => openedDialogs.getState().some((e) => isMovePicker(e) && (e.props as MoveToProjectProps).threadId === threadId));
}

/**
 * Shows the picker, and moves the thread to what the user picked. The caller that waits (answer)
 * hears the move; a refused one opens the picker again for it, unless the daemon closed its ask
 * while the move ran (its caller has gone).
 */
async function showMovePicker(threadId: string, query: string, answer: AskedAnswer | null): Promise<void> {
  const r = await showAsked(MoveToProject, { threadId, query, asked: answer }, answer);
  if (r?.status !== "resolved") return;
  const asked = answer?.asked ?? null;
  const gone = new AbortController();
  const stop = onAskedClose(asked, () => {
    gone.abort();
  });
  const moved = await moveThread(threadId, r.data.args, r.data.name, asked);
  stop();
  if (!moved && asked && !gone.signal.aborted) reopenAfterRefusal(threadId, asked);
}

/** The crumb's click: the picker for its thread, at once (the crumb is in the thread's header). */
export function openMovePickerNow(threadId: string): void {
  void showMovePicker(threadId, "", null);
}

/**
 * Opens the picker for a thread, selecting the thread first when the window shows something else
 * (its prompt does not take the keyboard: the picker's filter does). Deferred two frames so a menu
 * or the palette that asked finishes closing and handing focus back before the dialog takes it.
 * False when the thread cannot move (canMove), so a command falls back to its default. A caller's
 * ask that the daemon closes meanwhile opens nothing.
 */
export function openMovePicker(threadId: string, { query = "", asked = null }: MoveAsk = {}): boolean {
  if (!canMoveThread(threadId)) return false;
  const ui = useUiStore.getState();
  if (ui.selection.kind !== "thread" || ui.selection.id !== threadId) ui.select({ kind: "thread", id: threadId });
  const gone = new AbortController();
  const stop = onAskedClose(asked, () => {
    gone.abort();
  });
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      stop();
      if (gone.signal.aborted) return;
      const answer = asked ? new AskedAnswer(asked) : null;
      if (canMoveThread(threadId)) void showMovePicker(threadId, query, answer);
      else answer?.unavailable("the thread could no longer move when its picker was to open");
    });
  });
  return true;
}

/**
 * thread.move's picker, from the palette or an ask: the one that fits the thread, the move
 * picker for one without a project, else Run In. False when neither takes it.
 */
export function openThreadPicker(threadId: string, ask: MoveAsk = {}): boolean {
  return openMovePicker(threadId, ask) || openRunInPicker(threadId, ask);
}

/**
 * The move that a caller's ask waited for was refused: the picker opens again for the ask, so that
 * the user can pick again, or the caller hears that it could not.
 */
export function reopenAfterRefusal(threadId: string, asked: AskedDialog): void {
  if (!openThreadPicker(threadId, { asked })) couldNotShow(asked, "the move was refused, and the picker could not open again: " + whyNoThreadPicker(threadId));
}
