import { useLayoutEffect, useRef, useState } from "react";
import {
  ArrowUp,
  ChevronLeft,
  ChevronRight,
  ClipboardList,
  CornerDownLeft,
  Flame,
  GitBranch,
  History,
  ListChecks,
  MessageSquare,
  MessagesSquare,
  Pencil,
  Plus,
  Reply,
  Send,
  Workflow,
} from "lucide-react";
import { PromptEditor, type PromptEditorHandle } from "@/components/compose/PromptEditor";
import { ClaudeMarkBrand } from "@/components/icons/ClaudeMark";
import { WorkerCardRow } from "@/components/thread/WorkerCard";
import { ThreadContext } from "@/components/thread/context";
import { PaneHeader } from "@/components/window/PaneHeader";
import { Button } from "@/components/ui/button";
import { EmberPlace } from "@/ember/components/place/EmberPlace";
import { noteEdit, noteSent } from "@/ember/components/place/ember";
import { cn } from "@/lib/utils";
import { useCardFold, useFlameState } from "./adapter";
import { change, draft, get, go, open, sheet, tell, useDemo } from "./demo";
import {
  active,
  assigned,
  beginWork,
  blocking,
  count,
  current,
  decision,
  line,
  manager,
  openDecisions,
  owned,
  request,
  state,
  stats,
  tasksOf,
  thread,
  type Line,
  type Model,
  type Task,
  type Thread,
} from "./model";
import { IconButton, Jump, Menu, TaskStatus } from "./controls";
import { FireHeader, reopen, threadActions } from "./shell";
import { MiniSidebar, Question, TaskControl } from "./work";

