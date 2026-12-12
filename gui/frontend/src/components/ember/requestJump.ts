import { getTimeline } from "@/stores/cite";

/** A review or request can be a steer inside a folded turn. Let React draw it first. */
export async function jumpToRequestItem(threadId: string, id: string): Promise<boolean> {
  const timeline = getTimeline(threadId);
  if (timeline?.showRow(id, "start")) return true;
  if (!timeline?.unfold?.(id)) return false;
  await new Promise<void>((resolve) => { requestAnimationFrame(() => { resolve(); }); });
  return getTimeline(threadId)?.showRow(id, "start") ?? false;
}
