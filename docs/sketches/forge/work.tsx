import { useState } from "react";
import {
  ArchiveRestore,
  ArrowRightLeft,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CircleHelp,
  ClipboardCheck,
  Clock,
  CornerDownRight,
  FileText,
  Filter,
  History,
  Layers,
  MessageSquare,
  MessagesSquare,
  Pause,
  Pencil,
  Play,
  Plus,
  Reply,
  Workflow,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SegmentedTabs } from "@/components/ui/panel";
import { PaneHeader } from "@/components/window/PaneHeader";
import { cn } from "@/lib/utils";
import { change, focus, go, nextResults, open, sheet, useDemo } from "./demo";
import {
  accepted,
  active,
  blocking,
  current,
  decision,
  focusFor,
  manager,
  openDecisions,
  owned,
  pending,
  recipients,
  request,
  state,
  stats,
  tasksOf,
  team,
  thread,
  type Decision,
  type Model,
  type Request,
  type Task,
} from "./model";
import { Empty, Header, IconButton, Jump, Menu, TaskStatus } from "./controls";
import { reopen } from "./shell";

export function MiniSidebar({ collapsed }: { collapsed: boolean }) {
  return (
    <div className="example-sidebar" aria-label={collapsed ? "Project with a count" : "Project with one waiting thread"}>
      <div className="flex min-w-0 items-center gap-1.5">
        <ChevronRight className="size-3.5" />
        <span>code-foundry</span>
        <span className="ml-auto text-cf-warning-text">{collapsed ? "1" : ""}</span>
      </div>
      {!collapsed && (
        <div className="mini-row">
          <span className="dot text-cf-warning-text" />
          Choose a branch
        </div>
      )}
      <div className="flex items-center gap-1.5 text-cf-text-muted">
        <ChevronRight className="size-3.5" />
        design-system
      </div>
    </div>
  );
}
export const originalOptions = (d: Decision) => !!d.example && d.versions.length === (d.example === "layout" ? 2 : 1);
export function questionAnswer(d: Decision, i: number) {
  if (i !== 1) return { text: current(d).text, reason: current(d).reason };
  if (!current(d).text) return { text: "Leave the current plan unchanged.", reason: "No change is needed." };
  if (!originalOptions(d)) {
    const previous = accepted(d);
    return previous
      ? { text: previous.text, reason: previous.reason }
      : { text: "Keep the original scope. Leave the proposed change out.", reason: "The change is outside this request." };
  }
  if (d.example === "layout")
    return {
      text: "Keep only the project header and a count of threads needing input.",
      reason: "Collapsed projects should occupy one row.",
    };
  if (d.example === "runtime")
    return { text: "Prepare the update for the next release only.", reason: "Restrict the change to the new release line." };
  return { text: "Keep the model loaded until quit.", reason: "Favor fast follow-up recordings over memory use." };
}

