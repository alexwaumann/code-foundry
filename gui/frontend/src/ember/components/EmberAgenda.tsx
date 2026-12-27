import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowLeft, CalendarClock, ChevronRight, History, Pin, PinOff, X } from "lucide-react";
import type { EmberBoardView } from "@/ember/api/ember";
import type { EmberFollowUpView } from "@/ember/api/emberFollowUps";
import { Button } from "@/components/ui/button";
import { Tip } from "@/components/ui/tooltip";
import { dayOf, formatClock, formatDay, startOfDay } from "@/lib/snooze";
import { cn } from "@/lib/utils";
import { agendaItems, groupAgenda, projectTime, relativeDay, stamp, timeZone } from "./emberAgendaModel";
import { EmberFollowUpDetail } from "./EmberFollowUpDetail";
import { FollowUpProject, FollowUpStatus } from "./EmberFollowUpMeta";
import { EmberFollowUpProposalCard } from "./EmberFollowUpProposalCard";

export { EmberFollowUpProposalCard };

interface AgendaProps {
  board: EmberBoardView;
  now: number;
  selection: string;
  onSelect: (id: string) => void;
  pinned: boolean;
  canPin: boolean;
  onPin: () => void;
  onClose: () => void;
  onJump: (itemId: string) => Promise<boolean>;
  onContinue: (f: EmberFollowUpView) => void;
}

const views = ["By date", "By project", "History"] as const;
type View = typeof views[number];
type ListProps = Pick<AgendaProps, "now" | "onSelect"> & { items: readonly EmberFollowUpView[] };
const PAGE = 48;

function Heading({ children }: { children: ReactNode }) {
  return (
    <h3 className="mt-2.5 mb-0.5 flex min-h-5 items-center gap-2 px-1 text-caption-sm font-semibold text-cf-text/80 after:h-px after:flex-1 after:bg-cf-divider">
      {children}
    </h3>
  );
}

function Row({ item, onSelect, children, className }: Pick<AgendaProps, "onSelect"> & {
  item: EmberFollowUpView; children: ReactNode; className?: string;
}) {
  return (
    <button type="button" data-testid="ember-agenda-row" data-follow-up-id={item.id} data-state={item.state}
      className={cn("group flex w-full min-w-0 cursor-pointer items-center gap-2 rounded-md px-1 py-1.5 text-left text-body-sm wrap-anywhere transition-colors outline-none hover:bg-cf-control-hover focus-visible:ring-2 focus-visible:ring-cf-focus/70 focus-visible:ring-inset @max-[330px]:py-1", className)}
      onClick={() => { onSelect(item.id); }}>
      {children}
      <ChevronRight aria-hidden className="ml-auto size-3.5 shrink-0 text-cf-text-muted/70 group-hover:text-cf-text" />
    </button>
  );
}

function Attention({ items, now, onSelect }: ListProps) {
  const first = items[0];
  if (!first) return null;
  return (
    <section aria-label="Needs you" className="mx-3.5 mt-2.5 max-h-[35%] shrink-0 overflow-y-auto overscroll-contain rounded-lg border border-cf-warning/25 bg-linear-to-br from-cf-warning-surface to-cf-warning/5 @max-[330px]:mx-2.5">
      <h3 className="flex flex-wrap items-center gap-x-2 px-2.5 pt-2 text-caption-sm font-semibold text-cf-warning-text">
        <span className="size-1.5 rounded-full bg-cf-warning ring-2 ring-cf-warning/15" />Needs you · {items.length}
        <span className="ml-auto font-normal text-cf-text-muted">
          {items.length === 1 ? `Since ${formatDay(dayOf(first.updatedAtMs), now)}` : "Oldest first"}
        </span>
      </h3>
      {items.map((item) => (
        <Row key={item.id} item={item} onSelect={onSelect} className="rounded-none px-2.5 pb-2 [&+button]:border-t [&+button]:border-cf-warning/15">
          <span className="min-w-0 flex-1">
            <span className="line-clamp-2 font-medium">{item.state === "missed" ? `Missed · ${item.title}` : item.question || item.title}</span>
            <span className="mt-0.5 block text-caption-sm">
              {item.project && <>{item.project} · </>}{item.state === "missed" ? stamp(item.atMs, now) : item.title}
            </span>
          </span>
        </Row>
      ))}
    </section>
  );
}

function StatusRows({ items, onSelect, past }: Omit<ListProps, "now"> & { past?: boolean }) {
  return items.map((item) => (
    <Row key={item.id} item={item} onSelect={onSelect}>
      <span className="flex min-w-0 flex-1 flex-col items-start gap-0.5">
        <span className="font-medium">{item.title}</span>
        <span className="flex flex-wrap items-center gap-x-1.5 text-caption-sm">
          <FollowUpProject project={item.project} />{past && <>· {formatClock(item.updatedAtMs)}</>}
        </span>
      </span>
      <FollowUpStatus state={item.state} />
    </Row>
  ));
}

