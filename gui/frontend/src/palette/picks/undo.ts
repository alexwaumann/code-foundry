import { formatClock } from "@/lib/snooze";
import { useUndosStore } from "@/stores/undos";
import { pickRow, type PickKind } from "./kind";

/**
 * A change that the user may take back now (undo.list), the newest first: what it did, and until
 * when as muted text. One that lasts as long as what it puts back is offered only while that
 * stands as the change left it: moved on, back already or gone, undo.run would refuse it. With
 * none left, Undo… is not offered. It is a value, not something a page shows, so it is never in
 * front.
 */
export const undoPick: PickKind = {
  placeholder: "Search changes…",
  inFront: () => false,
  rows: () =>
    (useUndosStore.getState().list ?? [])
      .filter((u) => u.stands === undefined || u.stands === "as-left")
      .map((u) => pickRow(u.id, u.label, u.expiresAtMs === undefined ? "" : `until ${formatClock(u.expiresAtMs)}`)),
};