export function Question({ m, d, preview = false }: { m: Model; d: Decision; preview?: boolean }) {
  const r = request(m, d.request);
  const owner = manager(m, d);
  const f = focusFor(m, d);
  const tasks = recipients(m, d);
  const waiting = tasks.filter((t) => state(m, t) === "waiting").length;
  const isOpen = pending(d);
  const initial = originalOptions(d);
  const show = preview && isOpen && initial && d.example === "layout";
  return (
    <section className={cn("surface question", isOpen && !d.deferred && "attention")} aria-label={d.title}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-caption-sm">
        <span className={cn("meta", !isOpen ? "text-cf-success-text" : "text-cf-warning-text")}>
          {isOpen ? d.deferred ? <Clock /> : <CircleHelp /> : <Check />}
          {!isOpen ? "Accepted" : d.deferred ? "Deferred" : f ? "In focus" : "Decision needed"}
        </span>
        {preview && !r.discussion && (
          <>
            <span className="question-origin">·</span>
            <span className="question-origin truncate">{tasks[0]?.title ?? r.title}</span>
          </>
        )}
        {!!waiting && <span className="ml-auto">{waiting} waiting</span>}
        <Menu
          label="Decision options"
          options={[
            { label: "View revisions", icon: History, run: () => sheet("proposal", d.id) },
            { label: "Go to " + owner.title, icon: MessageSquare, run: () => open(owner.id) },
            ...(isOpen
              ? [
                  {
                    label: d.deferred ? "Bring back" : "Decide later",
                    icon: Clock,
                    run: () =>
                      change((next) => {
                        decision(next, d.id).deferred = !d.deferred;
                      }),
                  },
                ]
              : []),
          ]}
        />
      </div>
      <h3 className="text-body font-semibold">{d.title}</h3>
      <p className="mt-1 text-caption">{isOpen ? d.detail : current(d).text}</p>
      {isOpen && current(d).text && (!initial || !preview) && (
        <p className="mt-2 text-body-sm">
          {!preview && <span className="text-cf-text-muted">Proposed · </span>}
          {current(d).text}
        </p>
      )}
      {!preview && !!tasks.length && (
        <div className="mt-2 flex flex-wrap gap-3 text-caption-sm">
          {tasks.map((t) => (
            <Jump id={t.worker} key={t.id}>
              {t.title}
            </Jump>
          ))}
        </div>
      )}
      {show && (
        <div className="choices">
          {[0, 1].map((i) => (
            <button key={i} onClick={() => sheet("answer", d.id, String(i))}>
              <MiniSidebar collapsed={i === 1} />
              <span className="flex items-center justify-between gap-1 px-2.5 py-2 text-body-sm">
                {d.options[i]}
                <ChevronRight className="size-3.5 text-cf-text-muted" />
              </span>
            </button>
          ))}
        </div>
      )}
      <div className="buttons">
        {isOpen ? (
          <>
            <Button size="sm" variant={show ? "outline" : "default"} onClick={() => focus(d.id)}>
              <MessagesSquare />
              {f ? "Resume focus" : "Discuss in focus"}
            </Button>
            {!show && (
              <Button size="sm" variant="outline" onClick={() => sheet("answer", d.id)}>
                Answer…
              </Button>
            )}
            {show && (
              <button className="ml-auto text-caption hover:text-cf-link" onClick={() => sheet("proposal", d.id)}>
                Proposal · v{d.versions.length}
              </button>
            )}
          </>
        ) : (
          <Button size="xs" variant="ghost" onClick={() => sheet("proposal", d.id)}>
            <History />
            View decision · v{d.versions.length}
          </Button>
        )}
      </div>
    </section>
  );
}

export function TaskControl({ m, t }: { m: Model; t: Task }) {
  const s = state(m, t);
  if (s === "waiting")
    return (
      <Button size="xs" variant="outline" onClick={() => sheet("answer", blocking(m, t)[0]!.id)}>
        Answer
      </Button>
    );
  if (s === "review")
    return (
      <Button size="xs" variant="outline" onClick={() => sheet("review", t.id)}>
        Review
      </Button>
    );
  if (s === "working" || s === "paused")
    return (
      <IconButton
        icon={s === "paused" ? Play : Pause}
        label={(s === "paused" ? "Resume " : "Pause ") + t.title}
        onClick={() =>
          change((n) => {
            const task = n.tasks.find((task) => task.id === t.id)!;
            task.stage = s === "paused" ? "working" : "paused";
            task.until = s === "paused" ? null : Date.now();
          })
        }
      />
    );
  return null;
}
export function RequestCard({ m, r }: { m: Model; r: Request }) {
  const tasks = tasksOf(m, r.id);
  const ds = m.decisions.filter((d) => d.request === r.id);
  const [expanded, expand] = useState(!r.outcome);
  return (
    <section className="surface" aria-label={r.title}>
      <Header
        action={
          !r.outcome && (
            <div className="flex gap-1">
              {tasks.some((t) => t.stage !== "returned" && t.stage !== "done") && (
                <IconButton icon={Reply} label="Follow up on request" onClick={() => sheet("follow", r.id)} />
              )}
              {!r.discussion && thread(m, r.owner).role === "ember" && (
                <IconButton icon={Plus} label="Assign another task" onClick={() => sheet("task", r.id)} />
              )}
              {active(m).some((t) => t.id !== r.owner) && (
                <IconButton icon={ArrowRightLeft} label="Transfer request" onClick={() => sheet("transfer", r.id)} />
              )}
            </div>
          )
        }
      >
        <button className="flex items-center gap-2 text-left" aria-expanded={expanded} onClick={() => expand(!expanded)}>
          {expanded ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}
          {r.title}
        </button>
      </Header>
      {(r.outcome || r.title !== r.goal) && <p className="px-3 py-2 text-caption">{r.outcome || r.goal}</p>}
      {expanded && (
        <>
          {tasks.map((t) => (
            <div key={t.id} className="task-row">
              <div className="min-w-0">
                <Jump id={t.worker}>{t.title}</Jump>
                <div className="truncate text-caption-sm">
                  {thread(m, t.worker).project || "No project"} · {t.from === "adopted" ? "Existing thread" : "Created here"}
                </div>
              </div>
              <TaskStatus m={m} task={t} />
              <TaskControl m={m} t={t} />
            </div>
          ))}
          {ds.map((d) => (
            <button key={d.id} className="line-button" onClick={() => sheet("proposal", d.id)}>
              <CornerDownRight className="size-4 shrink-0" />
              {d.title}
              <span className={cn("ml-auto whitespace-nowrap text-caption-sm", pending(d) && "text-cf-warning-text")}>
                {!current(d).text ? "Open question" : pending(d) ? "Proposed" : "Accepted"} · v{d.versions.length}
              </span>
            </button>
          ))}
        </>
      )}
    </section>
  );
}

