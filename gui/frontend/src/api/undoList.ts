import type { DaemonConnection } from "./endpoint";
import { follow } from "./reads";
import type { Heartbeat } from "./stream";
import { toUndoView, type UndoView } from "./undo";

/** undo.list followed: the undos that the user may still take back, the newest first. */
export function watchUndos(signal: AbortSignal, conn?: DaemonConnection): AsyncGenerator<UndoView[] | Heartbeat> {
  return follow("undo.list", {}, (r) => r.items.map(toUndoView), signal, { conn, cleared: () => [] });
}