function workerLine(m: Model, t: Task) {
  const s = state(m, t);
  const map = {
    working: "working",
    waiting: "needs",
    paused: "stopped",
    returned: "archived",
    review: "finished",
    done: "finished",
  } as const;
  return { id: t.worker, state: map[s], since: t.since, until: t.until };
}
function Message({ msg, t, m }: { msg: Line; t: Thread; m: Model }) {
  const [expanded, expand] = useState(false);
  const folded = useCardFold(msg.ref ?? "");
  if (msg.ref && (msg.kind === "decision" || msg.kind === "request")) {
    const d = msg.kind === "decision" ? decision(m, msg.ref) : undefined;
    const r = request(m, d?.request ?? msg.ref);
    if (r.owner !== t.id)
      return d ? null : (
        <div className="separator">
          {r.title} · <Jump id={r.owner}>{thread(m, r.owner).title}</Jump>
        </div>
      );
    if (t.messages.filter((line) => line.ref === msg.ref && line.kind === msg.kind).at(-1) !== msg) return null;
    if (d) return <Question m={m} d={d} preview />;
    const jobs = tasksOf(m, r.id).filter((task) => task.stage !== "returned");
    if (!jobs.length)
      return (
        <div className="separator">
          {r.title} · {r.outcome || "Unassigned"}
        </div>
      );
    const brief = !r.outcome && m.decisions.some((d) => d.request === r.id && d.example === "layout");
    const end = r.outcome ? Math.max(...jobs.map((t) => t.until ?? t.since)) : null;
    return (
      <div className="work-card">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <button className="flex items-center gap-1.5 text-caption hover:text-cf-link" onClick={() => go("work", t.id)}>
            <ListChecks className="size-3.5" />
            {r.title}
            <ChevronRight className="size-3.5" />
          </button>
          {!r.outcome && (
            <button className="meta text-cf-text-muted hover:text-cf-link" onClick={() => sheet("follow", r.id)}>
              <Reply />
              Follow up
            </button>
          )}
          {brief && (
            <button
              className="flex items-center gap-1.5 text-caption hover:text-cf-link"
              aria-expanded={expanded}
              onClick={() => expand(!expanded)}
            >
              <Workflow className="size-3.5" />
              {count(jobs.length, "worker")}
              <ChevronRight className={cn("size-3", expanded && "rotate-90")} />
            </button>
          )}
        </div>
        {(!brief || expanded) && (
          <WorkerCardRow
            row={{ key: r.id, type: "workers", live: !r.outcome, folded, start: null, end, lines: jobs.map((task) => workerLine(m, task)) }}
          />
        )}
      </div>
    );
  }
  if (msg.kind === "marker") return <div className="separator text-caption-sm">{msg.text}</div>;
  if (msg.kind === "activity")
    return (
      <div className="my-2 flex items-center gap-1 text-caption">
        <ChevronRight className="size-3" />
        {msg.text}
      </div>
    );
  const user = msg.kind === "you";
  const ember = msg.kind === "ember" || (user && msg.role === "ember");
  return (
    <div className={cn("said text-body", ember && "cf-ember-entry")} data-start data-tail>
      {user ? (
        <div className="u">
          <div className="bubble">{msg.text}</div>
        </div>
      ) : (
        <div className={ember ? "cf-ember-line" : ""}>
          <div className="a-md">{msg.text}</div>
          {ember && msg.ref && (
            <div className="mt-2 text-caption">
              <Jump id={msg.ref}>{thread(m, msg.ref).title}</Jump>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function FocusContext({ m, t }: { m: Model; t: Thread }) {
  const d = decision(m, t.focus!.decision);
  const [both, compare] = useState(false);
  const owner = manager(m, d);
  const attached = m.tasks.filter((task) => d.tasks.includes(task.id));
  return (
    <div className="surface focus-context">
      <div className="flex flex-wrap items-center gap-1.5 text-caption">
        <MessagesSquare className="size-4 text-cf-link" />
        <Jump id={owner.id}>{owner.title}</Jump>
        {!request(m, d.request).discussion && <span>{request(m, d.request).title}</span>}
      </div>
      <span className="mt-2 block text-caption">
        {t.focus!.handed
          ? "Closed discussion"
          : attached.length
            ? "Discuss privately. Only the handoff goes to the affected agents."
            : "Only the handoff goes back to the owner. No workers will be interrupted."}
      </span>
      <div className="buttons">
        <Button size="xs" variant="outline" onClick={() => sheet("proposal", d.id)}>
          <History />
          Revisions · {d.versions.length}
        </Button>
        {d.example === "layout" && (
          <Button size="xs" variant="outline" onClick={() => compare(!both)}>
            {both ? "Hide comparison" : "Compare layouts"}
          </Button>
        )}
        {attached.map((task) => (
          <Button size="xs" variant="ghost" key={task.id} onClick={() => open(task.worker)}>
            <Workflow />
            {task.title}
          </Button>
        ))}
      </div>
      {both && (
        <div className="choices">
          <MiniSidebar collapsed={false} />
          <MiniSidebar collapsed />
        </div>
      )}
    </div>
  );
}

function WorkerContext({ m, task }: { m: Model; task: Task }) {
  const r = request(m, task.request);
  const d = blocking(m, task)[0];
  return (
    <div className="surface focus-context">
      <div className="flex flex-wrap items-center gap-2 text-caption">
        <Workflow className="size-4" />
        <Jump id={r.owner}>{thread(m, r.owner).title}</Jump> / {r.title}
        <span className="ml-auto">
          <TaskStatus m={m} task={task} />
        </span>
      </div>
      <p className="my-2 text-body-sm">{r.goal}</p>
      <div className="buttons">
        <TaskControl m={m} t={task} />
        {d && (
          <Button size="xs" variant="outline" onClick={() => sheet("proposal", d.id)}>
            See decision
          </Button>
        )}
        {!r.outcome && (
          <Button size="xs" variant="outline" onClick={() => sheet("revise", task.id, "worker")}>
            <Pencil />
            Propose a change
          </Button>
        )}
        {task.from === "adopted" && (
          <Button size="xs" variant="ghost" onClick={() => sheet("release", task.id)}>
            Return to Active
          </Button>
        )}
      </div>
    </div>
  );
}

function send(t: Thread, text: string) {
  change((m) => {
    const dest = thread(m, t.id);
    if (dest.role === "ember" && /^\/(?:work|request)\s+\S/i.test(text)) {
      beginWork(m, dest, text.replace(/^\/\w+\s+/, ""));
      return;
    }
    line(dest, "you", text);
    if (dest.role === "focus") {
      const d = decision(m, dest.focus!.decision);
      const compare = /compare|alternative|trade|option/i.test(text);
      const options =
        d.example === "layout"
          ? "Showing the blocked rows adds a keyboard stop for each question, and you can jump directly to one. A count always takes one row, but you have to expand the project before you can act. I’d keep the blocked rows and skip quiet ones."
          : d.example === "runtime"
            ? "Both release lines give existing installations the fix sooner. Next release only keeps the testing surface smaller, but current installations would need an upgrade."
            : d.example === "dictation"
              ? "Ten minutes covers a series of edits and then frees memory. Keeping the model loaded until quit avoids every later cold start at a constant memory cost."
              : current(d).text
                ? d.detail + " " + current(d).reason
                : "The smallest option is to keep the current scope. If you want a change, describe who should be affected and what they should do differently.";
      line(
        dest,
        "agent",
        compare ? options : "I’ll keep that here. You can include it in the decision when you hand back, or leave it private.",
      );
    } else if (dest.role === "ember") {
      const peer = active(m).find((p) => p.id !== dest.id && text.toLowerCase().includes(p.title.toLowerCase()));
      if (peer || /status|block|waiting|progress|going|update|need|working/i.test(text)) {
        const id = peer?.id ?? dest.id;
        const s = stats(m, id);
        const q = openDecisions(m, id)[0];
        line(
          dest,
          "ember",
          thread(m, id).title +
            " has " +
            s.working +
            " working, " +
            s.waiting +
            " waiting and " +
            s.reviews +
            " in review." +
            (q ? " The open question is “" + q.title + "”" : ""),
          peer?.id,
        );
      } else {
        line(dest, "ember", "I’ve kept this with our discussion. Use New request below if you want me to assign a worker.");
      }
    } else if (assigned(m, t.id)) {
      const owner = thread(m, request(m, assigned(m, t.id)!.request).owner);
      line(owner, "activity", "You wrote to " + t.title + " · " + text, t.id);
      line(dest, "agent", "I’ve recorded the clarification. " + owner.title + " will see it with my next update.");
    } else
      line(dest, "agent", "I’ve added that to our discussion. We can keep planning here or promote this thread to coordinate the work.");
  });
}
function Composer({ t }: { t: Thread }) {
  const text = useDemo((s) => s.drafts[t.id] || "");
  const m = useDemo((s) => s.model);
  const editor = useRef<PromptEditorHandle>(null);
  const dock = useRef<HTMLDivElement>(null);
  const id = "desk-" + t.id;
  const ember = t.role === "ember";
  const flame = useFlameState();
  const cmd = text.trim().toLowerCase();
  const worker = assigned(m, t.id);
  const trigger = ember ? "/demote" : !worker && !t.focus ? "/ember" : "";
  const command = ember ? "demote" : "promote";
  function submit() {
    const value = get().drafts[t.id]?.trim() ?? "";
    if (!value) return;
    if (trigger && value.toLowerCase() === trigger) {
      draft(t.id, "");
      return sheet(command, t.id);
    }
    if (ember)
      noteSent(
        id,
        {
          text: value,
          attachments: [],
          model: null,
          effort: null,
          permission: "auto",
          worktree: null,
          base: null,
          projects: null,
          workspace: null,
          primary: null,
          phase: "idle",
          error: null,
          notice: null,
          citations: {},
        },
        dock.current,
      );
    draft(t.id, "");
    send(t, value);
    editor.current?.focus();
  }
  function write(value: string) {
    draft(t.id, value);
    if (ember) noteEdit(id, value);
  }
  const status = stats(m, t.id);
  const placeholder = ember ? "Tell Ember what you want done…" : t.focus ? "Explore this decision…" : "Reply or ask anything…";
  return (
    <div className="dock" ref={dock}>
      {trigger && cmd.startsWith("/") && trigger.startsWith(cmd) && (
        <div className="surface mb-1">
          <button
            className="line-button"
            onClick={() => {
              draft(t.id, "");
              sheet(command, t.id);
            }}
          >
            <Flame />
            {trigger} · {ember ? "Demote to thread" : "Promote to Ember"}
          </button>
        </div>
      )}
      {ember && flame !== "attention" && (
        <div className="cf-ember-lookout" onMouseDown={(e) => e.preventDefault()}>
          <EmberPlace id={id} name="composer" size="composer" state={flame} />
        </div>
      )}
      <div className="editor-frame">
        <div className="ccard">
          <div className="min-w-0">
            <PromptEditor
              key={t.id}
              draftKey={t.id}
              value={text}
              disabled={false}
              placeholder={placeholder}
              handleRef={editor}
              onChange={write}
              onSubmit={submit}
              onPasteFiles={() => tell("This demo accepts text only.")}
              onPreviewChip={() => false}
              triggers={[]}
              onTrigger={() => {}}
              onCompletionKey={() => false}
              completionAria={null}
            />
          </div>
          <div className="composer-actions">
            {ember ? (
              <>
                <Button size="xs" variant="ghost" onClick={() => sheet("send", t.id)}>
                  <Plus />
                  New request
                </Button>
                <Button size="xs" variant="ghost" onClick={() => sheet("newFocus", t.id)}>
                  <MessagesSquare />
                  Start focus
                </Button>
                <Button size="xs" variant="ghost" className="hide-small" onClick={() => sheet("ask", t.id)}>
                  <Send />
                  Ask across Forge
                </Button>
              </>
            ) : t.focus ? (
              <Button size="xs" variant="outline" onClick={() => sheet("handoff", t.id)}>
                <Send />
                Hand back…
              </Button>
            ) : worker ? (
              <Button size="xs" variant="ghost" onClick={() => open(request(m, worker.request).owner)}>
                <CornerDownLeft />
                Back to owner
              </Button>
            ) : (
              <Button size="xs" variant="ghost" onClick={() => sheet("promote", t.id)}>
                <Flame />
                Promote to Ember…
              </Button>
            )}
            <span className="flex-1" />
            {ember && status.working > 0 && (
              <button
                className="meta hide-small text-cf-text-muted hover:text-cf-link"
                aria-label="Working threads"
                onClick={() => go("work", t.id)}
              >
                <Workflow />
                {status.working} working
              </button>
            )}
            <span className="meta model-name text-cf-text-muted">
              <ClaudeMarkBrand />
              Opus 5.5 High
            </span>
            <Button
              size="icon-sm"
              aria-label="Send message"
              className="rounded-full disabled:bg-cf-surface-sunken disabled:text-cf-text-muted"
              disabled={!cmd}
              onClick={submit}
            >
              <ArrowUp />
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}

export function Conversation({ t, legacy = false }: { t: Thread; legacy?: boolean }) {
  const m = useDemo((s) => s.model);
  const migrated = t.role === "ember" && !t.settled;
  const ember = legacy || migrated;
  const worker = assigned(m, t.id);
  const parent = t.focus ? manager(m, decision(m, t.focus.decision)) : worker ? thread(m, request(m, worker.request).owner) : null;
  const first = t.messages.map((msg) => (msg.kind === "marker" ? msg.text : "")).lastIndexOf("Promoted to Ember");
  const [past, showPast] = useState(false);
  const [details, showDetails] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const length = t.messages.length;
  useLayoutEffect(() => {
    if (list.current && length > 0) list.current.scrollTop = list.current.scrollHeight;
  }, [t.id, length, ember]);
  const before = first >= 0 && ember;
  return (
    <ThreadContext value={{ threadId: t.id, cwd: "" }}>
      <div className="panel cf-thread @container/ember">
        <PaneHeader className="gap-2 px-3">
          {parent ? (
            <IconButton label={"Back to " + parent.title} icon={ChevronLeft} onClick={() => open(parent.id)} />
          ) : (
            <MessageSquare className="size-4 shrink-0 text-cf-text-muted" />
          )}
          <span className="truncate text-label">{legacy ? "Ember" : t.title}</span>
          {t.focus && (
            <span className="meta text-cf-link">
              <MessagesSquare />
              Focus
            </span>
          )}
          {!ember && !parent && t.branch && (
            <span className="meta branch">
              <GitBranch />
              {t.branch}
            </span>
          )}
          <div className="flex-1" />
          {legacy ? (
            <Button
              size="sm"
              onClick={() => {
                go("thread", "resident");
                tell(t.title + " retained the same chat and task IDs.");
              }}
            >
              {migrated ? "Move into Forge" : "Return to demo"}
            </Button>
          ) : (
            <>
              {!parent && !ember && !t.settled && (
                <Button
                  variant="outline"
                  size="sm"
                  className="shorten"
                  aria-label="Promote to Ember"
                  onClick={() => sheet("promote", t.id)}
                >
                  <Flame />
                  <span>Promote to Ember</span>
                </Button>
              )}
              {t.focus && !t.focus.handed && (
                <Button variant="outline" size="sm" onClick={() => sheet("handoff", t.id)}>
                  <Send />
                  Hand back
                </Button>
              )}
              {ember && <IconButton label="View coordination" icon={History} onClick={() => sheet("activity", t.id)} />}
              {!ember && owned(m, t.id).length > 0 && (
                <IconButton label="Work board" icon={ClipboardList} onClick={() => go("work", t.id)} />
              )}
              <Menu options={threadActions(m, t)} label="Thread actions" />
            </>
          )}
        </PaneHeader>
        {ember && <FireHeader t={t} legacy={legacy} />}
        <div ref={list} className="page-scroll conversation">
          <div className="messages">
            {worker && <WorkerContext task={worker} m={m} />}
            {t.focus && <FocusContext m={m} t={t} />}
            {t.legacy && !legacy && <div className="separator text-caption-sm">Original Ember conversation · history retained</div>}
            {before && first > 0 && (
              <button className="prior" aria-expanded={past} onClick={() => showPast(!past)}>
                <History className="size-3.5" />
                {!past && <span className="prior-title">Promoted to Ember · </span>}
                {past
                  ? "Hide earlier conversation"
                  : t.messages.slice(0, first).some((msg) => msg.role === "ember")
                    ? "Earlier conversation"
                    : "Earlier planning"}{" "}
                · {count(t.messages.slice(0, first).filter((l) => ["you", "agent", "ember"].includes(l.kind)).length, "message")}
                <ChevronRight className={cn("size-3", past && "rotate-90")} />
              </button>
            )}
            {t.messages.map((msg, i) => {
              if (before && !past && first > 0 && i <= first) return null;
              if (msg.kind === "activity" && (msg.role === "ember" || msg.ref)) return null;
              return <Message key={i} t={t} m={m} msg={msg} />;
            })}
            {t.focus && !t.focus.handed && (
              <div className="buttons">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => send(t, "Compare the alternatives. What changes for the people using this?")}
                >
                  Compare tradeoffs
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => send(t, "Keep the change scoped to this request. Leave other projects alone.")}
                >
                  Limit the scope
                </Button>
              </div>
            )}
            {t.messages.length === 0 && (
              <div className="empty-chat">
                <h2 className="text-heading">{ember ? "What should Ember coordinate?" : "What should we work on?"}</h2>
                <p className="text-caption">{t.brief || "Start with a question or a plan."}</p>
              </div>
            )}
            {!parent && !ember && !t.settled && t.messages.some((msg) => msg.kind === "activity" && msg.ref) && (
              <div className="buttons">
                <Button variant="ghost" size="xs" onClick={() => showDetails(!details)}>
                  <History />
                  {details ? "Hide" : "Show"} coordination history
                </Button>
                {details && (
                  <div className="w-full text-caption">
                    {t.messages
                      .filter((msg) => msg.kind === "activity" && msg.role === "ember")
                      .map((msg, i) => (
                        <p key={i}>{msg.text}</p>
                      ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
        {legacy ? (
          <div className="footer-note">
            {migrated
              ? "Preview · This conversation, its requests and private history move into Forge as " + t.title + "."
              : "Preview · You’ve already settled or demoted this conversation in the demo. Your changes will stay in place."}
          </div>
        ) : t.settled ? (
          <div className="footer-note">
            <span>{t.settled}</span>
            <Button size="sm" onClick={() => reopen(t)}>
              Reopen
            </Button>
          </div>
        ) : parent?.settled ? (
          <div className="footer-note">
            Saved with {parent.title}.
            <Button size="sm" onClick={() => open(parent.id)}>
              View settled Ember
            </Button>
          </div>
        ) : t.focus?.handed ? (
          <div className="footer-note">
            Discussion saved with the decision.
            <Button size="sm" onClick={() => open(parent!.id)}>
              Return to {parent!.title}
            </Button>
          </div>
        ) : (
          <Composer key={t.id} t={t} />
        )}
      </div>
    </ThreadContext>
  );
}
