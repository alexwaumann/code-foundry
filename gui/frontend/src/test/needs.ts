import type { ThreadNeedView, ThreadView } from "@/api/threads";
import { ThreadStatus } from "@/gen/codefoundry/v1/thread_lifecycle_pb";
import { threadNeeds } from "../../mock/needs";

/**
 * What a thread needs the user for is the daemon's (ThreadView.needs), so a fixture built from a
 * status alone needs nothing. These give fixtures what the daemon would send with them.
 */

/** A ThreadView with the needs the daemon would send for its status (mock/needs.ts, the daemon's rule); one that names its needs keeps them. */
export function withNeeds(v: ThreadView): ThreadView {
  if (v.needs !== undefined) return v;
  const at = (ms: number | null | undefined) => (ms == null ? null : new Date(ms));
  const n = threadNeeds({
    status: v.status === "attention" ? ThreadStatus.NEEDS_ATTENTION : ThreadStatus.IDLE,
    statusReason: v.statusReason,
    transcriptMissing: v.transcriptMissing === true,
    archivedAt: at(v.archivedAtMs),
    snoozedUntil: at(v.snoozedUntilMs),
    savedAt: at(v.savedAtMs),
  });
  if (n.needs === "") return v;
  return { ...v, needs: n.needs as ThreadNeedView, ...(n.needsAnswer ? { needsAnswer: true as const } : {}) };
}

/** A thread of Ember's board (a task's worker or one of its team) as needs it, the way withNeeds does a ThreadView. */
export function withWorkerNeeds<T extends WorkerNeeds>(v: T): T & Pick<WorkerNeeds, "needs" | "needsAnswer"> {
  if (v.needs !== undefined) return v;
  const at = new Date(0);
  const n = threadNeeds({
    status: v.status === "attention" ? ThreadStatus.NEEDS_ATTENTION : ThreadStatus.IDLE,
    statusReason: v.statusReason,
    transcriptMissing: false,
    archivedAt: v.archived === true ? at : null,
    snoozedUntil: null,
    savedAt: v.saved === true ? at : null,
  });
  if (n.needs === "") return v;
  return { ...v, needs: n.needs as ThreadNeedView, ...(n.needsAnswer ? { needsAnswer: true as const } : {}) };
}

interface WorkerNeeds {
  status: ThreadView["status"];
  statusReason: string;
  archived?: boolean;
  saved?: boolean;
  needs?: ThreadNeedView;
  needsAnswer?: true;
}

/** Sidebar list rows (lib/tree.ts ListThread) as the daemon's needs place them: an ask, a finished turn not seen, a call that does not block. */
export const ASK = { group: "prompt", needs: "question", needsAnswer: true } as const;
export const DONE = { group: "done", needs: "done" } as const;
export const CALL = { group: "prompt", needs: "woke" } as const;
