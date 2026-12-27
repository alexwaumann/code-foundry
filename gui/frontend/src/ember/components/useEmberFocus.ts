import { createContext, useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { EmberFollowUpView } from "@/ember/api/emberFollowUps";
import type { EmberBoardView } from "@/ember/api/ember";
import type { PromptBookmark, PromptEditorHandle } from "@/components/compose/PromptEditor";
import type { TimelineBridge, TimelinePosition } from "@/components/thread/timelineBridge";
import { threadDraftKey, type EmberFocusTarget } from "@/lib/threadDraft";
import { getDraft, useDraft } from "@/stores/compose";
import { useDictationStore } from "@/stores/dictation";
import { useEmberStore } from "@/ember/stores/ember";
import { getThreadItems } from "@/stores/thread";
import { focusSummary } from "./focusSummary";

type Selection = {
  threadId: string;
  taskId: string;
  focus?: { followUpId?: string; taskId: string; target: EmberFocusTarget; mainPreview: string };
};
type Place = { timeline: TimelinePosition | undefined; prompt: PromptBookmark | undefined };
type PreviewChoice = { piece?: string; version?: number | undefined; compare?: number | undefined; path?: string };

export const EmberFocusContext = createContext<ReturnType<typeof useEmberFocus> | null>(null);

export function linkedRequest(board: EmberBoardView | null, threadId: string, taskId: string) {
  if (!threadId || !taskId || !board?.status.enabled || board.status.threadId !== threadId ||
      !board.tasks.some((t) => t.id === taskId && !t.parentId)) return;
  return board.requests?.find((r) => r.itemId && r.taskIds.includes(taskId));
}

function currentFocus(board: EmberBoardView | null, focus: NonNullable<Selection["focus"]>) {
  const { target, followUpId } = focus;
  return followUpId ? board?.status.enabled && board.status.threadId === target.threadId &&
    board.followUps?.some((f) => f.id === followUpId && f.requestId === target.id) :
    linkedRequest(board, target.threadId, focus.taskId)?.itemId === target.id;
}

export function draftBusy(key: string) {
  return getDraft(key).phase !== "idle" || !!useDictationStore.getState().active?.clientId.startsWith(key + "@");
}

export type FocusSummary = { taskId: string; target: EmberFocusTarget; source: string; text: string };

function useFocusSummary(threadId: string) {
  const [summary, setSummary] = useState<FocusSummary>();
  // An edit survives another trip into Focus. A skipped or shared summary
  // stays dismissed until its source changes.
  const drafts = useRef(new Map<string, { source: string; text: string | null }>());
  const offer = useCallback((taskId: string, target: EmberFocusTarget) => {
    const { board, error } = useEmberStore.getState();
    const request = linkedRequest(board, threadId, taskId);
    const task = board?.tasks.find((t) => t.id === taskId);
    const source = !error && task && request?.itemId === target.id ? focusSummary(request, task, getThreadItems(threadId)) : "";
    const key = threadDraftKey(threadId, target);
    const previous = drafts.current.get(key);
    const text = previous?.source === source ? previous.text : source;
    setSummary(source && text !== null ? { taskId, target, source, text } : undefined);
  }, [threadId]);
  const saveSummary = useCallback((item: FocusSummary, text: string | null) => {
    drafts.current.set(threadDraftKey(item.target.threadId, item.target), { source: item.source, text });
    if (text === null) setSummary((old) => old === item ? undefined : old);
  }, []);
  return { offer, summary: summary?.target.threadId === threadId ? summary : undefined, saveSummary };
}

/** Preview, draft destination and reading position belong to one pane. A
 * board refresh must never retarget an in-progress draft. */
export function useEmberFocus(threadId: string, enabled: boolean, bridge?: TimelineBridge) {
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
  const [choices, setChoices] = useState<ReadonlyMap<string, PreviewChoice>>(new Map());
  if (selection && (!enabled || selection.threadId !== threadId)) {
    select(undefined);
    setChoices(new Map());
  }
  const taskId = selection?.taskId ?? "";
  const active = selection?.focus;
  const target = active?.target;
  const request = useEmberStore(({ board }) => linkedRequest(board, threadId, taskId));
  const disconnected = useEmberStore((s) => !!s.error);
  const stale = useEmberStore(({ board, error }) => !!active && (!!error || !currentFocus(board, active)));
  const draftKey = threadDraftKey(threadId, target);
  const recording = useDictationStore((s) => s.active?.clientId.startsWith(draftKey + "@") ?? false);
  const busy = useDraft(draftKey, "phase") !== "idle" || recording;
  const editor = useRef<PromptEditorHandle>(null);
  const places = useRef(new Map<string, Place>());
  const remember = useCallback((id: string, patch: PreviewChoice) => {
    setChoices((old) => new Map(old).set(id, { ...old.get(id), ...patch }));
  }, []);
  const { offer, summary, saveSummary } = useFocusSummary(threadId);

  // Reject callbacks held by an old menu, even between two clicks in one render.
  const current = useRef<Selection | null | undefined>(selection);
  useLayoutEffect(() => {
    current.current = enabled ? selection : null;
    return () => { current.current = null; };
  }, [enabled, selection]);
  const change = useCallback((next: Selection) => {
    const key = threadDraftKey(threadId, next.focus?.target);
    if (!enabled || current.current !== selection || draftBusy(draftKey) || draftBusy(key)) return false;
    places.current.set(draftKey, { timeline: bridge?.navigation?.capture(), prompt: editor.current?.bookmark() });
    if (active && !next.focus) offer(active.taskId, active.target);
    current.current = next;
    select(next);
    return true;
  }, [threadId, enabled, selection, draftKey, bridge, active, offer]);

  const switchTo = useCallback((id: string, expectedRequestId: string) => {
    const { board, error } = useEmberStore.getState();
    const next = linkedRequest(board, threadId, id);
    if (error || !next || next.itemId !== expectedRequestId ||
        (active && !currentFocus(board, active))) return;
    const target = { threadId, id: next.itemId, title: next.title };
    change({ threadId, taskId: id, focus: { taskId: id, target, mainPreview: active?.mainPreview ?? taskId } });
  }, [threadId, taskId, active, change]);

  // A scheduled request can have a result before it has any worker. Use
  // the existing per-request composer, leaving Main chat's draft untouched.
  const continueFollowUp = useCallback((f: EmberFollowUpView) => {
    const { board, error } = useEmberStore.getState();
    const target = { threadId, id: f.requestId, title: f.title };
    const next = { taskId: "", followUpId: f.id, target, mainPreview: active?.mainPreview ?? taskId };
    if (error || !currentFocus(board, next) || (active && !currentFocus(board, active))) return false;
    return change({ threadId, taskId: "", focus: next });
  }, [threadId, active, taskId, change]);

  // Wait for the keyed composer and the new rows. Cancel on another switch or
  // unmount so a stale animation frame can never take the keyboard back.
  useLayoutEffect(() => {
    if (!selection) return;
    const frame = requestAnimationFrame(() => {
      const place = places.current.get(draftKey);
      const nav = bridge?.navigation;
      const restored = place?.timeline !== undefined && nav?.restore(place.timeline);
      if (!restored && active && !active.followUpId && !nav?.restore({ key: active.target.id, offset: 16 })) {
        nav?.restore({ key: "ember-result:" + active.taskId, offset: 16 });
      }
      editor.current?.restore(place?.prompt);
    });
    return () => { cancelAnimationFrame(frame); };
  }, [bridge, draftKey, selection, active]);

  return useMemo(() => ({
    taskId, target, draftKey, request, stale, busy, expanded, reveal, editor, choices, remember, switchTo, continueFollowUp,
    summary: target ? undefined : summary, saveSummary, bridge,
    preview: (id: string) => { change({ ...selection, threadId, taskId: id }); },
    close: () => { change({ threadId, taskId: "" }); },
    back: () => { if (active) change({ threadId, taskId: active.mainPreview || active.taskId }); },
    focus: () => { if (request) switchTo(taskId, request.itemId); },
    available: !!request && !disconnected,
  }), [taskId, target, draftKey, request, stale, busy, expanded, reveal, choices, remember, switchTo, continueFollowUp,
    summary, saveSummary, bridge, selection, change, threadId, active, disconnected]);
}
