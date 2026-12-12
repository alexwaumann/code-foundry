import type { AgentRunView } from "@/api/agents";
import { agentName } from "./agents";
import type { WorkerLine } from "./threadTimeline";

/** Only the fields that affect the parent timeline. Activity and token deltas belong to the run's view. */
export interface WorkerAgent {
  id: string;
  name: string;
  call: string;
  note: string;
  start: number;
  resumed: number | null;
  end: number | null;
  duration: number | null;
  state: "working" | "finished" | "failed" | "asks" | "needs";
}

/** Nested runs belong to their own parent. Keep unplaceable calls in the ordinary work log. */
export function workerAgent(run: AgentRunView, callTime: number | null, pending?: "asks" | "needs"): WorkerAgent | null {
  const start = run.startedAtMs ?? callTime ?? run.resumedAtMs;
  if (!run.id || run.spawnDepth > 1 || run.parentId || run.status === "unknown" || start === null) return null;
  const running = run.status === "running";
  const duration = !running && run.durationMs > 0 ? run.durationMs : null;
  return {
    id: run.id,
    name: agentName(run),
    call: run.toolUseId,
    note: run.noteItemId,
    start,
    resumed: run.resumedAtMs,
    end: running ? null : (run.endedAtMs ?? start + (duration ?? 0)),
    duration,
    state: running ? (pending ?? "working") : run.status === "failed" ? "failed" : "finished",
  };
}

/**
 * A run belongs to each user turn it overlaps. The next message freezes the line, including
 * its clock. Never use a later resume time or the final duration in an earlier snapshot.
 */
export function agentLine(run: WorkerAgent, start: number | null, end: number | null): WorkerLine | null {
  if (end !== null && run.start >= end) return null;
  if (start !== null && run.start < start && run.end !== null && run.end <= start) return null;
  const running = run.end === null || (end !== null && run.end > end);
  const resumed = run.resumed !== null && (end === null || run.resumed < end);
  return {
    id: run.id,
    agent: { name: run.name, duration: running ? null : run.duration },
    state: running && end !== null ? "working" : run.state,
    since: resumed ? run.resumed : run.start,
    until: running ? end : run.end,
  };
}