function groupName(m: Model, d: Decision) {
  return m.tasks.find((t) => d.tasks.includes(t.id))?.title ?? request(m, d.request).title;
}
export function Board() {
  const { model: m, page } = useDemo();
  const [search, query] = useState("");
  const [later, showLater] = useState(false);
  const scope = page.id ? thread(m, page.id) : null;
  const needs = page.view === "needs";
  const book = page.view === "notebook";
  const settled = page.view === "settled";
  const all = scope ? [scope] : m.threads.filter((t) => t.role === "ember" || owned(m, t.id).length);
  const totals = stats(m, scope?.id);
  const match = (...s: string[]) => s.join(" ").toLowerCase().includes(search.toLowerCase().trim());
  const deferred = openDecisions(m, scope?.id).filter((d) => d.deferred);
  const groups = all
    .map((t) => {
      const rs = owned(m, t.id).filter((r) => match(t.title, r.title, r.goal, r.outcome ?? "", ...tasksOf(m, r.id).map((t) => t.title)));
      const ds = m.decisions.filter(
        (d) =>
          manager(m, d).id === t.id &&
          match(
            t.title,
            request(m, d.request).title,
            d.title,
            d.detail,
            current(d).text,
            ...m.tasks.filter((job) => d.tasks.includes(job.id)).map((job) => job.title),
          ),
      );
      const asks = ds.filter((d) => pending(d) && (!d.deferred || later));
      const reviews = team(m, t.id).filter(
        (task) => state(m, task) === "review" && match(t.title, request(m, task.request).title, task.title),
      );
      const empty = settled
        ? !t.settled || !match(t.title, t.settled)
        : needs
          ? !asks.length && !reviews.length
          : book
            ? !ds.length && !rs.some((r) => r.outcome) && (!t.brief || !match(t.title, t.brief))
            : !rs.length && (!match(t.title) || !!t.settled);
      if (empty) return null;
      return (
        <div key={t.id} className="board-group">
          <div className="flex items-center justify-between gap-2">
            <button className="group-title text-heading" onClick={() => open(t.id)}>
              <Workflow className="size-4" />
              {t.title}
              <ChevronRight className="size-4" />
            </button>
            {settled ? (
              <Button variant="outline" size="sm" onClick={() => reopen(t)}>
                <ArchiveRestore />
                Reopen
              </Button>
            ) : book && !t.settled ? (
              <IconButton label="Edit brief" icon={Pencil} onClick={() => sheet("brief", t.id)} />
            ) : (
              !needs &&
              !book &&
              t.role === "ember" &&
              !t.settled && (
                <Button variant="ghost" size="xs" onClick={() => sheet("adopt", "", t.id)}>
                  Add thread
                </Button>
              )
            )}
          </div>
          {settled ? (
            <p className="text-body">{t.settled}</p>
          ) : needs ? (
            owned(m, t.id).map((r) => {
              const questions = asks.filter((d) => d.request === r.id);
              const reports = reviews.filter((job) => job.request === r.id);
              if (!questions.length && !reports.length) return null;
              return (
                <section key={r.id} aria-label={r.title} className="grid min-w-0 gap-2">
                  {!r.discussion && (
                    <div className="flex items-center gap-1 text-caption">
                      <CornerDownRight className="size-3.5" />
                      {r.title}
                    </div>
                  )}
                  {questions.map((d) => (
                    <Question key={d.id} m={m} d={d} />
                  ))}
                  {reports.map((task) => (
                    <div className="surface p-3" key={task.id}>
                      <div className="flex items-center justify-between gap-2">
                        <span className="flex min-w-0 items-center gap-2 text-label text-cf-info-text">
                          <ClipboardCheck className="size-4 shrink-0" />
                          Review · {task.title}
                        </span>
                        <Button variant="outline" size="sm" onClick={() => sheet("review", task.id)}>
                          Review
                        </Button>
                      </div>
                      <p className="text-body-sm">{task.report}</p>
                    </div>
                  ))}
                </section>
              );
            })
          ) : book ? (
            <>
              {t.brief && (
                <div className="surface p-3">
                  <div className="meta mb-1 text-cf-text-muted">
                    <FileText />
                    Brief
                  </div>
                  <p className="text-body">{t.brief}</p>
                </div>
              )}
              {ds.map((d) => (
                <button key={d.id} className="surface notebook-entry" onClick={() => sheet("proposal", d.id)}>
                  <span className="flex flex-wrap items-center gap-2 text-caption-sm">
                    <span className={pending(d) ? "text-cf-warning-text" : "text-cf-success-text"}>
                      {!current(d).text ? "Open question" : pending(d) ? "Proposed" : "Accepted"} · v{d.versions.length}
                    </span>
                    <span>{groupName(m, d)}</span>
                    <History className="ml-auto size-3.5" />
                  </span>
                  <strong className="text-label">{d.title}</strong>
                  <span className="text-body-sm">{current(d).text || d.detail}</span>
                  {pending(d) && accepted(d) && <span className="text-caption">In force · {accepted(d)?.text}</span>}
                </button>
              ))}
              {rs
                .filter((r) => r.outcome && !r.discussion)
                .map((r) => (
                  <RequestCard key={r.id} m={m} r={r} />
                ))}
            </>
          ) : rs.length ? (
            rs.map((r) => <RequestCard key={r.id} m={m} r={r} />)
          ) : (
            <p className="text-caption">No requests yet. Ask Ember to take on work in this thread.</p>
          )}
        </div>
      );
    })
    .filter(Boolean);

  return (
    <div className="panel">
      <PaneHeader className="gap-2 px-3">
        <IconButton
          icon={ChevronLeft}
          label={scope ? "Back to conversation" : "Back to thread"}
          onClick={() => open(scope?.id ?? active(m)[0]?.id ?? "resident")}
        />
        <span className="truncate text-label">{scope?.title || "Forge"}</span>
        <span className="text-caption">/</span>
        <span className="shrink-0 text-label">{settled ? "Settled" : needs ? "Needs you" : book ? "Notebook" : "Board"}</span>
        {!settled && (
          <Menu
            label="Change scope"
            className="ml-auto"
            options={[
              { label: "All Embers", icon: Layers, run: () => go(page.view) },
              ...active(m).map((t) => ({ label: t.title, icon: Workflow, run: () => go(page.view, t.id) })),
            ]}
          >
            <Filter className="size-3.5" />
            <span className="wide">{scope ? "This Ember" : "All Embers"}</span>
            <ChevronDown />
          </Menu>
        )}
      </PaneHeader>
      <div className="page-scroll">
        <div className="reading">
          {!settled && (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <SegmentedTabs
                label="Forge views"
                items={[
                  { id: "work", label: "Work" },
                  { id: "needs", label: "Needs you · " + totals.needs },
                  { id: "notebook", label: "Notebook" },
                ]}
                value={page.view}
                onChange={(v) => go(v, page.id)}
              />
              {totals.working > 0 && (
                <Button variant="ghost" size="xs" className="text-cf-text-muted" onClick={() => nextResults(scope?.id)}>
                  <Play />
                  Simulate results
                </Button>
              )}
            </div>
          )}
          <Input
            placeholder={book ? "Find a decision…" : "Filter by thread or task…"}
            value={search}
            onChange={(e) => query(e.target.value)}
            aria-label="Filter board"
          />
          {needs && !!deferred.length && (
            <Button variant="outline" className="self-start" size="xs" onClick={() => showLater(!later)}>
              <Clock />
              {later ? "Hide" : "Show"} deferred · {deferred.length}
            </Button>
          )}
          {groups.length ? (
            groups
          ) : (
            <Empty
              title={
                search ? "No matches" : needs ? "Nothing waiting here" : settled ? "No settled Embers yet" : "Nothing recorded here yet"
              }
            >
              {deferred.length && needs ? "Deferred decisions are still on the board." : "Change scope or return to a conversation."}
            </Empty>
          )}
        </div>
      </div>
    </div>
  );
}
