/**
 * The daemon's undos in this window (internal/store/undo). The window that made a change offers
 * its answer's undo in the Undo toast (stores/undoToast.ts), with cmd+z while it shows: a command
 * this window ran for the user (stores/commands.ts watchCommands) and a page's act after the user's
 * click in it, which the window relays (stores/bridgeHost.ts, components/plugin/frontendAction.ts).
 * Every window has the list on its one events stream (the undo source, stores/events.ts), and the
 * toast goes when its undo leaves the list: it was taken back elsewhere, or ran out. While a
 * thread's name field is open, an undo waits to be offered until it closes: nothing shows up
 * beside the name being typed. A command's own corner of the window may draw the toast in its own
 * words (lookUndos: an archive, stores/putAwayUndo.ts), and what only the window keeps of a change
 * (an archived thread's tab and draft) comes back after this window's undo.run of it (whenUndone).
 */
import type { ReactNode } from "react";
import { create } from "zustand";
import type { UiContextView } from "@/api/command";
import type { UndoView } from "@/api/undo";
import { topModal } from "@/lib/modalFocus";
import { notify, type NoticeButton, type NoticeLevel } from "@/lib/notify";
import type { ThreadBatch } from "@/lib/threadBatch";
import { commandSuccessNotice, runCommandForResult, watchCommands, type CommandResult } from "./commands";
import { useUiStore } from "./ui";
import { showUndoToast } from "./undoToast";

interface UndosSlice {
  /** The undos that the user may still take back, the newest first; null before the first value. */
  list: readonly UndoView[] | null;
}

export const useUndosStore = create<UndosSlice>()(() => ({ list: null }));

/** The undo that this window's toast offers, and whether undo.list has had it yet. */
let offered: { id: string; listed: boolean; withdraw: () => void } | null = null;

/**
 * How the Undo toast is offered. `madeIn`: the dialog the change was made in (UndoToast.madeIn); a
 * page's act leaves it out. `title`, `level` and `icon`: how a window that knows more than the
 * daemon's label draws its own change, as dictation's learning names the words, which the label
 * leaves out because it goes to every stream and into undo.list. They are drawn in the toast only,
 * never kept or logged; the way back and cmd+z stay the undo's own, and what taking it back says
 * keeps the label. `description` and `position` go with them: what the toast says under the title
 * in place of what the undo loses, and its corner.
 */
export interface UndoOffer {
  madeIn?: Element | null;
  title?: string;
  level?: NoticeLevel | "neutral";
  icon?: ReactNode;
  description?: ReactNode;
  position?: "bottom-left";
  /** Buttons after Undo (Go to space). */
  more?: readonly NoticeButton[];
  /** A call on several threads that some refused: the toast says how many, and Undo takes back the rest. */
  batch?: ThreadBatch;
}

/** An undo that waits for the name field to close, whether undo.list has had it, and the end of that wait. */
let waiting: { u: UndoView; listed: boolean; stop: () => void } | null = null;

/** Offers u in the Undo toast, in place of the one showing; once no thread's name field is open. */
export function offerUndo(u: UndoView, how: UndoOffer = {}): void {
  waiting?.stop();
  waiting = null;
  if (useUiStore.getState().renamingThreadId === null) {
    show(u, how);
    return;
  }
  const stop = useUiStore.subscribe((s) => {
    if (s.renamingThreadId !== null) return;
    const w = waiting;
    stop();
    waiting = null;
    // Taken back elsewhere or run out meanwhile (listed, and left the list): nothing is left to offer.
    if (w && (!w.listed || listed(u.id))) show(u, how);
  });
  waiting = { u, listed: listed(u.id), stop };
}

function show(u: UndoView, { madeIn = null, title, level, icon, description = u.loses, position, more, batch }: UndoOffer): void {
  const refused = title === undefined ? batch?.failed[0] : undefined;
  const withdraw = showUndoToast({
    ...(refused && batch
      ? { level: "warning", title: batch.summary, description: refused.error }
      : // The change is done, as the draft's Undo toast says (stores/compose.ts).
        { level: level ?? "success", title: title ?? u.label, ...(description !== undefined && description !== "" && { description }) }),
    ...(icon !== undefined && { icon }),
    ...(position && { position }),
    madeIn,
    undo: () => void takeBack(u),
    ...(more && { more }),
    onClose: () => {
      if (offered?.id === u.id) offered = null;
    },
  });
  offered = { id: u.id, listed: listed(u.id), withdraw };
}

