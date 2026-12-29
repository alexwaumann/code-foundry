import { useState, type ReactNode } from "react";
import { ArrowRight, Check, History, MessagesSquare, Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { change, close, draft, focus, get, go, open, reset, sheet, tell, useDemo, type Modal } from "./demo";
import {
  accepted,
  active,
  addQuestion,
  addRequest,
  addTask,
  beginWork,
  blocking,
  canDemote,
  canSettle,
  count,
  current,
  decision,
  demote,
  finish,
  focusFor,
  initiateFocus,
  line,
  makeThread,
  manager,
  openDecisions,
  owned,
  pending,
  promote,
  propose,
  recipients,
  regular,
  request,
  resolve,
  returnThread,
  state,
  stats,
  tasksOf,
  team,
  thread,
  transfer,
  type Decision,
  type Model,
  type Thread,
} from "./model";
import { Field, IconButton, Jump } from "./controls";
import { Palette } from "./shell";
import { originalOptions, questionAnswer } from "./work";

function Card({
  title,
  hint,
  children,
  buttons,
  className,
}: {
  title: string;
  hint?: ReactNode;
  children: ReactNode;
  buttons?: ReactNode;
  className?: string;
}) {
  return (
    <DialogContent className={cn("dialog-frame", className)}>
      <div className="dialog-heading">
        <div className="flex items-center justify-between gap-2">
          <DialogTitle>{title}</DialogTitle>
          <IconButton label="Close" icon={X} onClick={close} />
        </div>
        <DialogDescription className={hint ? "mt-1" : "sr-only"}>{hint ?? title}</DialogDescription>
      </div>
      <div className="dialog-body">{children}</div>
      {buttons && (
        <div className="dialog-buttons">
          <Button variant="ghost" size="sm" onClick={close}>
            Cancel
          </Button>
          {buttons}
        </div>
      )}
    </DialogContent>
  );
}
function Route({ from, to }: { from: string; to: string }) {
  return (
    <div className="route">
      <span>{from}</span>
      <ArrowRight className="size-4 shrink-0 text-cf-text-muted" />
      <strong>{to}</strong>
    </div>
  );
}
function Picker({ label, items, value, setValue }: { label: string; items: Thread[]; value: string; setValue: (id: string) => void }) {
  return (
    <Field label={label}>
      <select value={value} onChange={(e) => setValue(e.target.value)}>
        {items.map((t) => (
          <option key={t.id} value={t.id}>
            {t.title}
            {t.project ? " · " + t.project : ""}
          </option>
        ))}
      </select>
    </Field>
  );
}
function Promote({ t }: { t: Thread }) {
  const [brief, edit] = useState(t.brief || t.messages.filter((l) => l.kind === "you").at(-1)?.text || "");
  function apply(run: boolean) {
    change((m) => promote(m, thread(m, t.id), brief.trim(), run), t.id);
    open(t.id);
    tell(run ? "Promoted · sample work started" : "Promoted · no new work started");
  }
  return (
    <Card
      title="Promote to Ember"
      hint={t.title}
      buttons={
        <>
          <Button variant="outline" size="sm" onClick={() => apply(false)}>
            Promote only
          </Button>
          <Button size="sm" disabled={!brief.trim()} onClick={() => apply(true)}>
            Promote and start
          </Button>
        </>
      }
    >
      <Route from="Active" to="Forge" />
      <p>Keep this thread, its plan and your draft. Ember will coordinate agents here. Their activity moves behind the history button.</p>
      <Field label="What should Ember own?">
        <Textarea rows={4} value={brief} onChange={(e) => edit(e.target.value)} />
      </Field>
      <p className="text-caption">Promote only saves the brief. Promote and start sends it as your first request.</p>
    </Card>
  );
}
function Demote({ m, t }: { m: Model; t: Thread }) {
  const tasks = team(m, t.id).filter((task) => task.stage !== "returned");
  const adopted = tasks.filter((task) => task.from === "adopted");
  const children = tasks.length - adopted.length;
  const blocked = !canDemote(m, t);
  return (
    <Card
      title="Demote to a regular thread?"
      hint={t.title}
      buttons={
        blocked ? (
          <Button size="sm" onClick={() => go("needs", t.id)}>
            Resolve outstanding decisions
          </Button>
        ) : (
          <Button
            size="sm"
            onClick={() => {
              change((next) => demote(next, thread(next, t.id)), t.id);
              open(t.id);
              tell("Back in Active · automatic delegation off");
            }}
          >
            Demote to thread
          </Button>
        )
      }
    >
      <Route from="Forge" to="Active" />
      <p>You’ll see regular replies and tool activity again. The conversation, notebook and open requests stay with this thread.</p>
      {children > 0 && (
        <p>
          <b>{count(children, "created thread")}</b> will stay linked. You’ll manage any remaining work directly.
        </p>
      )}
      {adopted.length > 0 && (
        <p>
          <b>Return to Active</b> · {adopted.map((task) => task.title).join(", ")}. These existing threads keep their history.
        </p>
      )}
      {blocked && (
        <p className="text-cf-warning-text">An adopted thread still needs your answer or review. Resolve it before returning the thread.</p>
      )}
      <p className="text-caption">Earlier Ember messages stay private. Demotion won’t stop a running worker.</p>
    </Card>
  );
}
function Project({ label, value, choose }: { label: string; value: string; choose: (choice: string) => void }) {
  return (
    <Field label={label}>
      <select value={value} onChange={(e) => choose(e.target.value)}>
        <option value="">No project</option>
        {["code-foundry", "foundry-api", "foundry-site"].map((p) => (
          <option key={p}>{p}</option>
        ))}
      </select>
    </Field>
  );
}
function NewThread({ ember }: { ember: boolean }) {
  const [title, name] = useState("");
  const [project, choose] = useState(ember ? "" : "code-foundry");
  const [brief, edit] = useState("");
  function create() {
    let id = "";
    change((m) => {
      const t = makeThread(m, title.trim(), ember ? "ember" : "thread", project, brief.trim());
      id = t.id;
    });
    open(id);
    tell("Created · no work started");
  }
  return (
    <Card
      title={ember ? "New Ember" : "New thread"}
      hint={
        ember
          ? "Start a group of related work in Forge. You can add projects later."
          : "Start a conversation. You can promote it when the plan is ready."
      }
      buttons={
        <Button size="sm" disabled={!title.trim()} onClick={create}>
          Create {ember ? "Ember" : "thread"}
        </Button>
      }
    >
      <Field label="Name">
        <Input
          maxLength={100}
          value={title}
          placeholder={ember ? "Bug fixes" : "Explore a change"}
          onChange={(e) => name(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && title.trim()) create();
          }}
        />
      </Field>
      <Project label="Default project" value={project} choose={choose} />
      {ember && (
        <Field label="Brief (optional)">
          <Textarea value={brief} onChange={(e) => edit(e.target.value)} placeholder="What should this Ember coordinate?" />
        </Field>
      )}
    </Card>
  );
}
function Routing({ m, modal }: { m: Model; modal: Modal }) {
  const { id, action, target } = modal;
  const moving = action === "transfer";
  const ask = action === "ask";
  const r = moving ? request(m, id) : null;
  const list = active(m).filter((t) => t.id !== (r?.owner ?? id));
  const candidates = regular(m).filter((t) => !owned(m, t.id).some((r) => !r.outcome) && !openDecisions(m, t.id).length);
  const [to, choose] = useState(target || list[0]?.id || "");
  const [from, pick] = useState(id || candidates[0]?.id || "");
  const [text, edit] = useState(ask ? "What’s in progress, and what needs me?" : "");
  const dest = list.find((t) => t.id === to);
  const src = m.threads.find((t) => t.id === from);
  if (!dest || (!r && !src))
    return (
      <Card title={dest ? "No available threads" : "No other Ember available"}>
        <p>
          {dest
            ? "Active threads with their own assignments stay independent. Start a new thread to add it here."
            : "Create another Ember before sending work between groups."}
        </p>
        <Button size="sm" onClick={() => sheet(dest ? "new" : "newEmber")}>
          <Plus />
          {dest ? "New thread" : "New Ember"}
        </Button>
      </Card>
    );
  function commit() {
    if (ask) {
      const s = stats(m, to);
      const q = openDecisions(m, to)[0];
      change((n) => {
        const t = thread(n, id);
        line(t, "you", "Ask " + dest!.title + " · " + text.trim());
        line(t, "activity", "Read the work summary of " + dest!.title, to);
        line(
          t,
          "ember",
          dest!.title +
            " · " +
            s.working +
            " working, " +
            s.waiting +
            " waiting, " +
            s.reviews +
            " in review. " +
            (q ? q.title : owned(m, to)[0]?.title || "No requests yet."),
          to,
        );
      });
      open(id);
      return;
    }
    change(
      (n) => {
        const owner = thread(n, to);
        if (r) transfer(n, request(n, id), owner);
        else {
          const old = thread(n, from);
          const work = addRequest(n, owner, old.title, text.trim() || "Continue from the worker’s existing plan.");
          addTask(n, work, old.title, work.goal, old.project, old);
          line(owner, "ember", "I’ve taken over " + old.title + ". Its existing checkout and conversation stay with it.");
          line(owner, "request", work.title, work.id);
        }
      },
      r ? "" : from,
    );
    open(to);
    tell(r ? "Request moved with its workers and decisions." : "Existing thread assigned · no new copy");
  }
  return (
    <Card
      title={r ? "Transfer request" : ask ? "Ask across Forge" : "Move a thread to Ember"}
      hint={
        r
          ? "Move the request, related tasks and decisions together."
          : ask
            ? "Check another group without leaving this conversation."
            : "The existing thread becomes a worker and leaves Active."
      }
      buttons={
        <Button size="sm" onClick={commit} disabled={ask && !text.trim()}>
          {r ? "Transfer request" : ask ? "Ask for status" : "Assign thread"}
        </Button>
      }
    >
      {r ? (
        <>
          <p className="text-label">{r.title}</p>
          <Route from={thread(m, r.owner).title} to={dest.title} />
          <p className="text-caption">
            {count(tasksOf(m, r.id).length, "task")} · {count(m.decisions.filter((d) => d.request === r.id).length, "decision")} · Any open
            focus follows the request.
          </p>
        </>
      ) : (
        !ask && (
          <>
            <Picker label="Existing thread" items={candidates} value={from} setValue={pick} />
            <p className="text-caption">
              Keep {src?.branch || "the current checkout"}. The manager can read this thread’s work summary and send new instructions. Its
              existing permissions stay in place.
            </p>
          </>
        )
      )}
      <Picker label={ask ? "Read from" : "Ember"} items={list} value={to} setValue={choose} />
      {!r && (
        <Field label={ask ? "Status question" : "Instructions (optional)"}>
          <Textarea value={text} rows={2} onChange={(e) => edit(e.target.value)} placeholder="Continue from the existing plan." />
        </Field>
      )}
      <p className="text-caption">
        {ask
          ? "This example reads live counts and the first open question. It does not send private messages to workers."
          : r
            ? "The source conversation keeps a link. Future reports go to the new owner."
            : "Return the worker to Active from its thread menu, or demote the Ember."}
      </p>
    </Card>
  );
}
function Settle({ m, t }: { m: Model; t: Thread }) {
  const ok = canSettle(m, t);
  const openWork = owned(m, t.id).filter((r) => !r.outcome);
  const [text, edit] = useState(
    owned(m, t.id)
      .map((r) => r.title + " · " + r.outcome)
      .join("\n") ||
      t.brief ||
      "No open work.",
  );
  return (
    <Card
      title={ok ? "Settle this Ember?" : "Work still needs an owner"}
      hint={t.title}
      buttons={
        ok ? (
          <Button
            size="sm"
            disabled={!text.trim()}
            onClick={() => {
              change((n) => {
                const dest = thread(n, t.id);
                dest.settled = text.trim();
                line(dest, "marker", "Settled");
              });
              open(t.id);
            }}
          >
            Settle Ember
          </Button>
        ) : (
          <Button size="sm" onClick={() => go(openWork.length ? "work" : "needs", t.id)}>
            {openWork.length ? "Open work board" : "Review decisions"}
          </Button>
        )
      }
    >
      {ok ? (
        <>
          <Field label="Closing note">
            <Textarea value={text} rows={4} onChange={(e) => edit(e.target.value)} />
          </Field>
          <p>Keep its conversation and notebook in Settled. Reopening won’t restart completed work.</p>
        </>
      ) : (
        <>
          <p>
            {openWork.length
              ? "Finish these requests or transfer them to another Ember before settling."
              : "Resolve open decisions before settling this Ember."}
          </p>
          {openWork.map((r) => (
            <div key={r.id} className="flex items-center justify-between gap-2">
              {r.title}
              {active(m).length > 1 && (
                <Button size="xs" variant="outline" onClick={() => sheet("transfer", r.id)}>
                  Transfer
                </Button>
              )}
            </div>
          ))}
        </>
      )}
    </Card>
  );
}

