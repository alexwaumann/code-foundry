import { formatClock } from "@/lib/snooze";
import { useUndosStore } from "@/stores/undos";
import { pickRow, type PickKind } from "./kind";

/**
 * A change that the user may still take back (undo.list), the newest first: what it did, and until
 * when as muted text. It is a value, not something a page shows, so it is never in front.
 */
export const undoPick: PickKind = {
  placeholder: "Search changes…",
  inFront: () => false,
  rows: () => (useUndosStore.getState().list ?? []).map((u) => pickRow(u.id, u.label, u.expiresAtMs === undefined ? "" : `until ${formatClock(u.expiresAtMs)}`)),
};