/** What a command's own corner of the window says in the toast of its undo (UndoOffer's words). */
export type UndoLook = Pick<UndoOffer, "title" | "level" | "icon" | "description" | "position">;

/**
 * Draws the toast of the undo of a command this window runs for the user in the window's own
 * words. Called as the command starts, so that it can read the window as it was (as
 * CommandWatcher); it answers, once the command succeeded, the look, or null for the undo's words.
 */
export type UndoLooker = (name: string, args: Readonly<Record<string, string>>, ctx: UiContextView) => ((res: CommandResult) => UndoLook | null) | null;

const lookers = new Set<UndoLooker>();

/** Adds an UndoLooker; returns its removal. */
export function lookUndos(l: UndoLooker): () => void {
  lookers.add(l);
  return () => {
    lookers.delete(l);
  };
}

type Undone = (undoId: string, res: CommandResult) => void;

const undone = new Set<Undone>();

/**
 * Calls fn after an undo.run that this window ran succeeded, whole or in part, from the toast,
 * cmd+z or the palette, with its answer (pageapi.UndoRan in resultJson); returns the stop.
 */
export function whenUndone(fn: Undone): () => void {
  undone.add(fn);
  return () => {
    undone.delete(fn);
  };
}

function tellUndone(undoId: string, res: CommandResult): void {
  for (const fn of undone) fn(undoId, res);
}

const listed = (id: string): boolean => useUndosStore.getState().list?.some((u) => u.id === id) ?? false;

/**
 * undo.run for u: what it asks is asked as any command's question is. Where it put back only some
 * of the change, a toast says what it left; where it put back nothing (used, run out, refused), a
 * toast under the change's own words says why. Only a question the user declined says nothing. The
 * toast's Undo and a theme card's run it.
 */
export async function takeBack(u: UndoView): Promise<void> {
  const res = await runCommandForResult("undo.run", { undo: u.id }, {
    undo: true,
    quiet: true,
    expected: () => true,
    onError: (why) => {
      notify({ level: "error", title: u.label, description: why });
    },
  });
  if (!res) return;
  tellUndone(u.id, res);
  if (res.exitCode) notify({ level: "warning", ...commandSuccessNotice(u.label, res.message) });
}

/** The events stream's undo source: the toast goes once its undo, which the list had, is out of it. */
export function applyUndoEvent(list: UndoView[]): void {
  useUndosStore.setState({ list });
  if (waiting && list.some((u) => u.id === waiting?.u.id)) waiting.listed = true;
  if (!offered) return;
  // The answer may come before the list has the undo: only one that was listed has left it.
  if (list.some((u) => u.id === offered?.id)) offered.listed = true;
  else if (offered.listed) {
    offered.withdraw();
    offered = null;
  }
}

/** Starts offering the undos of the commands this window runs; returns the stop. */
export function startUndos(): () => void {
  const stop = watchCommands((name, args, ctx, opts) => {
    const id = args.undo;
    // The palette's: the toast's own runs past the watchers.
    if (name === "undo.run" && id) {
      return (res) => {
        tellUndone(id, res);
        return false;
      };
    }
    const toast = opts.undoToast;
    if (toast === false) return null;
    // Read as the command starts: a dialog opened while it runs is not the one it was run in.
    const madeIn = topModal();
    const looks = [...lookers].map((l) => l(name, args, ctx)).filter((l) => l !== null);
    return (res) => {
      if (!res.undo) return false;
      const look = looks.map((l) => l(res)).find((l) => l !== null);
      offerUndo(res.undo, { ...(toast?.more && { more: toast.more }), ...(res.batch?.failed.length ? { batch: res.batch } : {}), madeIn, ...look });
      return true; // the toast says what the command did, and what it did not
    };
  });
  return () => {
    stop();
    waiting?.stop();
    waiting = null;
  };
}
