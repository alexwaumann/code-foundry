import { useMemo, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { useNow } from "@/lib/clock";
import { completedDuringFocus, shelfEntries, shelfSlots, type ShelfEntry } from "@/lib/emberShelf";
import { useEmberStore } from "@/stores/ember";
import { useThreadStore } from "@/stores/thread";

export function useEmberShelf(threadId: string, compact: boolean, focused?: string) {
  const [fold, collapse] = useState<boolean>();
  const collapsed = fold ?? compact;
  const [peek, open] = useState("");
  const board = useEmberStore((s) => s.board?.status.threadId === threadId ? s.board : null);
  const now = useNow(60_000);
  const reviews = useThreadStore(useShallow((s) => {
    const log = s.logs[threadId];
    if (!log || !board?.requests?.length) return [];
    return log.order.flatMap((id) => {
      const item = log.byId[id];
      return item?.kind === "user" && item.text.startsWith("Review ") ? [item] : [];
    });
  }));
  const entries = useMemo(() => board ? shelfEntries(board, reviews, now, focused) : [], [board, reviews, now, focused]);
  const [session, setSession] = useState<{ before: readonly ShelfEntry[]; visited: Set<string> }>();
  const [finished, setFinished] = useState<string[]>([]);
  if (focused && !session?.visited.has(focused)) {
    setSession({ before: session?.before ?? entries, visited: new Set(session?.visited).add(focused) });
    setFinished([]);
  } else if (!focused && session) {
    setFinished(completedDuringFocus(session.before, entries, session.visited));
    setSession(undefined);
  }
  const updates = entries.filter((entry) => finished.includes(entry.request.itemId) && entry.status === "ready");
  const { visible, more } = shelfSlots(entries, focused, peek);
  // Keep the dock's existing alert for unlinked, collapsed and overflow work.
  const show = entries.length > 1 || !!entries[0]?.followUps.length;
  const shown = new Set(!collapsed && show ? visible.flatMap((row) => row.tasks.map((task) => task.id)) : []);
  if (peek && (collapsed || !show || !entries.some((r) => r.request.itemId === peek && (r.lead || r.followUps.length > 1)))) open("");
  return { entries, visible, more, shown, focused, collapsed, collapse, peek, open, updates, dismiss: () => { setFinished([]); } };
}
