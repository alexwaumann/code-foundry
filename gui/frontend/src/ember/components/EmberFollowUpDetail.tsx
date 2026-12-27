import { useState } from "react";
import { ArrowUpRight, CalendarClock, CalendarDays, CircleCheck, CircleHelp, CircleMinus, ClockAlert, CornerDownRight, FileText, MessageSquare, Play } from "lucide-react";
import type { EmberBoardView } from "@/ember/api/ember";
import type { EmberFollowUpEventView, EmberFollowUpView } from "@/ember/api/emberFollowUps";
import { errorMessage } from "@/api/stream";
import { Button } from "@/components/ui/button";
import { followUpResultKey } from "@/ember/lib/emberFollowUpJournal";
import { cn } from "@/lib/utils";
import { stamp } from "./emberAgendaModel";
import { EmberFollowUpActions } from "./EmberFollowUpActions";
import { FollowUpProject, FollowUpStatus } from "./EmberFollowUpMeta";

interface DetailProps {
  board: EmberBoardView;
  followUp: EmberFollowUpView;
  now: number;
  onJump: (itemId: string) => Promise<boolean>;
  onContinue: (f: EmberFollowUpView) => void;
}

const events = new Map([
  ["scheduled", { Icon: CalendarClock, name: "Agreed in chat" }],
  ["moved", { Icon: CalendarDays, name: "Rescheduled" }],
  ["running", { Icon: Play, name: "Scheduled check started" }],
  ["missed", { Icon: ClockAlert, name: "Missed" }],
  ["run", { Icon: Play, name: "Run now requested" }],
  ["asked", { Icon: CircleHelp, name: "Decision requested" }],
  ["answered", { Icon: CornerDownRight, name: "Your answer" }],
  ["delivered", { Icon: CircleCheck, name: "Delivered" }],
  ["canceled", { Icon: CircleMinus, name: "Canceled" }],
]);

/** Only the two store-authored schedule events contain machine timestamps.
 * Keep agent and user text intact, including dates quoted in an answer. */
function eventText(event: EmberFollowUpEventView, f: EmberFollowUpView, now: number) {
  if (event === f.events.at(-1) && (event.text === f.outcome || event.text === f.question)) return "";
  if (event.text === events.get(event.kind)?.name && event.kind !== "answered") return "";
  if (event.kind !== "scheduled" && event.kind !== "moved") return event.text;
  return event.text.replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z/g, (value) => {
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? stamp(ms, now) : value;
  });
}

function ChatLink({ itemId, label, onJump }: Pick<DetailProps, "onJump"> & { itemId: string; label: string }) {
  const [error, setError] = useState("");
  async function jump() {
    setError("");
    try {
      if (!await onJump(itemId)) setError("This message isn’t in the loaded conversation.");
    } catch (err) {
      setError(errorMessage(err));
    }
  }
  return <>
    <Button type="button" variant="ghost" size="xs" className="h-5 text-caption-sm text-cf-text-muted hover:text-cf-link"
      onClick={() => { void jump(); }}>{label}<ArrowUpRight aria-hidden /></Button>
    {error && <span role="status" className="basis-full text-caption-sm text-cf-warning-text">{error}</span>}
  </>;
}

function Activity({ board, followUp: f, now, onJump }: Omit<DetailProps, "onContinue">) {
  const request = board.requests?.find((r) => r.id === f.requestId);
  const original = request?.itemId || f.events[0]?.itemId;
  const rows = [...f.events];
  if (original && original !== rows[0]?.itemId) {
    rows.unshift({ kind: "original", atMs: request?.createdAtMs ?? f.createdAtMs, text: "", itemId: original });
  }
  return (
    <div className="border-t border-cf-divider pt-3">
      <h4 className="mb-3 text-caption-sm font-medium">Activity</h4>
      <ol>
        {rows.map((event, i) => {
          const { Icon, name } = events.get(event.kind) ?? { Icon: MessageSquare, name: event.kind === "original" ? "Original request" : event.kind };
          const text = eventText(event, f, now);
          // A reply or retry starts a new group. Earlier decisions still
          // belong to the wake immediately preceding that question.
          const prior = i < rows.length - 1 && (event.kind === "asked" || event.kind === "missed");
          const link = event.itemId || (prior && followUpResultKey({ ...f, events: rows.slice(Math.max(0, i - 1), i + 1) }));
          return (
            <li key={i} className="relative flex items-start gap-2 pb-3.5 before:absolute before:top-5 before:bottom-0.5 before:left-2 before:w-px before:bg-cf-divider last:pb-0 last:before:hidden">
              <Icon aria-hidden className={cn("mt-0.5 size-4 shrink-0 text-cf-text-muted",
                event.kind === "scheduled" && "text-cf-info-text", event.kind === "delivered" && "text-cf-success-text",
                (event.kind === "asked" || event.kind === "missed") && "text-cf-warning-text")} />
              <div className="min-w-0 flex-1 space-y-0.5">
                <div className="flex flex-wrap items-center justify-between gap-x-2">
                  <span className="text-body-sm font-medium">{name}</span>
                  {link && <ChatLink itemId={link} label={i === 0 ? "View original" : "In chat"} onJump={onJump} />}
                </div>
                {text && <p className="selectable text-caption whitespace-pre-wrap text-cf-text/85">{text}</p>}
                <time className="block text-caption-sm tabular-nums" dateTime={new Date(event.atMs).toISOString()}>{stamp(event.atMs, now)}</time>
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

export function EmberFollowUpDetail({ followUp: f, board, now, onJump, onContinue }: DetailProps) {
  const result = followUpResultKey(f);
  return (
    <section data-testid="ember-follow-up-detail" data-follow-up-id={f.id} className="space-y-4 pt-4 wrap-anywhere">
      <div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <FollowUpProject project={f.project} prominent /><FollowUpStatus state={f.state} />
        </div>
        <h3 className="selectable mt-3 mb-2 text-heading tracking-tight">{f.title}</h3>
        <p className="selectable text-body-sm whitespace-pre-wrap text-cf-text/85">{f.instruction}</p>
      </div>
      <EmberFollowUpActions key={f.revision} followUp={f} now={now} />
      {f.state === "running" && <p className="text-caption">Ember is working on this follow-up. The result will appear in chat.</p>}
      {f.state === "canceled" && <p className="text-caption">This follow-up is no longer scheduled.</p>}
      {f.state === "delivered" && (
        <div className="space-y-2 rounded-lg border border-cf-border bg-cf-surface-raised/50 p-3">
          <h4 className="flex items-center gap-1.5 text-caption-sm font-medium"><FileText aria-hidden className="size-3.5" />Result</h4>
          <p className="selectable text-body-sm whitespace-pre-wrap">{f.outcome}</p>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" size="xs" className="h-7" variant={f.state === "delivered" ? "default" : "outline"}
          onClick={() => { onContinue(f); }}><CornerDownRight aria-hidden />Continue in chat</Button>
        {result && <ChatLink itemId={result} label={f.state === "delivered" ? "Show result" : "Show in chat"} onJump={onJump} />}
      </div>
      <Activity followUp={f} board={board} now={now} onJump={onJump} />
    </section>
  );
}
