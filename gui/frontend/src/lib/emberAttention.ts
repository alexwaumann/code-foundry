import type { ThreadView } from "@/api/threads";
import type { ThreadsData } from "@/stores/threads";
import { budgetStop } from "./ember";
import { createdUnder } from "./inSidebar";
import { isActionableAsk, statusKind } from "./thread";

export const EMBER_INTERRUPTIONS = "ember.interruptions";
export type Interruptions = "decisions" | "grouped" | "frequent";

export function interruptions(value: string | undefined): Interruptions {
  return value === "decisions" || value === "frequent" ? value : "grouped";
}

function needsInput(t: ThreadView): boolean {
  // A stopped worker may still carry the reason for a prompt that died with it.
  return t.status === "attention" && (budgetStop(t) !== null || (t.state !== "disconnected" && t.state !== "closing" && isActionableAsk(t)));
}

/** A whole team has one Dock slot. Read the thread list so even a collapsed
 * sidebar and a team beyond the board's ten named workers get decisions.
 * Worker finishes and progress belong to Ember, never to the user's Dock. */
export function emberAttention({ byId, order }: ThreadsData, id: string): "idle" | "input" | "reply" {
  const resident = byId[id];
  if (!resident || resident.transcriptMissing) return "idle";
  if (needsInput(resident)) return "input";
  for (const worker of order) {
    const t = byId[worker];
    if (t?.createdBy && t.archivedAtMs === null && !t.transcriptMissing && needsInput(t) && createdUnder(byId, worker, id)) return "input";
  }
  return statusKind(resident) === "done" ? "reply" : "idle";
}
