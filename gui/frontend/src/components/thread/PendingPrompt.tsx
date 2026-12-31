import { useLayoutEffect, useMemo, useRef, useState, type ElementType, type KeyboardEvent, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import type { ThreadPendingView, ThreadRequestView } from "@/api/thread";
import { cn } from "@/lib/utils";
import { askerName, passedUpLine } from "@/lib/passUp";
import { answerOf, answersOf, NO_PICK, pickOption, promptKey, questionsOf, sessionChanges, type PermissionDecision, type QuestionPick } from "@/lib/threadRequest";
import { requestOpen, useNeedsStore } from "@/stores/needs";
import { useRequestDraft, useThreadItem, useThreadStore } from "@/stores/thread";
import { respondThread } from "@/stores/threadActions";
import { useThreadsStore } from "@/stores/threads";
import { useThreadCtx } from "./context";
import { AskingAgent, RequestDetails } from "./RequestDetails";
import { RequestCount, RequestDots } from "./RequestDots";
import { useRequestSteps, type RequestSteps } from "./useRequestSteps";

/**
 * What the Needs you popup puts in the panel: its dialog's title as the title's element, the line
 * under the title (the thread; RequestPanel adds which request of several), Go to thread alone at
 * the start of the buttons and Not now before the panel's own.
 */
export interface RequestFrame {
  Title: ElementType;
  sub: ReactNode;
  start: ReactNode;
  notNow: ReactNode;
}

interface PromptProps {
  r: ThreadRequestView;
  back: () => void;
  respond: (decision: PermissionDecision, options?: { answers?: Record<string, string>; message?: string }) => void;
  /** The popup's parts; none in a thread, whose card is no dialog. */
  frame?: RequestFrame | undefined;
}

/**
 * The buttons: the popup's Go to thread alone at the start, then together at the end the popup's
 * Not now and the step's own, the main one last and the only one filled. No keys as text: digits
 * and Enter work as before, but the card does not spell them out.
 */
/** The main button's mark in the popup, where the dialog frame's ⌘Enter presses it (components/ui/dialog.tsx). */
function mainOf(frame: RequestFrame | undefined): { "data-dialog-main"?: "" } {
  return frame ? { "data-dialog-main": "" } : {};
}

function Acts({ frame, children }: { frame: RequestFrame | undefined; children: ReactNode }) {
  return (
    <div className="acts">
      {frame?.start}
      <div className="acts-end">
        {frame?.notNow}
        {children}
      </div>
    </div>
  );
}

/** Scroll the evidence and options only. Longer requests leave the actions and dots in place. */
function RequestBody({ children }: { children: ReactNode }) {
  const body = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState(false);
  useLayoutEffect(() => {
    const el = body.current;
    if (!el) return;
    const measure = () => { setMore(el.scrollHeight - el.scrollTop > el.clientHeight + 1); };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    if (el.firstElementChild) observer.observe(el.firstElementChild);
    el.addEventListener("scroll", measure);
    return () => {
      observer.disconnect();
      el.removeEventListener("scroll", measure);
    };
  }, []);
  return (
    <div className="request-body">
      <div className="request-scroll" ref={body}><div>{children}</div></div>
      {more && (
        <button type="button" className="request-more" onClick={() => {
          const el = body.current;
          if (!el) return;
          el.scrollTop += Math.max(40, el.clientHeight - 44);
          el.closest<HTMLElement>(".pend")?.focus({ preventScroll: true });
        }}>
          Show more <ChevronDown className="size-3" aria-hidden />
        </button>
      )}
    </div>
  );
}

function takesKey(e: KeyboardEvent) {
  if ((e.defaultPrevented && e.key !== "Escape") || e.nativeEvent.isComposing || e.metaKey || e.ctrlKey || e.altKey || e.target instanceof HTMLInputElement) return false;
  if (e.repeat && (e.key === "Enter" || e.key === " " || /^[1-9]$/.test(e.key))) {
    e.preventDefault();
    return false;
  }
  if (e.key === "PageDown" || e.key === "PageUp") {
    const body = e.currentTarget.querySelector(".request-scroll");
    if (body) body.scrollTop += (e.key === "PageDown" ? 1 : -1) * Math.max(40, body.clientHeight - 44);
    e.preventDefault();
    return false;
  }
  return !(e.key === "Enter" && e.target instanceof HTMLButtonElement);
}

function PermissionPrompt({ r, respond, back, frame }: PromptProps) {
  const { threadId, cwd } = useThreadCtx();
  const [draft, update] = useRequestDraft(threadId, r.requestId);
  const [reviewing, setReviewing] = useState(false);
  // A denial begun in another view also ends this view's session review.
  if (draft.editing && reviewing) setReviewing(false);
  const panel = draft.editing ? "deny" : reviewing ? "session" : null;
  const focusReason = useRef(false);
  const root = useRef<HTMLDivElement>(null);
  const reason = useRef<HTMLInputElement>(null);
  // A request of the app's own (r.app) has its own words, and "in this thread" in place of Claude's session rules.
  const app = r.app;
  const changes = app ? [] : sessionChanges(r.suggestionsJson);
  const sessionRule = app ? app.inThread : changes.length > 0;
  const worker = useThreadsStore((s) => r.passedUp && s.byId[r.passedUp.threadId]?.name);
  const owner = r.passedUp ? askerName(r.passedUp.threadId, worker, r.passedUp.name) : "this thread";
  const who = r.passedUp ? owner : "This thread";
  // "Allow in this thread…" asks its second question in the same card, in place of the first.
  const session = app?.terminal ? {
    title: `Let ${owner} read this terminal until it is archived?`,
    body: <p className="desc" data-testid="thread-session-scope">{who} can then read this terminal again, and follow it, without asking. Your other terminals still ask.</p>,
  } : app ? {
    title: r.passedUp ? `Allow this until ${owner} is archived?` : "Allow this until the thread is archived?",
    body: <p className="desc" data-testid="thread-session-scope">{who} can then do exactly this again here without asking. Anything else still asks.</p>,
  } : {
    title: `Allow this action and update permissions for ${owner} for this session?`,
    body: <ul className="desc request-changes" data-testid="thread-session-scope">{changes.map((change, i) => <li key={i}>{change}</li>)}</ul>,
  };
  useLayoutEffect(() => {
    // A popup and a dock may share this draft. Only the initiating view takes focus.
    if (panel === "deny" && focusReason.current) reason.current?.focus();
    focusReason.current = false;
    if (panel === "session") {
      root.current?.focus({ preventScroll: true });
      const body = root.current?.querySelector(".request-scroll");
      if (body) body.scrollTop = 0;
    }
  }, [panel]);
  const cancel = () => {
    setReviewing(false);
    if (draft.editing) update({ editing: false });
    root.current?.focus({ preventScroll: true });
  };
  const decide = (d: PermissionDecision) => {
    if (d === "allow") respond("allow");
    else if (d === "deny") {
      focusReason.current = true;
      update({ editing: true });
    } else setReviewing(true);
  };
  const onKeyDown = (e: KeyboardEvent) => {
    // In the popup, a dialog: ⌘Enter presses the main button (the frame's keys), plain Enter nothing.
    if (frame && e.key === "Enter") return;
    if (!takesKey(e)) return;
    const action = promptKey({ kind: "permission", sessionRule }, { key: e.key, plain: true });
    if (!action && !(panel === "session" && e.key === "Enter")) return;
    e.preventDefault();
    e.stopPropagation();
    if (action?.kind === "editor") {
      if (panel) cancel();
      else back();
    } else if (panel === "session" && e.key === "Enter" && sessionRule) respond("allow-session");
    else if (panel === "deny" && e.key === "3") reason.current?.focus();
    else if (!panel && action?.kind === "decide") decide(action.decision);
  };
  return (
    <div className="pend perm" ref={root} tabIndex={-1} role="group" aria-label={`Permission request: ${r.displayName || r.toolName}`}
      data-keys-local="" data-compose-stop={draft.editing ? undefined : ""} data-testid="thread-permission" data-request-id={r.requestId} data-review={panel ?? undefined} onKeyDown={onKeyDown}>
      <RequestBody key={panel === "session" ? "session" : "request"}>
        <RequestDetails r={r} threadId={threadId} cwd={cwd} Title={frame?.Title} sub={frame?.sub} step={panel === "session" ? { title: session.title } : undefined} />
        {panel === "session" && session.body}
      </RequestBody>
      {panel === "deny" ? (
        <form onSubmit={(e) => { e.preventDefault(); respond("deny", { message: draft.reason }); }}>
          <input ref={reason} type="text" data-compose-stop="" className="reason-in text-body-sm" value={draft.reason}
            placeholder="Why, or what to do instead (optional)" aria-label="Reason for denying" data-testid="thread-deny-reason"
            onChange={(e) => { update({ reason: e.target.value }); }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === "Enter" && e.repeat) e.preventDefault();
              if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                cancel();
              }
            }} />
          <Acts frame={frame}>
            <button type="button" className="btn ghost" data-testid="thread-deny-back" onClick={cancel}>Back</button>
            <button type="submit" className="btn primary" data-testid="thread-deny-submit" {...mainOf(frame)}>Send denial</button>
          </Acts>
        </form>
      ) : panel === "session" ? (
        <Acts frame={frame}>
          <button type="button" className="btn ghost" data-testid="thread-session-back" onClick={cancel}>Back</button>
          <button type="button" className="btn primary" data-testid="thread-session-confirm" disabled={!sessionRule} {...mainOf(frame)} onClick={() => { respond("allow-session"); }}>
            {app ? "Allow in this thread" : "Apply and allow"}
          </button>
        </Acts>
      ) : (
        <Acts frame={frame}>
          <button type="button" className="btn ghost" data-testid="thread-permission-deny" onClick={() => { decide("deny"); }}>{app?.denyLabel || "Deny"}…</button>
          {sessionRule && (app ? (
            <button type="button" className="btn ghost" aria-label="Allow in this thread" data-testid="thread-permission-allow-session" onClick={() => { decide("allow-session"); }}>
              <span className="session-label"><span>Allow in this </span>thread…</span>
            </button>
          ) : (
            <button type="button" className="btn ghost" aria-label="Allow for session" data-testid="thread-permission-allow-session" onClick={() => { decide("allow-session"); }}>
              <span className="session-label"><span>Allow for </span>session…</span>
            </button>
          ))}
          <button type="button" className={cn("btn", app?.danger ? "danger" : "primary")} data-testid="thread-permission-allow" {...mainOf(frame)} onClick={() => { decide("allow"); }}>
            {app?.allowLabel || "Allow once"}
          </button>
        </Acts>
      )}
    </div>
  );
}

