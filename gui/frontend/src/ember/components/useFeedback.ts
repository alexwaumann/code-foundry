import { useCallback, useId, useMemo, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import type { EmberTaskView } from "@/ember/api/ember";
import type { EmberVersionView } from "@/ember/api/emberVersions";
import type { ThreadItemView } from "@/api/thread";
import {
  feedbackHistory, feedbackKey, requestFor, versionKey,
  type Anchor, type FeedbackDraft,
} from "@/ember/lib/emberFeedback";
import { saveFeedback, useFeedbackStore } from "@/ember/stores/emberFeedback";
import { useEmberEnabled, useEmberStore } from "@/ember/stores/ember";

export type Mark = { anchor: Anchor; number: number; key: string; id: string; source: string };
export type Feedback = ReturnType<typeof useFeedback>;

/** The file and comparison belong to this pane. Unfinished feedback travels
 * with the resident, task, request and receipt across panes and navigation. */
export function useFeedback(threadId: string, task: EmberTaskView, messages: readonly ThreadItemView[],
  saved: EmberVersionView | undefined, selected: EmberVersionView | undefined, queued: boolean,
  path: string, selectPath: (path: string) => void) {
  const requestId = useEmberStore(({ board }) => requestFor(board, task));
  const enabled = useEmberEnabled();
  const connected = useEmberStore((s) => !s.error && s.board?.status.enabled);
  const batches = useMemo(() => feedbackHistory(threadId, task.id, messages), [threadId, task.id, messages]);
  const target = saved && { threadId, requestId, taskId: task.id, version: saved.version, updatedAtMs: saved.updatedAtMs };
  const key = target ? feedbackKey(target) : "";
  const draft = useFeedbackStore((s) => s.drafts[key]);
  const sending = useFeedbackStore((s) => !!s.sending[key]);
  const error = useFeedbackStore((s) => s.errors[key]);
  const stale = useFeedbackStore(useShallow((s) => Object.values(s.drafts).filter((d) =>
    d.threadId === threadId && d.taskId === task.id && feedbackKey(d) !== key)));
  const current = !!target && selected === saved;
  const waiting = queued || batches.some((b) => b.queued && target && versionKey(b) === versionKey(target));
  const editable = current && enabled && connected && !sending && !waiting;
  const [active, highlight] = useState<Mark>();
  const prefix = useId();
  const marks = new Map<string, Mark>();
  const counts = new Map<string, number>();
  function mark(key: string, source: string, anchor: Anchor) {
    const number = (counts.get(source) ?? 0) + 1;
    counts.set(source, number);
    marks.set(key, { key, source, number, anchor, id: prefix + key });
  }
  for (const b of batches) {
    b.comments.forEach(({ anchor }, i) => { mark(b.itemId + "/" + String(i), versionKey(b), anchor); });
  }
  if (draft) {
    draft.comments.forEach(({ anchor }, i) => { mark("draft/" + String(i), versionKey(draft), anchor); });
    if (draft.editor && draft.editor.index === draft.comments.length) mark("editor", versionKey(draft), draft.editor.anchor);
  }
  const editing = draft?.editor;
  const focus = active && marks.get(active.key);
  const focused = editing && current ? marks.get(editing.index === draft.comments.length ? "editor" : "draft/" + String(editing.index))
    : focus?.anchor === active?.anchor ? focus : undefined;
  // Runs on explicit navigation, including when the requested file finishes
  // loading later. Editing must keep the textarea in view instead.
  const reveal = useCallback((node: HTMLElement | null) => {
    if (active) node?.scrollIntoView({ block: "nearest" });
  }, [active]);
  function begin(anchor: Anchor, index?: number) {
    if (!editable || editing) return;
    highlight(undefined);
    const d: FeedbackDraft = draft ?? { ...target, comments: [] };
    const i = index ?? d.comments.length;
    saveFeedback({ ...d, editor: { anchor, index: i, note: d.comments[i]?.note ?? "" } });
  }
  return {
    draft: current ? draft : undefined, stale, batches, marks, focused, reveal, highlight, path, selectPath, error, sending,
    editable, begin: editable && !editing ? begin : undefined,
  };
}
