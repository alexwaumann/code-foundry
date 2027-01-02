/**
 * What a change took, as the daemon offers to take it back (internal/store/undo): the undo in a
 * command's answer (InvokeCommandResponse.undo_json) and the undos of the events stream's undo
 * source (UndoEvent). undo.run takes one back.
 */
import { timestampMs } from "@bufbuild/protobuf/wkt";
import type { UndoEvent } from "@/gen/codefoundry/v1/undo_pb";
import type { UndoItem, UndoStands } from "@/pagelib/operations";

export interface UndoView {
  /** What undo.run takes. */
  id: string;
  /** What the change did, as the toast says it. */
  label: string;
  /** The button's words. */
  action: string;
  /** What taking it back does not put back; absent for nothing. */
  loses?: string;
  /** Until when it can be taken back; absent while it lasts as long as what it puts back. */
  expiresAtMs?: number;
  /** For one that lasts as long as what it puts back: whether that stands as the change left it, and else why. */
  stands?: UndoStands;
  why?: string;
}

/** The fields that an answer's undo and an item of undo.list have alike (pageapi.Undo). */
type UndoRecord = Pick<UndoItem, "undoId" | "label" | "action" | "loses" | "expiresAt">;

export function toUndoView(u: UndoRecord): UndoView {
  const at = u.expiresAt ? Date.parse(u.expiresAt) : NaN;
  return { id: u.undoId, label: u.label, action: u.action || "Undo", ...(u.loses && { loses: u.loses }), ...(Number.isFinite(at) && { expiresAtMs: at }) };
}

/** An answer's undo, from its JSON; undefined for none, or one that this window cannot read. */
export function undoOf(json: string): UndoView | undefined {
  if (!json) return undefined;
  try {
    const u = JSON.parse(json) as Partial<UndoRecord> | null;
    return u && typeof u.undoId === "string" && u.undoId !== "" ? toUndoView({ label: "", action: "", ...u, undoId: u.undoId }) : undefined;
  } catch {
    return undefined;
  }
}

const STANDS: readonly string[] = ["as-left", "as-before", "moved", "gone"] satisfies UndoStands[];
const isStands = (s: string): s is UndoStands => STANDS.includes(s);

/** The undo source's event: every undo the user may still take back, the newest first. */
export function toUndoEventView(e: UndoEvent): UndoView[] {
  return e.undos.map((u) => ({
    id: u.id, label: u.label, action: u.action || "Undo", ...(u.loses && { loses: u.loses }), ...(u.expiresAt && { expiresAtMs: timestampMs(u.expiresAt) }),
    ...(isStands(u.stands) && { stands: u.stands }), ...(u.why && { why: u.why }),
  }));
}
