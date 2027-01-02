/**
 * The daemon's undos in this window (internal/store/undo). The window that made a change offers
 * its answer's undo in the Undo toast (stores/undoToast.ts), with cmd+z while it shows: a command
 * this window ran for the user (stores/commands.ts watchCommands) and a page's act after the user's
 * click in it, which the window relays (stores/bridgeHost.ts, components/plugin/frontendAction.ts).
 * Every window follows undo.list once, and the toast goes when its undo leaves the list: it was
 * taken back elsewhere, or ran out.
 */
import { create } from "zustand";
import { invalidateOnTransportError } from "@/api/endpoint";
import { runStream } from "@/api/stream";
import type { UndoView } from "@/api/undo";
import { watchUndos } from "@/api/undoList";
import { notify } from "@/lib/notify";
import { commandSuccessNotice, runCommandForResult, watchCommands } from "./commands";
import { showUndoToast } from "./undoToast";

interface UndosSlice {
  /** The undos that the user may still take back, the newest first; null before the first value. */
  list: readonly UndoView[] | null;
}

export const useUndosStore = create<UndosSlice>()(() => ({ list: null }));

/** The undo that this window's toast offers, and whether undo.list has had it yet. */
let offered: { id: string; listed: boolean; withdraw: () => void } | null = null;

/** Offers u in the Undo toast, in place of the one showing. */
export function offerUndo(u: UndoView): void {
  // The change is done, as the draft's Undo toast says (stores/compose.ts).
  const withdraw = showUndoToast({
    level: "success",
    title: u.label,
    ...(u.loses && { description: u.loses }),
    undo: () => void takeBack(u),
    onClose: () => {
      if (offered?.id === u.id) offered = null;
    },
  });
  offered = { id: u.id, listed: listed(u.id), withdraw };
}

const listed = (id: string): boolean => useUndosStore.getState().list?.some((u) => u.id === id) ?? false;

/**
 * undo.run for u: what it asks is asked as any command's question is. Where it put back only some
 * of the change, a toast says what it left.
 */
async function takeBack(u: UndoView): Promise<void> {
  const res = await runCommandForResult("undo.run", { undo: u.id }, { undo: true, quiet: true });
  if (res?.exitCode) notify({ level: "warning", ...commandSuccessNotice(u.label, res.message) });
}

/** A new value of undo.list: the toast goes once its undo, which the list had, is out of it. */
function heard(list: UndoView[]): void {
  useUndosStore.setState({ list });
  if (!offered) return;
  // The answer may come before the list has the undo: only one that was listed has left it.
  if (list.some((u) => u.id === offered?.id)) offered.listed = true;
  else if (offered.listed) {
    offered.withdraw();
    offered = null;
  }
}

/** Starts following undo.list and offering the undos of the commands this window runs; returns the stop. */
export function startUndos(): () => void {
  const stopWatch = runStream<UndoView[]>({
    open: (signal) => watchUndos(signal),
    onEvent: heard,
    onError: invalidateOnTransportError,
  });
  const stopOffers = watchCommands(() => (res) => {
    if (!res.undo) return false;
    offerUndo(res.undo);
    return true; // the toast says what the command did
  });
  return () => {
    stopWatch();
    stopOffers();
    useUndosStore.setState({ list: null });
  };
}