function SlotTime({ at, previous, next }: { at: number; previous?: number; next?: number }) {
  const [time, period] = formatClock(at).split(" ");
  const linked = at === previous || at === next;
  return (
    <span className="relative flex w-15 shrink-0 items-center self-stretch">
      <time className="inline-flex items-baseline gap-0.5 text-caption-sm font-medium text-cf-text/85 tabular-nums" dateTime={new Date(at).toISOString()}>
        {time}{" "}<span className="font-normal text-cf-text-muted">{period}</span>
      </time>
      {linked ? <>
        <span className="sr-only">Simultaneous follow-ups</span>
        {at === previous && <span className="absolute right-0 bottom-1/2 h-[calc(50%+6px)] w-px bg-cf-info/40" />}
        {at === next && <span className="absolute top-1/2 right-0 h-[calc(50%+6px)] w-px bg-cf-info/40" />}
        <span className="absolute -right-0.5 size-1.25 rounded-full bg-cf-info ring-2 ring-cf-info-surface" />
      </> : <span className="absolute right-0 h-3/5 w-px bg-cf-divider" />}
    </span>
  );
}

function GroupedList({ items, now, onSelect, view, limit }: ListProps & { view: View; limit: number }) {
  const history = view === "History";
  const project = view === "By project";
  const groups = groupAgenda(items, (f) => project ? f.project : startOfDay(history ? f.updatedAtMs : f.atMs), limit);
  return groups.map(({ id: key, rows, total }) => (
    <section key={key} data-testid="ember-agenda-group">
      <Heading>
        {typeof key === "string" ? <>
          <FollowUpProject project={key} prominent />{" "}
          <span className="font-normal text-cf-text-muted">{total}</span>
        </> : <>
          {formatDay(dayOf(key), now)}{" "}
          <span className="font-medium text-cf-info-text">{relativeDay(key, now)}</span>
        </>}
      </Heading>
      {history ? <StatusRows items={rows} onSelect={onSelect} past /> : rows.map((item, i) => (
        <Row key={item.id} item={item} onSelect={onSelect} className={project ? "py-2 pl-5 @max-[330px]:pl-1" : "gap-2.5"}>
          {project ? <>
            <span className="min-w-0 flex-1 font-medium">{item.title}</span>
            <time className="max-w-[45%] text-right text-caption-sm tabular-nums" dateTime={new Date(item.atMs).toISOString()}>
              {projectTime(item.atMs, now)}
            </time>
          </> : <>
            <SlotTime at={item.atMs} previous={rows[i - 1]?.atMs} next={rows[i + 1]?.atMs} />
            <span className="flex min-w-0 flex-1 flex-col items-start gap-0.5">
              <span className="font-medium">{item.title}</span>{" "}
              <FollowUpProject project={item.project} />
            </span>
          </>}
        </Row>
      ))}
    </section>
  ));
}

