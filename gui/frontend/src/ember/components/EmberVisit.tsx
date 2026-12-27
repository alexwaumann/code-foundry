import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { SlidersHorizontal } from "lucide-react";
import { isPageAttended, onPageStateChange } from "@/api/stream";
import { Button } from "@/components/ui/button";
import { Tip } from "@/components/ui/tooltip";
import { EMBER_INTERRUPTIONS, interruptions } from "@/ember/lib/emberAttention";
import { checkpointKey, replyCount, sinceVisit, visit, type EmberVisit } from "@/ember/lib/emberVisit";
import { sentTime } from "@/lib/format";
import { useEmberStore } from "@/ember/stores/ember";
import { openEmberSettings } from "@/ember/stores/emberPanel";
import { clearEmberSince, endEmberSince, setEmberSince } from "@/ember/stores/emberSince";
import { isRecord } from "@/stores/persisted";
import { useSettingValue } from "@/stores/settings";
import { structOf, useThreadStore, useThreadSynced } from "@/stores/thread";

function readVisit(id: string): EmberVisit | null {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(checkpointKey(id)) ?? "null");
    if (isRecord(value) && typeof value.end === "string" && isRecord(value.tasks)) {
      const tasks: Record<string, string> = {};
      for (const [key, mark] of Object.entries(value.tasks)) {
        if (typeof mark !== "string") return null;
        tasks[key] = mark;
      }
      return { end: value.end, tasks, ...(typeof value.at === "number" && { at: value.at }) };
    }
  } catch {
    // Storage is optional.
  }
  return null;
}

function rememberVisit(id: string): void {
  const board = useEmberStore.getState().board;
  const log = useThreadStore.getState().logs[id];
  if (!log || board?.status.threadId !== id || (board.resetId && !log.order.length && !board.tasks.length)) return;
  let end = "";
  for (let i = log.order.length - 1; i >= 0; i--) {
    const key = log.order[i];
    if (key && log.byId[key]?.kind === "turnEnd") {
      end = key;
      break;
    }
  }
  try {
    localStorage.setItem(checkpointKey(id), JSON.stringify(visit(board.tasks, end, Date.now())));
  } catch {
    // No checkpoint if the window has no storage.
  }
}

function recap(id: string) {
  const before = readVisit(id);
  const board = useEmberStore.getState().board;
  const log = useThreadStore.getState().logs[id];
  if (!before || !log || board?.status.threadId !== id) return null;
  const index = before.end ? log.order.lastIndexOf(before.end) : -1;
  // A replaced log has no anchor. Never pass old history off as new.
  const items = before.end && index < 0 ? [] : log.order.slice(index + 1).flatMap((key) => {
    const item = log.byId[key];
    return item ? [structOf(item)] : [];
  });
  return { before, tasks: board.tasks, replies: replyCount(items) };
}

type VisitProps = { threadId: string };

/**
 * One snapshot per visit: what changed since the user left becomes the "New since" line in
 * the conversation (EmberTimeline), and the visit is remembered when they leave. The line
 * goes once they send a message (EmberPane) or leave.
 */
function VisitTracker({ threadId }: VisitProps) {
  // Read once per visit, while rendering: React's second run of the effects in development keeps it.
  const [snapshot] = useState(() => recap(threadId));
  const mode = interruptions(useSettingValue(EMBER_INTERRUPTIONS));
  const changes = useMemo(() => snapshot && sinceVisit(snapshot.before, snapshot.tasks, snapshot.replies, mode), [snapshot, mode]);
  const work = changes?.work;
  useEffect(() => {
    if (!snapshot || work === undefined) {
      clearEmberSince(threadId);
      return;
    }
    const { end, at } = snapshot.before;
    const seen = end ? useThreadStore.getState().logs[threadId]?.byId[end]?.createdAtMs : undefined;
    setEmberSince(threadId, { after: end, at: at ?? seen ?? null, work });
  }, [threadId, snapshot, work]);
  useEffect(() => {
    const leave = () => { rememberVisit(threadId); };
    window.addEventListener("pagehide", leave);
    return () => {
      window.removeEventListener("pagehide", leave);
      leave();
      endEmberSince(threadId);
    };
  }, [threadId]);
  return null;
}

/** "New since 9:16 AM · 1 blocked · 1 finished", a line above what is new; Adjust Ember’s updates at its end. */
export function EmberSinceLine({ at, work }: { at: number | null; work: string }) {
  return (
    <div className="flex min-w-0 items-center gap-2.5 pt-4 pb-1 text-caption-sm text-cf-text-muted" role="separator" data-testid="ember-since"
      aria-label={["New since " + (at === null ? "you left" : sentTime(at)), work].filter(Boolean).join(" · ")}>
      {/* The leading rule gives way first in a narrow pane, so the words keep their room. */}
      <span className="h-px min-w-0 flex-1 bg-cf-divider" aria-hidden />
      <span className="shrink-0 font-medium text-cf-accent">{at === null ? "New since you left" : "New since " + sentTime(at)}</span>
      {work && <Tip label={work} whenTruncated><span className="min-w-0 truncate">{work}</span></Tip>}
      <span className="h-px min-w-2 flex-1 bg-cf-divider" aria-hidden />
      <Tip label="Adjust Ember’s updates">
        <Button type="button" variant="ghost" size="icon-xs" className="-my-1 shrink-0" aria-label="Adjust Ember’s updates" onClick={openEmberSettings}><SlidersHorizontal /></Button>
      </Tip>
    </div>
  );
}

/** Wait for the resident snapshot, including on a return to a cached conversation. */
export function EmberRecap(props: VisitProps) {
  const attended = useSyncExternalStore(onPageStateChange, isPageAttended);
  const synced = useThreadSynced(props.threadId);
  const ready = useEmberStore((s) => s.board?.status.threadId === props.threadId);
  return attended && synced && ready ? <VisitTracker key={props.threadId} {...props} /> : null;
}
