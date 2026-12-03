import { memo, useContext } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { StatusCircle } from "@/components/status/StatusCircle";
import { Tip } from "@/components/ui/tooltip";
import { useNowSelect } from "@/lib/clock";
import { formatDuration } from "@/lib/duration";
import { sentTime } from "@/lib/format";
import { rowToneClasses, rowToneDotClasses, statusTimeUnits } from "@/lib/statusRegistry";
import type { WorkerLine, WorkersRow } from "@/lib/threadTimeline";
import { cardTitle, WORKER_STATES } from "@/lib/workerRuns";
import { pinnable } from "@/lib/workerPin";
import { cn } from "@/lib/utils";
import { openThread } from "@/stores/openThread";
import { setTurnFolded } from "@/stores/thread";
import { useThreadsStore } from "@/stores/threads";
import { KeepRowContext, PinnedCardContext, useThreadCtx } from "./context";

/** How long, in the sidebar's style ("4s", "12m", "1h 4m"). */
function took(ms: number): string {
  return formatDuration(ms, statusTimeUnits(ms));
}

/**
 * The card a run of this thread's own workers reads as (lib/workerRuns,
 * docs/notes/worker-card.md): a title line, "Working with 3 threads" and the run's elapsed
 * time while it is the current one, "Worked with 3 threads" and the time the user's next
 * message froze it once frozen; then one line per worker. A frozen card shows only its
 * title line until the user opens it (not kept across visits: the thread's fold choices
 * are forgotten on leaving it); the current one has no fold.
 */
export const WorkerCardRow = memo(function WorkerCardRow({ row }: { row: WorkersRow }) {
  const { threadId } = useThreadCtx();
  const keep = useContext(KeepRowContext);
  // The list draws this card's title line itself, pinned (WorkerPin): it lies over this one, which stays empty.
  const drawnByList = useContext(PinnedCardContext) === row.key;
  const title = cardTitle(row);
  const open = row.live || !row.folded;
  return (
    <div className="wcard" data-testid="thread-workers" data-live={row.live || undefined} data-folded={!open || undefined} data-pin-source={drawnByList || undefined}>
      {row.live ? (
        <div className={cn("wh text-caption", drawnByList && "wh-under")} aria-hidden={drawnByList || undefined}>
          <CardHead row={row} pinned={false} />
        </div>
      ) : (
        <button
          type="button"
          className="wh text-caption"
          aria-expanded={open}
          aria-label={`${open ? "Hide" : "Show"} the threads: ${title}`}
          onClick={() => {
            keep(row.key);
            setTurnFolded(threadId, row.key, open);
          }}
        >
          <CardHead row={row} pinned={false} />
        </button>
      )}
      {open && row.lines.map((l) => <WorkerLineRow key={l.id} line={l} live={row.live} />)}
    </div>
  );
});

/**
 * A card's title line's contents: once frozen, the fold's chevron; while it works, the
 * working circle; the title; the time at the right; and on a card that can pin, the
 * pinned line's chevron at the end, its place kept empty in the flow so pinning moves
 * nothing (WorkerPin).
 */
export function CardHead({ row, pinned, open = false }: { row: WorkersRow; pinned: boolean; open?: boolean }) {
  const ticking = row.live && row.end === null && row.start !== null;
  const now = useNowSelect(1000, (n) => (ticking ? n : 0));
  const right = row.live ? (row.start === null ? "" : took((row.end ?? now) - row.start)) : sentTime(row.end);
  const working = pinnable(row);
  return (
    <>
      {!row.live && <ChevronRight className="chev" aria-hidden />}
      {working && <StatusCircle tone="working" className="mk" aria-hidden />}
      <span className="ttl">{cardTitle(row)}</span>
      {right && (
        <span className="rt" data-testid="thread-workers-time">
          {right}
        </span>
      )}
      {working && <span className="pc">{pinned && <ChevronDown className={cn("chev", open && "up")} aria-hidden />}</span>}
    </>
  );
}

/**
 * A worker's line: its state's mark, its name (the width is its; a tooltip only when cut),
 * its state's word and how long it has worked (this stretch). The line opens the worker's
 * thread, as a lineage row does.
 */
export function WorkerLineRow({ line, live, onOpen }: { line: WorkerLine; live: boolean; onOpen?: () => void }) {
  const { threadId } = useThreadCtx();
  const name = useThreadsStore((s) => s.byId[line.id]?.name ?? null);
  const ticking = live && line.until === null && line.since !== null;
  const now = useNowSelect(1000, (n) => (ticking ? n : 0));
  const look = WORKER_STATES[line.state];
  const time = line.since === null ? "" : took((line.until ?? now) - line.since);
  const label = name || (name === null ? "Removed thread" : line.id);
  const body = (
    <>
      <span className="nm">
        {line.state === "working" ? <StatusCircle tone="working" className="mk" aria-hidden /> : <span className={cn("dot", rowToneDotClasses[look.tone])} aria-hidden />}
        <Tip label={label} whenTruncated>
          <span className="tx">{label}</span>
        </Tip>
      </span>
      <span className={cn("st", look.toned && rowToneClasses[look.tone])} data-testid="thread-worker-state">
        {look.word}
      </span>
      <span className="tm">{time}</span>
    </>
  );
  if (name === null) {
    return (
      <div className="wl gone text-caption" data-testid="thread-worker" data-thread={line.id}>
        {body}
      </div>
    );
  }
  return (
    <button
      type="button"
      className="wl text-caption"
      data-testid="thread-worker"
      data-thread={line.id}
      onClick={() => {
        // A worker opens as a preview from its lead, as the wake note's link does (stores/openThread.ts).
        openThread(line.id, { from: threadId });
        onOpen?.();
      }}
    >
      {body}
    </button>
  );
}
