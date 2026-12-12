import { useMemo, useState, type KeyboardEvent } from "react";
import type { ThreadPendingView } from "@/api/thread";
import { reconcileStep, stepBy, stepKey } from "@/lib/needsAsk";

/** Retain each position until the batch ends. A new ask never displaces the one being read. */
export function useRequestSteps(open: readonly ThreadPendingView[], target: { requestId: string } | null) {
  const ids = useMemo(() => open.map((p) => p.requestId), [open]);
  const [previous, set] = useState(() => ({ ids, target, current: reconcileStep([], ids, target?.requestId ?? null), slots: open }));
  let step = previous;
  if (previous.ids !== ids || target !== previous.target) {
    const requested = target && target !== previous.target ? target.requestId : previous.current;
    const current = reconcileStep(previous.ids, ids, requested);
    const slots = [...previous.slots, ...open.filter((p) => !previous.slots.some((old) => old.requestId === p.requestId))];
    step = { ids, current, target, slots };
    set(step);
  }
  const go = (id: string | null) => {
    if (id && ids.includes(id)) set({ ...step, current: id });
  };
  const move = (dir: -1 | 1) => { go(stepBy(ids, step.current, dir)); };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.defaultPrevented || e.nativeEvent.isComposing || ids.length < 2) return;
    const dir = stepKey(e, e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement);
    if (!dir) return;
    e.preventDefault();
    e.stopPropagation();
    move(dir);
  };
  return { ...step, go, move, onKeyDown, pending: open.find((p) => p.requestId === step.current) };
}

export type RequestSteps = ReturnType<typeof useRequestSteps>;
