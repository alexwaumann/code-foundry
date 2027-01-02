/**
 * The Undo of a line in a thread's changes row (components/thread/ChangesRow). What a run put back
 * comes back on the line itself: the daemon marks it undone, or notes what it left and why
 * (internal/command/undo_lines.go), on every copy of the thread. So a press here shows no toast.
 * What the daemon cannot note, a failure before the way back ran (the daemon unreachable, the
 * command refused), is kept here until the next try, in this window only. A "no such undo" answer
 * (used elsewhere, run out) says nothing: the line then reads what the daemon kept.
 */
import { create } from "zustand";
import { isNotFound } from "@/api/errors";
import { runCommandForResult } from "./commands";

interface UndoLinesSlice {
  /** Why the last press of an undo's line failed before the way back ran, by undo id. */
  failed: Record<string, string>;
  /** The undos whose run is under way, by undo id. */
  running: Record<string, true>;
  /** What the last Undo all of a row could not take back, by row key: how many. */
  short: Record<string, number>;
}

export const useUndoLinesStore = create<UndoLinesSlice>()(() => ({ failed: {}, running: {}, short: {} }));

const without = <T,>(m: Record<string, T>, k: string): Record<string, T> => {
  if (!(k in m)) return m;
  const { [k]: _, ...rest } = m;
  return rest;
};

/**
 * What undo.run for one line came to: "ran" (the way back put everything back), "left" (it put
 * back some or nothing, and the line says what it left and why), "failed" (it did not run, and the line says why, or reads what the daemon kept), or
 * "declined" (the user said no to what it asked).
 */
export type LineRun = "ran" | "left" | "failed" | "declined";

/** Takes back the change of undo id, whose label names it in what it asks. */
export async function undoLine(id: string): Promise<LineRun> {
  useUndoLinesStore.setState((s) => ({ failed: without(s.failed, id), running: { ...s.running, [id]: true } }));
  const out = { failed: false };
  try {
    const res = await runCommandForResult("undo.run", { undo: id }, {
      undo: true,
      quiet: true,
      expected: () => true,
      onError: (why, err) => {
        out.failed = true;
        if (!isNotFound(err)) useUndoLinesStore.setState((s) => ({ failed: { ...s.failed, [id]: why } }));
      },
    });
    if (res) return res.exitCode ? "left" : "ran";
    return out.failed ? "failed" : "declined";
  } finally {
    useUndoLinesStore.setState((s) => ({ running: without(s.running, id) }));
  }
}

/**
 * Undo all of a row: each of ids, given the oldest first, taken back the newest first, as an
 * editor's undo goes back; after one the user declined, no more. How many it could not take back,
 * or that it did not try, the row then says, and each line why.
 */
export async function undoLines(rowKey: string, ids: readonly string[]): Promise<number> {
  useUndoLinesStore.setState((s) => ({ short: without(s.short, rowKey) }));
  let short = 0;
  const todo = [...ids].reverse();
  for (const [i, id] of todo.entries()) {
    const ran = await undoLine(id);
    if (ran === "ran") continue;
    short += ran === "declined" ? todo.length - i : 1;
    if (ran === "declined") break;
  }
  if (short > 0) useUndoLinesStore.setState((s) => ({ short: { ...s.short, [rowKey]: short } }));
  return short;
}