export function EmberAgenda({ board, now, selection, onSelect, pinned, canPin, onPin, onClose, onJump, onContinue }: AgendaProps) {
  const [view, setView] = useState<View>("By date");
  const [limit, setLimit] = useState(PAGE);
  const { scheduled, projects, attention, running, recent, history } = useMemo(() => agendaItems(board, now), [board, now]);
  const selected = board.followUps?.find((f) => f.id === selection);
  const past = view === "History";
  const items = past ? history : scheduled;
  const pinLabel = pinned ? "Unpin from chat" : "Pin beside chat";
  const backLabel = past ? "History" : "Follow-ups";
  const panel = useRef<HTMLDivElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const previous = useRef(selection);
  const offset = useRef(0);
  useLayoutEffect(() => {
    const id = previous.current;
    previous.current = selection;
    if (selection === id) return;
    if (selection) {
      panel.current?.querySelector<HTMLButtonElement>("[data-agenda-back]")?.focus({ preventScroll: true });
    } else {
      if (scroll.current) scroll.current.scrollTop = offset.current;
      const rows = panel.current?.querySelectorAll<HTMLButtonElement>("[data-follow-up-id]");
      const origin = Array.from(rows ?? []).find((row) => row.dataset.followUpId === id);
      (origin ?? panel.current?.querySelector<HTMLButtonElement>("[data-agenda-view][aria-pressed=true]"))?.focus();
    }
  }, [selection]);

  return (
    <div ref={panel} className="@container flex min-h-0 w-full min-w-0 flex-1 flex-col overflow-hidden text-body-sm">
      <div className={cn("shrink-0 px-3.5 pt-3 @max-[330px]:px-2.5", selection && "border-b border-cf-divider pb-2")}>
        <div className="flex items-center gap-1.5">
          {selection ? (
            <Button type="button" data-agenda-back aria-label={`Back to ${backLabel}`} variant="ghost" size="xs"
              className="-ml-1 text-cf-text-muted" onClick={() => { onSelect(""); }}>
              <ArrowLeft aria-hidden className="size-3.5" />{backLabel}
            </Button>
          ) : (
            <h2 className="flex items-center gap-2 text-heading tracking-tight">
              <CalendarClock aria-hidden className="size-4.5 text-cf-warning-text" />Follow-ups
            </h2>
          )}
          <div className="ml-auto flex items-center gap-1 text-cf-text-muted">
            {canPin && <Tip label={pinLabel}>
              <Button type="button" size="icon-xs" variant="ghost" aria-label={pinLabel} aria-pressed={pinned}
                className="size-6.5 aria-pressed:bg-cf-info-surface aria-pressed:text-cf-info-text" onClick={onPin}>
                {pinned ? <Pin aria-hidden className="size-3.5" /> : <PinOff aria-hidden className="size-3.5" />}
              </Button>
            </Tip>}
            <Tip label="Close follow-ups">
              <Button type="button" size="icon-xs" variant="ghost" aria-label="Close follow-ups" onClick={onClose}>
                <X aria-hidden className="size-4" />
              </Button>
            </Tip>
          </div>
        </div>
        {!selection && <p className="mt-0.5 text-caption-sm">
          {scheduled.length ? <>{scheduled.length} upcoming{projects > 0 && <> · {projects} {projects === 1 ? "project" : "projects"}</>}</> : "No scheduled follow-ups"}
          {" · "}{timeZone(now, true)}
        </p>}
      </div>
      {!selection && <>
        <div className="flex shrink-0 items-center gap-4 border-b border-cf-divider px-3.5 pt-2 @max-[330px]:gap-3 @max-[330px]:px-2.5" role="group" aria-label="Follow-up views">
          {views.map((name) => (
            <Button key={name} type="button" size="xs" variant="ghost" data-agenda-view aria-pressed={view === name}
              className="-mb-px h-8 rounded-none border-b-2 border-transparent px-0.5 text-caption-sm text-cf-text-muted last:ml-auto hover:bg-transparent has-[>svg]:px-0.5 aria-pressed:border-cf-warning aria-pressed:font-semibold aria-pressed:text-cf-text"
              onClick={() => { if (name !== view) { setView(name); setLimit(PAGE); offset.current = 0; } }}>
              {name === "History" && <History aria-hidden className="size-3.5" />}{name}
            </Button>
          ))}
        </div>
        {!past && <Attention items={attention} now={now} onSelect={onSelect} />}
      </>}
      <div ref={scroll} key={selection || view} data-testid="ember-agenda-scroll"
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3.5 pb-4 [scrollbar-width:thin] @max-[330px]:px-2.5"
        onScroll={selection ? undefined : (e) => { offset.current = e.currentTarget.scrollTop; }}>
        {board.followUpError && <p role="alert" className="mt-3 text-caption wrap-anywhere text-cf-warning-text">{board.followUpError}</p>}
        {selection ? selected ? (
          <EmberFollowUpDetail followUp={selected} now={now} board={board} onJump={onJump} onContinue={onContinue} />
        ) : (
          <p role="status" className="py-4 text-caption">This follow-up is no longer available.</p>
        ) : <>
          {!past && <>
            {board.followUpProposals?.map((proposal) => {
              const card = <EmberFollowUpProposalCard proposal={proposal} board={board} now={now} />;
              // Pinned beside the journal, leave room to see which existing
              // commitments the proposal would move. Both views use one ID.
              return pinned ? (
                <details key={proposal.id} className="group mt-3">
                  <summary className="flex cursor-pointer list-none items-center gap-2 rounded-md bg-cf-info-surface px-2 py-2 text-caption font-medium text-cf-info-text group-open:mb-2">
                    <CalendarClock aria-hidden className="size-3.5 shrink-0" />
                    <span className="truncate">{proposal.changes.length === 1 ? "Review · " + (proposal.changes[0]?.title ?? "follow-up") :
                      "Review " + String(proposal.changes.length) + " proposed changes"}</span>
                    <ChevronRight aria-hidden className="ml-auto size-3.5 shrink-0 group-open:rotate-90" />
                  </summary>
                  {card}
                </details>
              ) : <div key={proposal.id} className="mt-3">{card}</div>;
            })}
            {running.length > 0 && <><Heading>Now</Heading><StatusRows items={running} onSelect={onSelect} /></>}
            {recent.length > 0 && <><Heading>Delivered in the last 24 hours</Heading><StatusRows items={recent} onSelect={onSelect} /></>}
          </>}
          <GroupedList view={view} items={items} limit={limit} now={now} onSelect={onSelect} />
          {items.length > limit && <Button type="button" variant="ghost" size="sm" className="mt-2 w-full" onClick={() => { setLimit(limit + PAGE); }}>More follow-ups</Button>}
          {past && !items.length && <p className="px-1 py-4 text-caption">Delivered and canceled follow-ups will appear here.</p>}
          {!past && !board.followUpError && !board.followUps?.length && !board.followUpProposals?.length && (
            <p className="px-1 py-4 text-caption">Ask Ember in chat to follow up at a specific time. You’ll review the schedule here.</p>
          )}
        </>}
      </div>
    </div>
  );
}