function Revisions({ m, d }: { m: Model; d: Decision }) {
  const live = accepted(d);
  const owner = manager(m, d);
  return (
    <Card
      title={d.title}
      hint={owner.title + " / " + request(m, d.request).title}
      buttons={
        !owner.settled && (
          <>
            <Button variant="outline" size="sm" onClick={() => sheet("revise", d.id)}>
              Propose revision
            </Button>
            {pending(d) && (
              <Button size="sm" onClick={() => sheet("answer", d.id)}>
                Answer…
              </Button>
            )}
          </>
        )
      }
    >
      <p>{d.detail}</p>
      {d.versions
        .map((v, i) => (
          <section className="surface p-3" key={i}>
            <div className="flex items-center gap-2 text-caption-sm">
              <span className={cn(v === live ? "text-cf-success-text" : v === current(d) && "text-cf-warning-text")}>
                v{i + 1} ·{" "}
                {!v.text
                  ? "Original question"
                  : v === live
                    ? "Accepted · in force"
                    : v === current(d)
                      ? "Proposed"
                      : v.accepted
                        ? "Superseded"
                        : "Earlier proposal"}
              </span>
              <span>· {v.author}</span>
              {v.acceptedAt && <span className="ml-auto">Accepted by you · {new Date(v.acceptedAt).toLocaleDateString()}</span>}
            </div>
            <p className="my-1 text-label">{v.text || d.title}</p>
            <p className="text-caption">{v.reason}</p>
            {v.source && <Jump id={v.source}>Open discussion</Jump>}
          </section>
        ))
        .reverse()}
      {pending(d) && (
        <Button className="justify-self-start" size="sm" variant="outline" onClick={() => focus(d.id)}>
          <MessagesSquare />
          {focusFor(m, d) ? "Resume focus" : "Discuss in focus"}
        </Button>
      )}
    </Card>
  );
}

