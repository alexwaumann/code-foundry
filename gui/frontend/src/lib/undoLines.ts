/**
 * What a turn's changes row (components/thread/ChangesRow) draws, worked out from its changes
 * items (api/undoChanges) and the window's undo list (stores/undos): one line per change, and
 * what its right-hand slot holds. The button, "Undone" and the time share that slot, so a line
 * keeps its height and width whichever it shows.
 */
import type { LucideIcon } from "lucide-react";
import { AlarmClock, Archive, CircleDot, FolderMinus, FolderPlus, MoveRight, Palette, Pencil, Pin, RotateCcw, SpellCheck, Trash2 } from "lucide-react";
import type { ChangeView, ChangesView } from "@/api/undoChanges";
import type { UndoView } from "@/api/undo";

/** More than this many changes in a turn fold into "Made N changes" with Undo all. */
export const CHANGES_UNFOLDED = 3;

/** A turn's changes, the oldest first, across its items, each undo once; and how many the daemon no longer lists. */
export function mergeChanges(items: readonly (ChangesView | undefined)[]): { entries: ChangeView[]; dropped: number } {
  const seen = new Set<string>();
  const entries: ChangeView[] = [];
  let dropped = 0;
  for (const c of items) {
    if (!c) continue;
    dropped += c.dropped;
    for (const e of c.entries) {
      if (!e.undoId || seen.has(e.undoId)) continue;
      seen.add(e.undoId);
      entries.push(e);
    }
  }
  return { entries, dropped };
}

/**
 * What a line's right-hand slot shows, and what it says beside its label:
 * - "undo": the button, while the window's undo list has it;
 * - "undone": its undo put everything back, whoever pressed it, or what it puts back is as
 *   before the change again;
 * - "time": when it was made, once its undo is gone (used elsewhere, run out, moved on) or can
 *   no longer put back what it would (`why`, beside the label); and before the list's first
 *   value, which the window has as it starts, so a line does not offer what it cannot check.
 */
export type LineState = { slot: "undo"; undo: UndoView } | { slot: "undone" } | { slot: "time"; why?: string };

export function lineState(e: ChangeView, list: readonly UndoView[] | null): LineState {
  if (e.undone) return { slot: "undone" };
  if (list === null) return { slot: "time" };
  const u = list.find((x) => x.id === e.undoId);
  if (!u) return { slot: "time" };
  switch (u.stands) {
    case "as-before":
      return { slot: "undone" };
    case "moved":
      return { slot: "time" };
    case "gone":
      return { slot: "time", why: u.why ?? "it can no longer be put back" };
    default:
      return { slot: "undo", undo: u };
  }
}

/**
 * A line's icon, from the last word of the verb that made it (workspace.rename: rename). By the
 * action rather than by the command, so that a new verb draws without a change here; an action
 * not listed gets the neutral dot.
 */
const ICONS: Record<string, LucideIcon> = {
  rename: Pencil,
  edit: Pencil,
  set: Pencil,
  remove: FolderMinus,
  add: FolderPlus,
  create: FolderPlus,
  delete: Trash2,
  archive: Archive,
  unarchive: RotateCcw,
  restore: RotateCcw,
  move: MoveRight,
  // The icons the app shows these by elsewhere: the sidebar's snooze and pin, dictation's
  // learning toast, a theme.
  snooze: AlarmClock,
  pin: Pin,
  learn: SpellCheck,
  save: Palette,
};

export function changeIcon(command: string): LucideIcon {
  const verb = command.slice(command.lastIndexOf(".") + 1);
  const action = verb.split(/[-_]/)[0] ?? verb;
  return ICONS[action] ?? CircleDot;
}

/** The fold's title: "Made 7 changes", counting those the daemon no longer lists. */
export function madeLabel(n: number): string {
  return n === 1 ? "Made 1 change" : `Made ${String(n)} changes`;
}
