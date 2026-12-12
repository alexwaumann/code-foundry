import { useMemo } from "react";
import { spaceTabs } from "@/shell/linked";
import { useLayoutStore } from "@/stores/layout";
import { useThreadsStore } from "@/stores/threads";
import type { PrRef } from "@/surfaces/pullrequestTarget";
import { samePullRequest } from "./model";

/**
 * The threads with a tab in the current space (the shell's layout, not the sidebar), in the
 * panes' order, each once: the rows of Link to thread. One string in the selector, so the
 * menu re-renders only when that list changes.
 */
export function useSpaceThreads(): readonly string[] {
  const joined = useLayoutStore((s) => [...new Set(spaceTabs(s, s.currentSpaceId).flatMap((t) => (t.kind === "thread" && t.thread ? [t.thread] : [])))].join("\n"));
  return useMemo(() => (joined ? joined.split("\n") : []), [joined]);
}

/** Whether a thread's linked pull requests include ref (any case of the slug). */
export function links(byId: ReturnType<typeof useThreadsStore.getState>["byId"], threadId: string, ref: PrRef): boolean {
  return (byId[threadId]?.linkedPullRequests ?? []).some((l) => samePullRequest(l, ref));
}

export function useLinks(threadId: string, ref: PrRef): boolean {
  return useThreadsStore((s) => links(s.byId, threadId, ref));
}