function QuestionPrompt({ r, respond, back, frame }: PromptProps) {
  const { threadId } = useThreadCtx();
  const questions = useMemo(() => questionsOf(r.inputJson), [r.inputJson]);
  const [{ page, picks, editing }, update] = useRequestDraft(threadId, r.requestId);
  const root = useRef<HTMLDivElement>(null);
  const other = useRef<HTMLInputElement>(null);
  const passed = r.passedUp;
  const name = useThreadsStore((s) => passed && s.byId[passed.threadId]?.name);
  const asker = passed ? askerName(passed.threadId, name, passed.name) : null;
  const q = questions[page];
  const pick = picks[page] ?? NO_PICK;
  const last = page === questions.length - 1;
  const answered = q && answerOf(q, pick) !== "";
  const setPick = (value: QuestionPick, edit: boolean) => {
    const next = [...picks];
    next[page] = value;
    update({ picks: next, editing: edit });
  };
  const focus = () => root.current?.focus({ preventScroll: true });
  const choose = (index: number) => {
    if (!q) return;
    const next = pickOption(q, pick, index);
    const edit = index === q.options.length && next.other;
    setPick(next, edit);
    focus();
    if (edit) requestAnimationFrame(() => {
      if (document.activeElement === root.current) other.current?.focus();
    });
  };
  const changePage = (index: number) => {
    update({ page: index, editing: false });
    focus();
  };
  const submit = () => {
    if (!answered) return;
    if (!last) {
      changePage(page + 1);
      return;
    }
    const answers = answersOf(questions, picks);
    if (answers) respond("allow", { answers });
    else changePage(Math.max(0, questions.findIndex((x, i) => !answerOf(x, picks[i] ?? NO_PICK))));
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (frame && e.key === "Enter") return;
    if (!takesKey(e)) return;
    const action = promptKey({ kind: "question", options: q?.options.length ?? 0 }, { key: e.key, plain: true });
    if (!action) return;
    e.preventDefault();
    e.stopPropagation();
    if (action.kind === "pick") choose(action.index);
    else if (action.kind === "submit") submit();
    else if (action.kind === "editor") back();
  };
  const role = q?.multiSelect ? "checkbox" : "radio";
  const Title = frame?.Title ?? "span";
  return (
    <div className="pend ask" ref={root} tabIndex={-1} role="group" aria-label={asker ? `Question from ${asker}` : "Claude's question"}
      data-keys-local="" data-compose-stop={editing ? undefined : ""} data-testid="thread-question" data-request-id={r.requestId} onKeyDown={onKeyDown}>
      <RequestBody key={page}>
        <div className="pend-h">
          <Title className="min-w-0 flex-1 selectable">
            {q?.question || "The question could not be read."}
            {q?.multiSelect && <span className="q-multi"> Select all that apply.</span>}
          </Title>
          {r.agentId && <AskingAgent threadId={threadId} toolUseId={r.toolUseId} />}
          {questions.length > 1 && <span className="request-meta">Question {page + 1} of {questions.length}</span>}
        </div>
        {frame?.sub}
        {passed && <p className="pend-sub text-body-sm text-cf-text-muted" data-testid="thread-question-passed-up">{asker} asks. {passedUpLine(passed)}</p>}
        {q && (
          <div className={q.multiSelect ? "opts multi" : "opts"} role={q.multiSelect ? "group" : "radiogroup"} aria-label={q.question}>
            {q.options.map((o, i) => {
              const sel = pick.selected.includes(i);
              return (
                <button key={i} type="button" role={role} aria-checked={sel} className={sel ? "opt sel" : "opt"} onClick={() => { choose(i); }}>
                  <span className="on" />
                  <span className="min-w-0">
                    <b>{o.label}</b>
                    {o.description && o.description !== o.label && <small>{o.description}</small>}
                  </span>
                </button>
              );
            })}
            <div className={pick.other ? "opt sel" : "opt"} role={role} aria-checked={pick.other} aria-label="Other" tabIndex={0}
              data-testid="thread-question-other" onClick={(e) => { if (e.target !== other.current) choose(q.options.length); }}
              onKeyDown={(e) => {
                if (e.target === e.currentTarget && (e.key === " " || e.key === "Enter") && !e.repeat) {
                  e.preventDefault();
                  choose(q.options.length);
                }
              }}>
              <span className="on" />
              {pick.other ? (
                <input ref={other} type="text" className="min-w-0 flex-1 bg-transparent text-body-sm outline-none"
                  placeholder="Your answer" aria-label="Other answer" value={pick.otherText}
                  data-compose-stop={editing ? "" : undefined}
                  onFocus={() => { if (!editing) update({ editing: true }); }}
                  onChange={(e) => { setPick({ ...pick, otherText: e.target.value }, true); }}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing) return;
                    if (e.key === "Enter") {
                      // In the popup the frame's keys take it: ⌘Enter sends, plain Enter does nothing.
                      if (frame) return;
                      e.preventDefault();
                      if (!e.repeat) submit();
                    } else if (e.key === "Escape") {
                      e.preventDefault();
                      e.stopPropagation();
                      update({ editing: false });
                      focus();
                    }
                  }} />
              ) : <b>Write my own answer</b>}
            </div>
          </div>
        )}
      </RequestBody>
      <Acts frame={frame}>
        {page > 0 && (
          <button type="button" className="btn ghost" data-testid="thread-question-back" aria-label="Previous question" onClick={() => { changePage(page - 1); }}>
            Back
          </button>
        )}
        <button type="button" className="btn ghost" data-testid="thread-question-skip" onClick={() => { respond("deny"); }}>
          {questions.length > 1 ? `Skip all ${String(questions.length)}` : "Skip"}
        </button>
        <button type="button" className="btn primary" data-testid="thread-question-next" disabled={!answered} {...mainOf(frame)} onClick={submit}>
          {last ? (questions.length === 1 ? "Send answer" : "Send answers") : "Next question"}
        </button>
      </Acts>
    </div>
  );
}

