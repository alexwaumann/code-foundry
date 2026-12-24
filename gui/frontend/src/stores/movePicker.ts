/**
 * The move picker (components/thread/MovePicker.tsx): a popover under a No project
 * thread's header crumb that moves the thread into a project or a workspace. This store
 * says which thread's picker is open and which moves this window has sent and not heard
 * back from; Move invokes thread.move. The palette reaches it through thread.move --pick
 * (keys/bindings.ts), the CLI's through ShowView "thread.move" (stores/views.ts), the
 * menus through openMovePicker. For a thread with a project the same row opens the palette's
 * Run In page (openThreadPicker).
 */
import { create } from "zustand";
import { notify } from "@/lib/notify";
import { canMove } from "@/lib/move";
import { canRunElsewhere } from "@/lib/threadRow";
import { runCommandForResult } from "./commands";
import { useProjectsStore } from "./projects";
import { getUiContext } from "./context";
import { useThreadsStore } from "./threads";
import { useUiStore } from "./ui";

export const MOVE_COMMAND = "thread.move";

interface MovePickerState {
  /** The thread whose picker is open under its crumb; null when none is. */
  open: string | null;
  /** Moves sent from this window and not answered yet: thread id → where it goes, by name (the crumb's "Moving to …" until the thread's pending_move arrives). */
  sending: Readonly<Record<string, string>>;
}

export const useMovePickerStore = create<MovePickerState>()(() => ({ open: null, sending: {} }));

/**
 * Whether the picker may open for the thread now (lib/move canMove over the stores), and
 * this window is not still waiting on a move it sent for it (the daemon's pending_move may
 * not have arrived yet: a second Move would be refused as already moving).
 */
export function canMoveThread(threadId: string): boolean {
  return !(threadId in useMovePickerStore.getState().sending) && canMove(useThreadsStore.getState().byId[threadId], useProjectsStore.getState());
}

/**
 * Opens the picker under the thread's crumb, selecting the thread first when the window
 * shows something else (its prompt does not take the keyboard: the picker's filter
 * does). Deferred two frames so a menu or the palette that asked finishes closing and
 * handing focus back before the popover takes it (a focus landing outside would close it).
 * False when the thread cannot move (canMove), so a command falls back to its default.
 */
export function openMovePicker(threadId: string): boolean {
  if (!canMoveThread(threadId)) return false;
  const ui = useUiStore.getState();
  if (ui.selection.kind !== "thread" || ui.selection.id !== threadId) ui.select({ kind: "thread", id: threadId });
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      if (canMoveThread(threadId)) useMovePickerStore.setState({ open: threadId });
    });
  });
  return true;
}

/**
 * Opens the "Run in…" picker (a page of the palette) for a thread with somewhere else to run
 * (lib/threadRow canRunElsewhere). False otherwise, so the command falls back to its default
 * presentation.
 */
export function openRunInPicker(threadId: string): boolean {
  if (!canRunElsewhere(useThreadsStore.getState().byId[threadId])) return false;
  const ui = useUiStore.getState();
  const returnTo = ui.palette.open ? ui.palette.returnTo : ui.focus;
  // Deferred: picked inside the palette, the palette closes after the presenter runs.
  queueMicrotask(() => {
    useUiStore.getState().openRunInPicker(threadId, returnTo);
  });
  return true;
}

/**
 * thread.move --pick: the picker that fits the thread, the move picker for one without a
 * project, else Run In. False when neither takes it.
 */
export function openThreadPicker(threadId: string): boolean {
  return openMovePicker(threadId) || openRunInPicker(threadId);
}

/**
 * Asks the thread's prompt for the keyboard (ui promptFocusSeq, as focusPromptAfterMenu
 * does) when the window shows the thread. The crumb's trigger and its popover unmount
 * together while the thread moves, so Radix has nowhere to hand focus back.
 */
export function focusMovedThreadPrompt(threadId: string): void {
  const sel = useUiStore.getState().selection;
  if (sel.kind === "thread" && sel.id === threadId) useUiStore.setState((s) => ({ promptFocusSeq: s.promptFocusSeq + 1 }));
}

/** Whether the keyboard is nowhere: focus fell to the body (or no element has it). */
export function focusDropped(): boolean {
  const a = typeof document === "undefined" ? null : document.activeElement;
  return a === null || a === document.body;
}

/** The mounted pickers (thread headers) per thread. */
const held = new Map<string, number>();

/**
 * A thread's picker is mounted (its header is drawn). The returned release closes the thread's
 * picker a frame later unless a picker for it is mounted again by then: a header remounting
 * as the thread's tab draws keeps an opening asked for meanwhile.
 */
export function holdMovePicker(threadId: string): () => void {
  held.set(threadId, (held.get(threadId) ?? 0) + 1);
  return () => {
    const n = (held.get(threadId) ?? 1) - 1;
    if (n > 0) held.set(threadId, n);
    else held.delete(threadId);
    requestAnimationFrame(() => {
      if (!held.has(threadId)) closeMovePicker(threadId);
    });
  };
}

export function closeMovePicker(threadId?: string): void {
  useMovePickerStore.setState((s) => (threadId === undefined || s.open === threadId ? { open: null } : s));
}

/**
 * Moves the thread: hands the keyboard to the thread's prompt, closes the picker, shows
 * "Moving to <name>…" in the crumb until the daemon answers (its pending_move takes over
 * from there), then invokes thread.move with `args` (lib/move moveArgs). A refusal is the
 * usual failure toast with the daemon's words and the thread stays where it was; the
 * prompt takes the keyboard back if it fell to the body meanwhile. The daemon's collision
 * hints are toasted as warnings, as after a new thread. Resolves whether the call succeeded.
 */
export async function moveThread(threadId: string, args: Record<string, string>, name: string): Promise<boolean> {
  focusMovedThreadPrompt(threadId);
  useMovePickerStore.setState((s) => ({ open: s.open === threadId ? null : s.open, sending: { ...s.sending, [threadId]: name } }));
  try {
    const res = await runCommandForResult(MOVE_COMMAND, args, { ctx: getUiContext({ kind: "thread", id: threadId }), quiet: true });
    for (const w of res?.warnings ?? []) notify({ level: "warning", title: "Moved with a warning", description: w });
    if (res === null && focusDropped()) focusMovedThreadPrompt(threadId);
    return res !== null;
  } finally {
    // An opening asked for meanwhile (openMovePicker from a menu or the CLI) does not pop
    // the popover open by itself once the crumb is a trigger again.
    useMovePickerStore.setState((s) => {
      const { [threadId]: _done, ...rest } = s.sending;
      return { sending: rest, open: s.open === threadId ? null : s.open };
    });
  }
}
