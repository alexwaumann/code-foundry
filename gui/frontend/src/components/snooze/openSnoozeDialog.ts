/**
 * The Snooze until dialog (./SnoozeDialog.tsx) as a call opens it: "Pick a date and time…" in the
 * snooze menus (one thread, or the sidebar's selection), the palette's Snooze, a chord or the menu
 * bar's Snooze…, and a caller's thread.snooze with ask.
 */
import { isSnoozed } from "@/lib/snooze";
import { defineDialog } from "@/lib/openDialog";
import { openAskedDialog, showAsked } from "@/stores/askedOpenDialog";
import { unsnoozeThread } from "@/stores/threadActions";
import { useThreadsStore } from "@/stores/threads";
import { SnoozeUntilDialog } from "./SnoozeDialog";

/** The window's Snooze until dialog, for one thread or one selection at a time. */
export const SnoozeUntil = defineDialog(SnoozeUntilDialog);

/**
 * Opens the dialog for threads (several: the sidebar's selection). Deferred, so the menu that
 * picked "Pick a date and time…" finishes closing (and handing focus back) before the dialog takes it.
 */
export function openSnoozeDialogFor(ids: readonly string[]): void {
  const first = ids[0];
  if (first === undefined) return;
  queueMicrotask(() => {
    void showAsked(SnoozeUntil, { threadId: first, ids: ids.length === 1 ? [] : [...ids], untilMs: null, asked: null }, null);
  });
}

/** Opens the dialog for a thread, deferred as openSnoozeDialogFor. */
export function openSnoozeDialog(threadId: string): void {
  openSnoozeDialogFor([threadId]);
}

/**
 * thread.snooze's presenter (the palette, a chord, the menu bar's Snooze…): a snoozed or saved thread is
 * unsnoozed, any other opens the dialog, since the command needs a time the palette would not ask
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

/**
 * thread.snooze with ask (its ShowView): the dialog for the threads the call names, on the time it
 * gave. A caller that waits names this window (stores/askedOpenDialog.ts).
 */
export function presentAskedSnooze(params: Readonly<Record<string, string>> | undefined): void {
  const ids = (params?.thread ?? "").split(",").filter(Boolean);
  const at = Number(params?.at ?? "");
  openAskedDialog(params, SnoozeUntil, (asked) => {
    const first = ids[0];
    if (first === undefined) return "the call named no thread to snooze";
    return { threadId: first, ids: ids.length === 1 ? [] : ids, untilMs: at > 0 ? at : null, asked };
  });
}