/** The popup while its request loads: a title already, the thread under it, and the way out. */
function Loading({ frame }: { frame: RequestFrame }) {
  const Title = frame.Title;
  return (
    <div className="pend">
      <RequestBody>
        <div className="pend-h">
          <Title className="min-w-0 flex-1 text-cf-text-muted" role="status">Loading request…</Title>
        </div>
        {frame.sub}
      </RequestBody>
      <Acts frame={frame}>{null}</Acts>
    </div>
  );
}

/**
 * One shared decision surface. Only the selected, still-pending item can send a response. In a
 * thread, several requests step by the dots under the card; in the popup (`frame`), by "1 of 3"
 * at the end of the line under the title.
 */
export function RequestPanel({ steps, back, frame }: {
  steps: RequestSteps;
  back: () => void;
  frame?: RequestFrame;
}) {
  const { threadId } = useThreadCtx();
  const { current, pending, ids } = steps;
  const item = useThreadItem(threadId, pending?.itemId ?? "");
  const r = (item?.kind === "permission" || item?.kind === "question") && item.request.requestId === current && item.request.state === "pending" ? item.request : null;
  const panel = useRef<HTMLDivElement>(null);
  const answering = useThreadStore((s) => current !== null && s.answering[threadId]?.[current] === true);
  const previous = useRef(current);
  const follow = useRef(false);
  useLayoutEffect(() => {
    const root = panel.current;
    if (!root) return;
    if (previous.current !== current && (frame || root.contains(document.activeElement))) follow.current = true;
    previous.current = current;
    if (r && follow.current && !answering) {
      follow.current = false;
      root.querySelector<HTMLElement>("[data-compose-stop]")?.focus({ preventScroll: true });
    }
  }, [current, r, frame, answering]);
  const framed = frame && {
    ...frame,
    sub: (
      <div className="request-sub">
        {frame.sub}
        <RequestCount steps={steps} />
      </div>
    ),
  };
  const respond: PromptProps["respond"] = (decision, options) => {
    if (!r || !requestOpen(threadId, r.requestId)) return;
    if (ids.length > 1 || frame) follow.current = true;
    else back();
    void respondThread(threadId, r.requestId, decision, options);
  };
  return (
    <div className="pend-stack" ref={panel} data-testid="thread-prompts" data-count={ids.length} data-keys-local=""
      aria-busy={answering || undefined}
      onKeyDown={(e) => {
        steps.onKeyDown(e);
        if (e.defaultPrevented && (e.key === "ArrowLeft" || e.key === "ArrowRight")) follow.current = true;
      }}
      onClickCapture={(e) => {
        if ((e.target as Element).closest(".request-steps, .request-count")) follow.current = true;
        if (e.detail > 1 && (e.target as Element).closest(".acts")) {
          e.preventDefault();
          e.stopPropagation();
        }
      }}>
      <span className="sr-only" role="status">{steps.slots.filter((slot) => !ids.includes(slot.requestId)).map((slot) => `Resolved: ${slot.summary}`).join(". ")}</span>
      {!r ? (framed ? <Loading frame={framed} /> : <div role="status" className="p-4 text-body-sm text-cf-text-muted">Loading request…</div>) :
        item?.kind === "question" ? <QuestionPrompt key={r.requestId} r={r} back={back} respond={respond} frame={framed} /> :
        <PermissionPrompt key={r.requestId} r={r} back={back} respond={respond} frame={framed} />}
      {!frame && steps.slots.length > 1 && (
        <div className="request-footer">
          <RequestDots steps={steps} />
        </div>
      )}
    </div>
  );
}

export function PendingPrompts({ pending, refocus }: { pending: readonly ThreadPendingView[]; refocus: () => void }) {
  const { threadId } = useThreadCtx();
  const target = useNeedsStore((s) => s.destination?.threadId === threadId ? s.destination : null);
  const steps = useRequestSteps(pending, target);
  return <RequestPanel steps={steps} back={refocus} />;
}
