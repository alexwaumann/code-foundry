import { create } from "zustand";
import { registerOwnDialog } from "./confirm";
import { isSnoozed } from "@/lib/snooze";
import { answerAsked, askedArgs, onAskedClose, type AskedDialog } from "./askedDialog";
import { runCommandForResult } from "./commands";
import { THREAD_COMMANDS, threadContext, unsnoozeThread } from "./threadActions";
import { useThreadsStore } from "./threads";

/**
 * The custom snooze dialog ("Pick a date and time…" in the snooze menus,
 * components/snooze/SnoozeDialog.tsx): which thread it snoozes. The dialog invokes
 * thread.snooze itself (snoozeThread; given several threads from the sidebar's selection, one
 * thread.snooze a,b,c: stores/bulkThreadActions.ts); it adds no user action of its own.
 */
interface SnoozeDialogState {
  open: boolean;
  threadId: string;
  /** The sidebar's selection when it snoozes several threads at once (the first is `threadId`); [] for one. */
  ids: readonly string[];
  /** Incremented on every open, so the dialog's body starts fresh. */
  seq: number;
  /** The time the call that opened it gave (thread.snooze --at with ask), which it starts on. */
  untilMs: number | null;
  /** The caller's ask that waits for the dialog (stores/askedDialog). */
  asked: AskedDialog | null;
}

export const useSnoozeDialogStore = create<SnoozeDialogState>()(() => ({ open: false, threadId: "", ids: [], seq: 0, untilMs: null, asked: null }));
// A page's guarded question waits while it is open, as for the app's other dialogs.
registerOwnDialog(useSnoozeDialogStore, (s) => s.open);

/** What a call of thread.snooze with ask gave the dialog. */
export interface SnoozeAsk {
  untilMs?: number;
  asked?: AskedDialog | null;
}

/**
 * Opens the dialog for a thread. Deferred, so the menu that picked "Pick a date and time…"
 * finishes closing (and handing focus back) before the dialog takes it.
 */
export function openSnoozeDialog(threadId: string, ask: SnoozeAsk = {}): void {
  openFor(threadId, [], ask);
}

/** Opens the dialog for several threads (the sidebar's bulk menu), deferred as openSnoozeDialog. False for none. */
export function openSnoozeDialogFor(ids: readonly string[], ask: SnoozeAsk = {}): boolean {
  const first = ids[0];
  if (first === undefined) return false;
  openFor(first, ids.length === 1 ? [] : [...ids], ask);
  return true;
}

function openFor(threadId: string, ids: readonly string[], { untilMs, asked = null }: SnoozeAsk): void {
  queueMicrotask(() => {
    // An ask it was open for is answered: the user opened it for something else.
    declineSnoozeAsk();
    useSnoozeDialogStore.setState((s) => ({ open: true, threadId, ids, seq: s.seq + 1, untilMs: untilMs ?? null, asked }));
    onAskedClose(asked, () => {
      if (useSnoozeDialogStore.getState().asked === asked) useSnoozeDialogStore.setState({ open: false, asked: null });
    });
  });
}

/** Closes the dialog: the user's Cancel, Escape or a click outside, which a caller's ask hears as declined. */
export function closeSnoozeDialog(): void {
  declineSnoozeAsk();
  useSnoozeDialogStore.setState({ open: false });
}

function declineSnoozeAsk(): void {
  const { asked } = useSnoozeDialogStore.getState();
  if (!asked) return;
  useSnoozeDialogStore.setState({ asked: null });
  answerAsked(asked, "declined");
}

/**
 * The dialog's Snooze or Save for later when a caller's ask opened it: one thread.snooze of its
 * threads whose result answers the caller. The dialog stays open until it succeeds, so that a
 * refusal (toasted) leaves the caller waiting on what the user does next. Resolves whether it ran.
 */
export async function snoozeForAsk(args: { at: string } | { save: "true" }): Promise<boolean> {
  const s = useSnoozeDialogStore.getState();
  const ids = s.ids.length > 0 ? s.ids : [s.threadId];
  const res = await runCommandForResult(THREAD_COMMANDS.snooze, { ...args, thread: ids.join(","), ...askedArgs(s.asked) }, { ctx: threadContext(s.threadId), inView: true });
  if (res === null || res.batch?.failed.length) return false;
  if (useSnoozeDialogStore.getState().asked === s.asked) useSnoozeDialogStore.setState({ open: false, asked: null });
  return true;
}

/**
 * thread.snooze's presenter (the palette, a chord, the menu bar's Snooze…): a snoozed or saved thread is
 * unsnoozed, any other opens the custom dialog (which offers Save for later too), since the command needs a time the palette would not ask
 * for (until is optional, so it is not prompted). False without such a thread, so the
 * command falls back to its default presentation.
 */
export function presentSnooze(threadId: string): boolean {
  const s = useThreadsStore.getState().byId[threadId];
  if (!s) return false;
  if (isSnoozed(s)) void unsnoozeThread(threadId);
  else openSnoozeDialog(threadId);
  return true;
}
