/**
 * What a thread, or a plugin's page in its tab, changed on its own in a turn, each with its undo
 * (ChangesItem; internal/store/thread changes.go). The window draws them under the turn's reply
 * (components/thread/ChangesRow), where the user takes one back.
 */
import type { ChangesItem } from "@/gen/codefoundry/v1/thread_pb";
import { ms } from "./timestamp";

export interface ChangeView {
  /** What undo.run takes. */
  undoId: string;
  /** The verb that made it. */
  command: string;
  /** What it did, as the undo says it. */
  label: string;
  /** What its undo does not put back, said before the press; "" for nothing. */
  loses: string;
  /** What the user knows the page by whose own act it was; "" for the thread's. */
  page: string;
  /** When it was made (epoch ms); null when unknown. */
  madeAtMs: number | null;
  /** Until when its undo can be used; null for one that lasts as long as what it puts back. */
  expiresAtMs: number | null;
  /** Its undo put everything back, whoever used it. */
  undone: boolean;
  /** What the last use of its undo said when it did not put everything back; "" otherwise. */
  note: string;
}

export interface ChangesView {
  entries: readonly ChangeView[];
  /** How many older changes of the turn are no longer listed. */
  dropped: number;
}

export function toChangesView(c: ChangesItem): ChangesView {
  return {
    entries: c.entries.map((e) => ({
      undoId: e.undoId, command: e.command, label: e.label, loses: e.loses, page: e.page, madeAtMs: ms(e.madeAt), expiresAtMs: ms(e.expiresAt), undone: e.undone, note: e.note,
    })),
    dropped: c.dropped,
  };
}
