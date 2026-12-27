import { CalendarClock, ChevronRight } from "lucide-react";
import type { FollowUpRow } from "@/ember/lib/emberFollowUpJournal";
import { useEmberStore } from "@/ember/stores/ember";
import { useAgenda } from "./useAgenda";
import { EmberFollowUpProposalCard } from "./EmberAgenda";
import { FollowUpStatus } from "./EmberFollowUpMeta";

const date = new Intl.DateTimeFormat(undefined, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

export function EmberJournalReceipt({ row }: { row: FollowUpRow }) {
  const agenda = useAgenda();
  const board = useEmberStore((s) => row.type === "proposal" ? s.board : null);
  if (row.type === "proposal") {
    return board && <div className="mb-4 pl-6"><EmberFollowUpProposalCard proposal={row.proposal} board={board} /></div>;
  }
  return (
    <section data-testid="ember-journal-follow-ups" className="mb-4 ml-6 overflow-hidden rounded-lg border border-cf-border bg-cf-surface">
      {(row.check || row.entries.length > 1) && <h3 className="flex items-center gap-1.5 border-b border-cf-border px-3 py-2 text-caption font-medium text-cf-text-secondary">
        <CalendarClock aria-hidden className="size-3.5 text-cf-info-text" />
        {row.check ? "Follow-up" : "Schedule"}{row.check && row.entries.length > 1 && "s"}
        <span className="ml-auto text-cf-text-muted">{date.format(row.atMs)}</span>
      </h3>}
      {row.entries.map(({ followUp: f, index }) => {
        const event = f.events[index];
        if (!event) return null;
        const latest = index === f.events.length - 1;
        const detail = row.check ? event.text : f.state === "scheduled" ? date.format(f.atMs) : "";
        return (
          <button type="button" key={f.id + String(index)} onClick={() => { agenda?.show(f.id); }}
            className="flex w-full cursor-pointer items-center gap-2 border-b border-cf-border px-3 py-2 text-left last:border-0 hover:bg-cf-control-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-cf-focus">
            <span className="min-w-0 flex-1">
              <span className="block truncate text-body-sm font-medium">{f.title}</span>
              <span className="line-clamp-2 wrap-anywhere text-caption text-cf-text-secondary">
                {[f.project, detail].filter(Boolean).join(" · ")}
              </span>
            </span>
            {latest || !row.check ? <FollowUpStatus state={f.state} /> :
              <span className="text-caption text-cf-text-muted">{event.kind === "asked" ? "Question" : "Earlier check"}</span>}
            <ChevronRight className="size-3.5 shrink-0 text-cf-text-muted" aria-hidden />
          </button>
        );
      })}
    </section>
  );
}
