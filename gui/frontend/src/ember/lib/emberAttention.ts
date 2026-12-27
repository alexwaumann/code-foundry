import type { ThreadView } from "@/api/threads";
import type { ThreadsData } from "@/stores/threads";
import { createdUnder } from "@/lib/inSidebar";

export const EMBER_INTERRUPTIONS = "ember.interruptions";
export type Interruptions = "decisions" | "grouped" | "frequent";

export function interruptions(value: string | undefined): Interruptions {
  return value === "decisions" || value === "frequent" ? value : "grouped";
}

/** What the team waits on the user for: a budget stop, or an ask whose process still runs. */
function needsInput(t: ThreadView): boolean {
  // A stopped worker may still carry the need of a prompt that died with it.
  return t.needs === "budget" || (t.needsAnswer === true && t.state !== "disconnected" && t.state !== "closing");
}

/** A whole team has one Dock slot. Read the thread list so even a collapsed
 * sidebar and a team beyond the board's ten named workers get decisions.
 * Worker finishes and progress belong to Ember, never to the user's Dock. */
export function emberAttention({ byId, order }: ThreadsData, id: string): "idle" | "input" | "reply" {
  // Ember without its conversation has no team to speak for. The daemon gives no need to an
  // archived worker, nor to one whose transcript is gone.
  const resident = byId[id];
  if (!resident || resident.transcriptMissing) return "idle";
  if (needsInput(resident)) return "input";
  for (const worker of order) {
    const t = byId[worker];
    if (t?.createdBy && needsInput(t) && createdUnder(byId, worker, id)) return "input";
  }
  return resident.needs === "done" ? "reply" : "idle";
}
