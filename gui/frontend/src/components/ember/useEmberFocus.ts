import { createContext, useCallback, useMemo, useState } from "react";
import { threadDraftKey, type EmberFocusTarget } from "@/lib/threadDraft";
import { focusCiteTarget, getTimeline } from "@/stores/cite";
import { useDraft } from "@/stores/compose";
import { useDictationStore } from "@/stores/dictation";
import { useEmberStore } from "@/stores/ember";

type Selection = { threadId: string; taskId: string; target?: EmberFocusTarget };

export const EmberFocusContext = createContext<ReturnType<typeof useEmberFocus> | null>(null);

/** The preview belongs to this pane, never to the resident thread or a virtual row.
 * Pin an explicit destination when entering Focus. A board refresh must never
 * retarget an in-progress draft, even if the task moves to another request. */
export function useEmberFocus(threadId: string, enabled: boolean) {
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const reveal = useCallback((requestId: string, show: boolean) => {
    setExpanded((old) => {
      const next = new Set(old);
      if (show) next.add(requestId);
      else next.delete(requestId);
      return next;
    });
  }, []);
  const [selection, select] = useState<Selection>();
  const taskId = enabled && selection?.threadId === threadId ? selection.taskId : "";
  const target = taskId ? selection?.target : undefined;
  const request = useEmberStore(({ board }) => taskId && board?.status.threadId === threadId
    ? board.requests?.find((r) => r.taskIds.includes(taskId)) : undefined);
  const disconnected = useEmberStore((s) => !!s.error);
  const stale = !!target && (disconnected || target.id !== request?.itemId);
  const draftKey = threadDraftKey(threadId, target);
  const recording = useDictationStore((s) => s.active?.clientId.startsWith(draftKey + "@") ?? false);
  const busy = useDraft(draftKey, "phase") !== "idle" || recording;

  if (selection && !taskId) select(undefined);

  const change = useCallback((next?: Selection) => {
    const key = threadDraftKey(threadId, next?.target);
    if (next?.target) reveal(next.target.id, false);
    select(next);
    requestAnimationFrame(() => {
      if (next) getTimeline(threadId)?.showRow("ember-result:" + next.taskId, "start");
      focusCiteTarget(key);
    });
  }, [threadId, reveal]);

  return useMemo(() => ({
    taskId, target, draftKey, request, stale, busy, expanded, reveal,
    preview: (id: string) => { change({ threadId, taskId: id }); },
    close: () => { change(); },
    back: () => { if (target) change({ threadId, taskId }); },
    focus: () => {
      if (request && !disconnected) change({ threadId, taskId, target: { threadId, id: request.itemId, title: request.title } });
    },
    available: !!request && !disconnected,
  }), [taskId, target, draftKey, request, stale, busy, change, threadId, disconnected, expanded, reveal]);
}
