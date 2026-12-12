import type { EmberBoardView } from "@/api/ember";
import type { EmberFollowUpView } from "@/api/emberFollowUps";
import { useNow } from "./clock";

export const FOLLOW_UP_DAY = 86_400_000;

export function followUpStatus(f: EmberFollowUpView, now: number) {
  return f.state === "delivered" && now - f.updatedAtMs >= FOLLOW_UP_DAY ? "archived" : f.state;
}

export function nextFollowUps(board: EmberBoardView | null): readonly EmberFollowUpView[] {
  return (board?.followUps ?? []).filter((f) => f.state === "scheduled")
    .sort((a, b) => a.atMs - b.atMs || a.id.localeCompare(b.id));
}

export function waitingFollowUps(board: EmberBoardView | null) {
  return board?.followUps?.filter((f) => f.state === "needs" || f.state === "missed") ?? [];
}

export function useFollowUpNow() {
  return useNow(60_000);
}