function Answer({ m, modal }: { m: Model; modal: Modal }) {
  const { id, action, target } = modal;
  const handoff = action === "handoff" ? thread(m, id) : null;
  const d = decision(m, handoff?.focus?.decision ?? id);
  const owner = manager(m, d);
  const [base, refresh] = useState(handoff?.focus?.base ?? d.versions.length);
  const key = "handoff-" + id;
  const drafts = get().drafts;
  const [selected, select] = useState(handoff && key in drafts ? -1 : Number(target || 0));
  const suggestion = handoff ? d.versions[base - 1]! : questionAnswer(d, selected);
  const notes = handoff?.messages.filter((l) => l.kind === "you") ?? [];
  const [text, write] = useState(drafts[key] ?? suggestion.text);
  const [reason, explain] = useState(drafts[key + "-reason"] ?? suggestion.reason);
  function edit(value: string) {
    write(value);
    if (handoff) draft(key, value);
  }
  function why(value: string) {
    explain(value);
    if (handoff) draft(key + "-reason", value);
  }
  const outdated = base !== d.versions.length;
  const jobs = recipients(m, d);
  const resumed = jobs.filter((t) => state(m, t) === "waiting" && blocking(m, t).length === 1);
  function choose(i: number) {
    select(i);
    if (i < 0) return;
    edit(questionAnswer(d, i).text);
    why(questionAnswer(d, i).reason);
  }
  function confirm() {
    let success = false;
    change((n) => {
      success = resolve(n, decision(n, d.id), base, text.trim(), reason.trim(), handoff ? thread(n, handoff.id) : undefined);
    });
    if (!success) return tell("This decision changed. Reopen it to review the latest version.");
    if (handoff || (get().page.id === owner.id && get().page.view === "thread")) open(owner.id);
    tell("Decision accepted · " + resumed.length + " resumed");
  }
  return (
    <Card
      title={handoff ? "Hand back to " + owner.title : "Review decision"}
      hint={d.title}
      buttons={
        <Button size="sm" disabled={!text.trim() || outdated || !pending(d)} onClick={confirm}>
          <Check />
          Confirm{resumed.length > 0 ? " and resume " + resumed.length : " decision"}
        </Button>
      }
    >
      {outdated && (
        <div className="surface p-3">
          <p className="text-label text-cf-warning-text">The proposal changed during focus</p>
          <p className="my-2">
            v{d.versions.length} · {current(d).text}
          </p>
          <div className="buttons">
            <Button size="xs" variant="outline" onClick={() => refresh(d.versions.length)}>
              I reviewed v{d.versions.length} · keep my draft
            </Button>
            <Button
              size="xs"
              variant="outline"
              onClick={() => {
                choose(0);
                refresh(d.versions.length);
              }}
            >
              Use v{d.versions.length}
            </Button>
          </div>
        </div>
      )}
      {!outdated && (
        <div className="flex flex-wrap gap-2">
          {d.options.map((opt, i) => (
            <Button
              key={i}
              aria-pressed={selected === i}
              variant={selected === i ? "secondary" : "outline"}
              size="sm"
              onClick={() => choose(i)}
            >
              {selected === i && <Check />}
              {originalOptions(d) || !current(d).text ? opt : i ? (accepted(d) ? "Keep accepted" : "Keep scope") : "Use proposal"}
            </Button>
          ))}
        </div>
      )}
      <Field label="Decision">
        <Textarea
          value={text}
          rows={3}
          placeholder="What should Ember take back?"
          onChange={(e) => {
            edit(e.target.value);
            select(-1);
          }}
        />
      </Field>
      <Field label="Why">
        <Textarea value={reason} rows={2} onChange={(e) => why(e.target.value)} />
      </Field>
      {!!notes.length && (
        <details className="text-caption">
          <summary className="cursor-pointer">Include a note from focus · {notes.length}</summary>
          {notes.map((note, i) => (
            <div key={i} className="mt-2 flex items-center gap-2">
              <span className="flex-1">{note.text}</span>
              <Button
                variant="outline"
                size="xs"
                disabled={text.includes(note.text)}
                onClick={() => {
                  select(-1);
                  edit(text.trim() + "\n" + note.text);
                }}
              >
                Include
              </Button>
            </div>
          ))}
        </details>
      )}
      <div className="surface p-3">
        <div className="mb-1 text-label">Send to</div>
        {jobs.map((job) => (
          <div key={job.id} className="flex items-center justify-between gap-3 py-1">
            <span>{job.title}</span>
            <span className="text-caption-sm">{resumed.includes(job) ? "Will resume" : "Receives update"}</span>
          </div>
        ))}
        {!jobs.length && <p>{owner.title} only</p>}
      </div>
      <p className="text-caption">
        Only the decision and reason go to the listed workers.{" "}
        {handoff
          ? "The discussion stays linked in the notebook."
          : focusFor(m, d)
            ? "This closes the open focus discussion."
            : "The notebook keeps earlier versions."}
      </p>
    </Card>
  );
}

