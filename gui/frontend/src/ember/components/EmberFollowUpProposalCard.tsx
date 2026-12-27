import { useState } from "react";
import { CalendarClock, Check, CircleMinus, Clock3, ListChecks } from "lucide-react";
import type { EmberBoardView } from "@/ember/api/ember";
import { decideFollowUps, type EmberFollowUpChangeView, type EmberFollowUpProposalView } from "@/ember/api/emberFollowUps";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { proposalProblem, stamp } from "./emberAgendaModel";
import { FollowUpProject } from "./EmberFollowUpMeta";
import { useFollowUpAction } from "./useFollowUpAction";

interface ProposalProps {
  proposal: EmberFollowUpProposalView;
  board: EmberBoardView;
  now?: number;
}

const changes = {
  create: { label: "Schedule once", Icon: CalendarClock, approve: "Approve follow-up" },
  move: { label: "Move", Icon: Clock3, approve: "Approve move" },
  cancel: { label: "Cancel", Icon: CircleMinus, approve: "Approve cancellation" },
};

function ChangePreview({ change, now }: { change: EmberFollowUpChangeView; now: number }) {
  const { action, title, project, instruction, previousAtMs, atMs } = change;
  const { Icon, label } = changes[action];
  return (
    <li className="space-y-1.5 px-3 py-2.5" data-action={action}>
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <span className={cn("inline-flex items-center gap-1.5 text-caption-sm font-medium", action === "cancel" ? "text-cf-warning-text" : "text-cf-info-text")}>
          <Icon aria-hidden className="size-3.5" />{label}
        </span>
        <FollowUpProject project={project} />
      </div>
      <h4 className="text-body-sm font-semibold">{title}</h4>
      <div className="space-y-0.5 text-caption-sm tabular-nums">
        {action !== "create" && previousAtMs !== null && (
          <p>{action === "move" ? "From " : "Scheduled for "}{stamp(previousAtMs, now, true)}</p>
        )}
        {action !== "cancel" && atMs !== null && (
          <p className="font-medium text-cf-text/90">{action === "move" && "To "}{stamp(atMs, now, true)}</p>
        )}
      </div>
      <p className="selectable text-body-sm whitespace-pre-wrap text-cf-text/85">{instruction}</p>
    </li>
  );
}

function Proposal({ proposal, board, now }: ProposalProps) {
  const { busy, error, run } = useFollowUpAction();
  // The journal can render this without the agenda clock. Check again on
  // click in case the proposed time passed while the preview was on screen.
  const [seenAt, setSeenAt] = useState(() => now ?? Date.now());
  const current = Math.max(now ?? seenAt, seenAt);
  const pending = board.followUpProposals?.some((p) => p.id === proposal.id);
  const problem = !pending ? "This proposal is no longer pending." : proposalProblem(proposal, board, current);
  const count = proposal.changes.length;
  const first = proposal.changes[0];
  const single = count === 1 && first;
  const approve = single ? changes[single.action].approve : `Approve ${String(count)} changes`;

  function decide(approved: boolean) {
    const at = Date.now();
    setSeenAt(at);
    if (approved && proposalProblem(proposal, board, at)) return;
    void run(() => decideFollowUps(proposal.id, approved));
  }

  return (
    <article className="min-w-0 overflow-hidden rounded-lg border border-cf-border bg-linear-to-br from-cf-info-surface/55 to-transparent wrap-anywhere"
      data-testid="ember-follow-up-proposal" data-proposal-id={proposal.id} aria-busy={busy}>
      {!single && (
        <h3 className="flex items-center gap-1.5 border-b border-cf-divider px-3 py-2 text-body-sm font-semibold">
          <ListChecks aria-hidden className="size-4 shrink-0 text-cf-info-text" />{count} proposed changes
        </h3>
      )}
      <ol className="divide-y divide-cf-divider">
        {proposal.changes.map((change, i) => <ChangePreview key={i} change={change} now={current} />)}
      </ol>
      <div className="flex flex-wrap items-center gap-1.5 border-t border-cf-divider px-2.5 py-2">
        {(problem || error) && <p role="alert" className="basis-full text-caption-sm text-cf-warning-text">{problem || error}</p>}
        <Button type="button" size="xs" className="h-auto min-h-7 max-w-full py-1 text-caption-sm font-semibold whitespace-normal text-cf-accent-foreground"
          disabled={busy || !!problem} onClick={() => { decide(true); }}>
          <Check aria-hidden />{approve}
        </Button>
        <Button type="button" size="xs" variant="ghost" className="h-7 text-caption-sm text-cf-text-muted"
          disabled={busy || !pending} onClick={() => { decide(false); }}>Decline</Button>
      </div>
    </article>
  );
}

export function EmberFollowUpProposalCard(props: ProposalProps) {
  return <Proposal key={props.proposal.id} {...props} />;
}
