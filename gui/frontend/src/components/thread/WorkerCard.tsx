import { memo, useContext } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { StatusCircle } from "@/components/status/StatusCircle";
import { Tip } from "@/components/ui/tooltip";
import { useNowSelect } from "@/lib/clock";
import { formatDuration } from "@/lib/duration";
import { sentTime } from "@/lib/format";
import { rowToneClasses, rowToneDotClasses, statusTimeUnits } from "@/lib/statusRegistry";
import type { WorkerLine, WorkersRow } from "@/lib/threadTimeline";
import { cardTitle, cardToggleLabel, WORKER_STATES } from "@/lib/workerRuns";
import { cn } from "@/lib/utils";
import { openThread } from "@/stores/openThread";
import { openAgentRun, useCanOpenAgents } from "@/stores/subagentActions";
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
 * are forgotten on leaving it); the current one has no fold. The title line is a tinted
 * band, words only (docs/notes/worker-card-title-line.md).
 */
export const WorkerCardRow = memo(function WorkerCardRow({ row }: { row: WorkersRow }) {
  const { threadId } = useThreadCtx();
  const keep = useContext(KeepRowContext);
  // The list draws this card's title line itself, pinned (WorkerPin): it lies over this one, which stays empty.
  const drawnByList = useContext(PinnedCardContext) === row.key;
  const open = row.live || !row.folded;
  return (
    <div className="wcard" data-testid="thread-workers" data-live={row.live || undefined} data-folded={!open || undefined} data-pin-source={drawnByList || undefined}>
      {row.live ? (
        <div className={cn("wh text-caption", drawnByList && "wh-under")} aria-hidden={drawnByList || undefined}>
          <CardHead row={row} />
        </div>
      ) : (
        <button
          type="button"
          className="wh text-caption"
          aria-expanded={open}
          aria-label={cardToggleLabel(row, open)}
          onClick={() => {
            keep(row.key);
            setTurnFolded(threadId, row.key, open);
          }}
        >
          <CardHead row={row} open={open} />
        </button>
      )}
      {open && <WorkerLines row={row} />}
    </div>
  );
});

/**
 * A card's title line's contents: the title, the time at the right and, when the line is a
 * fold toggle (a frozen card's, the live card's pinned line: `open` given), the chevron after
 * the time, its right edge on the lines' times' (right while folded, down while open). Nothing
 * before the title: a working circle there read as one more working thread. The live card in
 * the flow has no chevron, so its time ends on the lines' times; pinned, the time moves left
 * for the chevron (WorkerPin).
 */
export function CardHead({ row, open }: { row: WorkersRow; open?: boolean }) {
  const ticking = row.live && row.end === null && row.start !== null;
  const now = useNowSelect(1000, (n) => (ticking ? n : 0));
  const right = row.live ? (row.start === null ? "" : took((row.end ?? now) - row.start)) : sentTime(row.end);
  const Chevron = open ? ChevronDown : ChevronRight;
  const title = cardTitle(row);
  const compact = cardTitle(row, true);
  return (
    <>
      <span className="ttl">{title}</span>
      {compact !== title && <span className="compact-ttl">{compact}</span>}
      {right && (
        <span className="rt" data-testid="thread-workers-time">
          {right}
        </span>
      )}
      {open !== undefined && <Chevron className="chev" aria-hidden />}
    </>
  );
}

/** The same lines in the flow and pinned. Only a mixed list needs a type per line. */
export function WorkerLines({ row, onOpen }: { row: WorkersRow; onOpen?: () => void }) {
  const mixed = row.lines.some((l) => l.agent) && row.lines.some((l) => !l.agent);
  const canOpen = useCanOpenAgents();
  return row.lines.map((line) => (
    <WorkerLineRow key={`${line.agent ? "agent" : "thread"}:${line.id}`} line={line} mixed={mixed} live={row.live} canOpen={canOpen} onOpen={onOpen} />
  ));
}

function WorkerLineRow({ line, mixed, live, canOpen, onOpen }: { line: WorkerLine; mixed: boolean; live: boolean; canOpen: boolean; onOpen?: () => void }) {
  const { threadId } = useThreadCtx();
  const name = useThreadsStore((s) => line.agent?.name ?? s.byId[line.id]?.name ?? null);
  const ticking = live && line.until === null && line.since !== null;
  const now = useNowSelect(1000, (n) => (ticking ? n : 0));
  const look = WORKER_STATES[line.state];
  const ms = line.agent?.duration ?? (line.since === null ? null : (line.until ?? now) - line.since);
  const time = ms === null ? "" : took(ms);
  const label = name || (name === null ? "Removed thread" : line.id);
  const kind = line.agent ? "subagent" : "thread";
  const routine = line.state === "working" || line.state === "finished";
  const inert = name === null || (line.agent && !canOpen);
  const attrs = {
    "data-testid": "thread-worker",
    "data-thread": line.agent ? undefined : line.id,
    "data-agent": line.agent ? line.id : undefined,
    "data-state": line.state,
  };
  const body = (
    <>
      <span className="nm">
        {line.state === "working" ? <StatusCircle tone="working" className="mk" aria-hidden /> : <span className={cn("dot", rowToneDotClasses[look.tone])} aria-hidden />}
        <Tip label={label} whenTruncated>
          <span className="tx">{label}</span>
        </Tip>
      </span>
      {routine ? (
        inert && <span className="sr-only"> {look.word} </span>
      ) : (
        <span className={cn("st", look.toned && rowToneClasses[look.tone])} data-testid="thread-worker-state">
          {look.word}
        </span>
      )}
      {mixed && <span className="kind text-caption-sm">{kind}</span>}
      <span className="tm">{time}</span>
    </>
  );
  if (inert) {
    return <div className={cn("wl text-caption", name === null && "gone")} {...attrs}>{body}</div>;
  }
  return (
    <button
      type="button"
      className="wl text-caption"
      aria-label={[`Open ${line.agent ? "read-only subagent" : "child thread"}`, label, look.word, time].filter(Boolean).join(", ")}
      {...attrs}
      onClick={() => {
        if (line.agent) void openAgentRun(threadId, line.id);
        else openThread(line.id, { from: threadId });
        onOpen?.();
      }}
    >
      {body}
    </button>
  );
}