function Revise({ m, modal }: { m: Model; modal: Modal }) {
  const worker = modal.target === "worker" ? m.tasks.find((t) => t.id === modal.id) : undefined;
  const d = worker ? m.decisions.find((q) => q.tasks.includes(worker.id)) : decision(m, modal.id);
  const [title, name] = useState(d?.title ?? "");
  const [text, edit] = useState(d ? current(d).text : "");
  const [reason, why] = useState("");
  const author = worker ? worker.title : "You";
  function submit() {
    change((n) => {
      if (d) propose(n, decision(n, d.id), text.trim(), reason.trim(), author);
      else if (worker)
        addQuestion(
          n,
          request(n, worker.request),
          [worker],
          title.trim(),
          reason.trim(),
          ["Use proposal", "Keep scope"],
          text.trim(),
          reason.trim(),
          author,
        );
    });
    tell("Proposed · waiting for a decision");
  }
  return (
    <Card
      title={worker ? "Propose from this worker" : "Propose a revision"}
      hint={d?.title ?? worker?.title}
      buttons={
        <Button size="sm" disabled={!text.trim() || !title.trim() || !reason.trim()} onClick={submit}>
          Save proposal
        </Button>
      }
    >
      {!d && (
        <Field label="Question">
          <Input value={title} onChange={(e) => name(e.target.value)} />
        </Field>
      )}
      <Field label="Proposed decision">
        <Textarea rows={3} value={text} onChange={(e) => edit(e.target.value)} />
      </Field>
      <Field label="Reason or finding">
        <Textarea value={reason} onChange={(e) => why(e.target.value)} />
      </Field>
      <p className="text-caption">
        The affected tasks wait for an answer. An accepted version stays in force until a replacement is confirmed.
      </p>
    </Card>
  );
}
function Result({ m, modal }: { m: Model; modal: Modal }) {
  const task = m.tasks.find((t) => t.id === modal.id)!;
  const r = request(m, task.request);
  const release = modal.action === "release";
  const [reason, write] = useState("");
  const blocked = blocking(m, task).length || task.stage === "review";
  if (release)
    return (
      <Card
        title="Return to Active?"
        hint={task.title}
        buttons={
          blocked ? (
            <Button size="sm" onClick={() => go("needs", r.owner)}>
              Resolve outstanding work
            </Button>
          ) : (
            <Button
              size="sm"
              onClick={() => {
                change(
                  (n) =>
                    returnThread(
                      n,
                      n.tasks.find((t) => t.id === task.id)!,
                    ),
                  task.worker,
                );
                open(task.worker);
              }}
            >
              Return thread
            </Button>
          )
        }
      >
        <p>
          {blocked
            ? "This worker has an open question or review. Resolve it before changing ownership."
            : "You’ll manage this thread again. Its conversation and checkout stay intact. No work is cancelled."}
        </p>
      </Card>
    );
  function revise() {
    change((n) => {
      const t = n.tasks.find((t) => t.id === task.id)!;
      t.stage = "working";
      t.until = null;
      t.since = Date.now();
      t.report = reason.trim();
      line(thread(n, t.worker), "you", t.report);
      line(thread(n, r.owner), "activity", "Requested changes to " + t.title + " · " + t.report, t.worker);
    });
    tell("Changes sent to the original worker.");
  }
  return (
    <Card
      title="Review result"
      hint={r.title + " / " + task.title}
      buttons={
        reason.trim() ? (
          <Button size="sm" onClick={revise}>
            Send changes
          </Button>
        ) : (
          <Button
            size="sm"
            onClick={() => {
              change((n) =>
                finish(
                  n,
                  n.tasks.find((t) => t.id === task.id)!,
                ),
              );
              tell("Result accepted · no merge or publication");
            }}
          >
            Accept result
          </Button>
        )
      }
    >
      <p>{task.report}</p>
      <Jump id={task.worker}>Inspect worker thread</Jump>
      <Field label="Request changes">
        <Textarea value={reason} placeholder="Anything else the worker should address?" onChange={(e) => write(e.target.value)} />
      </Field>
      <p className="text-caption">Acceptance covers this sample result only. Merging or publishing requires a separate instruction.</p>
    </Card>
  );
}
function NewFocus({ m, id }: { m: Model; id: string }) {
  const owner = thread(m, id);
  const requests = owned(m, id).filter((r) => !r.outcome && !r.discussion);
  const [link, select] = useState("");
  const [affected, putOnHold] = useState<string[]>([]);
  const [question, write] = useState("");
  const [context, explain] = useState("");
  const jobs = tasksOf(m, link).filter((t) => state(m, t) === "working");
  function start() {
    let f = "";
    change((n) => {
      f = initiateFocus(n, thread(n, id), question.trim(), context.trim(), link, affected).id;
    });
    open(f);
  }
  return (
    <Card
      title="Start a focused discussion"
      hint={owner.title}
      buttons={
        <Button size="sm" disabled={!question.trim()} onClick={start}>
          {affected.length ? "Start and hold " + affected.length : "Start focus"}
        </Button>
      }
    >
      <Field label="Question">
        <Input value={question} maxLength={140} onChange={(e) => write(e.target.value)} placeholder="Should we keep the old shortcuts?" />
      </Field>
      <Field label="Context (optional)">
        <Textarea value={context} rows={3} onChange={(e) => explain(e.target.value)} placeholder="What should we consider?" />
      </Field>
      <Field label="Related work">
        <select
          value={link}
          onChange={(e) => {
            select(e.target.value);
            putOnHold([]);
          }}
        >
          <option value="">New question in {owner.title}</option>
          {requests.map((r) => (
            <option key={r.id} value={r.id}>
              {r.title}
            </option>
          ))}
        </select>
      </Field>
      {!!jobs.length && (
        <fieldset className="grid gap-1.5">
          <legend className="mb-1 text-label">Wait for this answer</legend>
          {jobs.map((t) => (
            <label className="flex items-center gap-2" key={t.id}>
              <input
                type="checkbox"
                checked={affected.includes(t.id)}
                onChange={(e) => putOnHold(e.target.checked ? [...affected, t.id] : affected.filter((x) => x !== t.id))}
              />
              {t.title}
            </label>
          ))}
        </fieldset>
      )}
      <p className="text-caption">
        {affected.length
          ? "Only checked workers will wait and receive your answer."
          : "All workers keep going. Your handoff goes to " + owner.title + " alone."}{" "}
        The discussion stays private.
      </p>
    </Card>
  );
}
function FollowUp({ m, id }: { m: Model; id: string }) {
  const r = request(m, id);
  const owner = thread(m, r.owner);
  const jobs = tasksOf(m, id).filter((t) => t.stage !== "returned" && t.stage !== "done");
  const [worker, choose] = useState(jobs[0]?.id ?? "");
  const [text, edit] = useState("");
  const task = jobs.find((t) => t.id === worker);
  function send() {
    if (!task || !text.trim()) return;
    change((n) => {
      const dest = thread(n, r.owner);
      const w = thread(n, task.worker);
      line(dest, "you", task.title + " · " + text.trim());
      line(dest, "activity", "Forwarded a clarification to " + task.title, w.id);
      line(w, "marker", "Follow-up from " + dest.title + " · " + r.title);
      line(w, "you", text.trim());
      line(dest, owner.role === "ember" ? "ember" : "agent", "I sent that to " + task.title + ".", w.id);
    });
    tell("Sent to " + task.title + " · existing assignment kept");
  }
  return (
    <Card
      title="Follow up on request"
      hint={owner.title + " / " + r.title}
      buttons={
        <Button size="sm" disabled={!text.trim() || !task} onClick={send}>
          Send follow-up
        </Button>
      }
    >
      <Field label="Worker">
        <select value={worker} onChange={(e) => choose(e.target.value)}>
          {jobs.map((t) => (
            <option key={t.id} value={t.id}>
              {t.title} · {thread(m, t.worker).project || "No project"}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Clarification">
        <Textarea rows={4} value={text} onChange={(e) => edit(e.target.value)} />
      </Field>
      <p className="text-caption">This message goes to the existing worker. It leaves open decisions, reviews and pauses in place.</p>
    </Card>
  );
}
function ExtraTask({ m, id }: { m: Model; id: string }) {
  const r = request(m, id);
  const owner = thread(m, r.owner);
  const [title, name] = useState("");
  const [project, choose] = useState(owner.project);
  const [goal, edit] = useState("");
  function assign() {
    change((n) => {
      const t = thread(n, r.owner);
      const work = request(n, id);
      line(t, "you", "Add a task to " + r.title + " · " + title.trim() + "\n" + goal.trim());
      addTask(n, work, title.trim(), goal.trim(), project);
      line(t, "ember", "I’ve added " + title.trim() + " to " + r.title + ".");
    });
    tell("Task assigned · same request");
  }
  return (
    <Card
      title="Assign another task"
      hint={owner.title + " / " + r.title}
      buttons={
        <Button size="sm" disabled={!title.trim() || !goal.trim()} onClick={assign}>
          Assign task
        </Button>
      }
    >
      <Field label="Task">
        <Input value={title} onChange={(e) => name(e.target.value)} placeholder="Check the mobile layout" maxLength={100} />
      </Field>
      <Project label="Project" value={project} choose={choose} />
      <Field label="Instructions">
        <Textarea value={goal} rows={3} onChange={(e) => edit(e.target.value)} placeholder="What should this worker check?" />
      </Field>
      <p className="text-caption">
        The worker gets this request and these instructions. This task can run independently of existing decisions.
      </p>
    </Card>
  );
}
function Details({ m, modal }: { m: Model; modal: Modal }) {
  const { id, action } = modal;
  const t = thread(m, id);
  const rename = action === "rename",
    send = action === "send";
  const [target, route] = useState(t.id);
  const [project, choose] = useState(t.project);
  const [text, edit] = useState(rename ? t.title : send ? get().drafts[id] || (!owned(m, id).length ? t.brief : "") : t.brief);
  if (action === "activity")
    return (
      <Card title="Coordination history" hint={t.title + " · Private to this conversation"}>
        <div className="text-caption">The chat shows your messages and what Ember explicitly sends. Background events stay here.</div>
        {t.messages
          .filter((msg) => msg.kind === "activity" || msg.kind === "marker")
          .map((msg, i) => (
            <div key={i} className="flex items-start gap-2">
              <History className="mt-1 size-3.5 shrink-0 text-cf-icon-muted" />
              {msg.ref ? <Jump id={msg.ref}>{msg.text}</Jump> : msg.text}
            </div>
          ))}
        {!t.messages.some((msg) => msg.kind === "activity" || msg.kind === "marker") && (
          <span className="text-caption">No background activity yet.</span>
        )}
      </Card>
    );
  function commit() {
    change((n) => {
      const dest = thread(n, id);
      if (send) {
        const owner = thread(n, target);
        beginWork(n, owner, text.trim(), project);
        if (target !== id) {
          const r = owned(n, target)[0]!;
          line(dest, "you", "Start in " + owner.title + " · " + text.trim());
          line(dest, "ember", "I started that request in " + owner.title + ". Follow-ups on it will reach the same group.", owner.id);
          line(dest, "request", r.title, r.id);
        }
      } else if (rename) dest.title = text.trim();
      else dest.brief = text.trim();
    });
    if (send) draft(id, "");
  }
  return (
    <Card
      title={rename ? "Rename thread" : send ? "New request" : "Edit brief"}
      hint={t.title}
      buttons={
        <Button size="sm" disabled={!text.trim() && (rename || send)} onClick={commit}>
          {send ? "Start request" : "Save"}
        </Button>
      }
    >
      {rename ? (
        <Field label="Thread name">
          <Input maxLength={100} value={text} onChange={(e) => edit(e.target.value)} />
        </Field>
      ) : (
        <Field label={send ? "What should Ember accomplish?" : "What should this Ember remember?"}>
          <Textarea rows={5} value={text} onChange={(e) => edit(e.target.value)} />
        </Field>
      )}
      {send && (
        <>
          <Picker
            label="Owning Ember"
            value={target}
            setValue={(id) => {
              route(id);
              choose(thread(m, id).project);
            }}
            items={active(m)}
          />
          <Project label="Start in project" value={project} choose={choose} />
          {target !== id && (
            <p>
              Only this request goes to {thread(m, target).title}. You’ll stay in {t.title}.
            </p>
          )}
        </>
      )}
      {!rename && (
        <p className="text-caption">
          {send
            ? "Start a sample assignment. Add tasks in other projects from this request on the board."
            : "The brief follows this conversation through compaction. Editing it leaves active assignments unchanged."}
        </p>
      )}
    </Card>
  );
}
function Contents({ modal }: { modal: Modal }) {
  const m = useDemo((s) => s.model);
  const { id, action } = modal;
  switch (action) {
    case "new":
    case "newEmber":
      return <NewThread ember={action === "newEmber"} />;
    case "newFocus":
      return <NewFocus m={m} id={id} />;
    case "follow":
      return <FollowUp m={m} id={id} />;
    case "task":
      return <ExtraTask m={m} id={id} />;
    case "promote":
      return <Promote t={thread(m, id)} />;
    case "demote":
      return <Demote m={m} t={thread(m, id)} />;
    case "adopt":
    case "transfer":
    case "ask":
      return <Routing modal={modal} m={m} />;
    case "settle":
      return <Settle t={thread(m, id)} m={m} />;
    case "review":
    case "release":
      return <Result modal={modal} m={m} />;
    case "proposal":
      return <Revisions m={m} d={decision(m, id)} />;
    case "answer":
    case "handoff":
      return <Answer modal={modal} m={m} />;
    case "revise":
      return <Revise modal={modal} m={m} />;
    case "rename":
    case "brief":
    case "send":
    case "activity":
      return <Details m={m} modal={modal} />;
    case "reset":
      return (
        <Card
          title="Reset sample work?"
          buttons={
            <Button size="sm" onClick={() => reset()}>
              Reset sample work
            </Button>
          }
        >
          <p>
            Restore all example threads, decisions, drafts and worker states. Your changes on the Design decisions page are kept separately.
          </p>
        </Card>
      );
    case "upgrade":
      return (
        <Card
          title="Preview migration"
          hint="See the current sample conversation in its original position."
          buttons={
            <Button size="sm" onClick={() => go("legacy", "resident")}>
              Show original Ember
            </Button>
          }
        >
          <p>
            The resident joins Forge as General. It keeps its ID, conversation, requests and workers. This preview changes no files or live
            data.
          </p>
        </Card>
      );
    case "palette":
      return (
        <DialogContent className="dialog-frame">
          <DialogTitle className="sr-only">Commands</DialogTitle>
          <DialogDescription className="sr-only">Find a thread or action</DialogDescription>
          <Palette />
        </DialogContent>
      );
    case "about":
      return (
        <Card title="Try Forge" hint="A local prototype. Threads and replies are scripted.">
          <p>
            <b>Promote.</b> Open Faster dictation, then choose Promote to Ember. Try /ember in its editor or drag the row onto Forge.
          </p>
          <p>
            <b>Assign.</b> Drop a regular thread onto a specific Ember to make it a worker. Click a spark to inspect the worker.
          </p>
          <p>
            <b>Discuss.</b> Open Needs you, choose Discuss in focus, compare options and hand back a decision.
          </p>
          <p>
            <b>Start focus.</b> Write your own question from an Ember. Pick which workers should wait. You can leave them all running.
          </p>
          <p>
            <b>Demote.</b> Choose Demote to thread in the thread menu or type /demote. The confirmation lists what stays attached and what
            returns to Active.
          </p>
          <p>
            <b>Finish.</b> Use Demo → Simulate worker results, review them, then settle the Ember or leave it open.
          </p>
          <p>
            <b>Keep a copy.</b> Design decisions has the implementation reference and exports. Sample work resets independently.
          </p>
          <Button variant="outline" onClick={() => go("design")}>
            Read design decisions
          </Button>
        </Card>
      );
  }
}
export function Dialogs({ modal }: { modal: Modal }) {
  return (
    <Dialog
      open
      onOpenChange={(v) => {
        if (!v) close();
      }}
    >
      <Contents modal={modal} />
    </Dialog>
  );
}
