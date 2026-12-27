import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { ArrowUpRight, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, MessageCircleQuestion } from "lucide-react";
import { ThreadContext } from "@/components/thread/context";
import { RequestPanel } from "@/components/thread/PendingPrompt";
import { useRequestSteps } from "@/components/thread/useRequestSteps";
import { Button } from "@/components/ui/button";
import { Tip } from "@/components/ui/tooltip";
import { waitingAsks, waitingLabel, type EmberAsk as Ask } from "@/ember/lib/emberAsk";
import { focusCiteTarget, visibleThreadDraftKey } from "@/stores/cite";
import { useEmberTasks } from "@/ember/stores/ember";
import { foldEmberQuestions, registerEmberQuestions, useEmberQuestionFront, useEmberQuestionsFolded } from "@/ember/stores/emberAsk";
import { openThread } from "@/stores/openThread";
import { pendingOf, startThreadWatch, useThreadPending, useThreadStore, useThreadSynced, useThreadWatch } from "@/stores/thread";
import { useThreadsStore } from "@/stores/threads";

/**
 * One worker's real question or permission request, answered here (the thread's own
 * RequestPanel over the worker's stream, as the Needs you popup does). The watch
 * lives while this is on screen. Nothing here takes the keyboard: the request's controls
 * focus only once the user works in them, and an answer given from inside hands the
 * keyboard back to Ember's composer.
 */
function Question({ ask, emberId, answered }: { ask: Ask; emberId: string; answered: (worker: string, requests: readonly string[]) => void }) {
  const { worker } = ask;
  useEffect(() => startThreadWatch(worker), [worker]);
  const { error } = useThreadWatch(worker);
  const pending = useThreadPending(worker);
  const steps = useRequestSteps(pending, null);
  const synced = useThreadSynced(worker);
  const cwd = useThreadsStore((s) => s.byId[worker]?.worktreePath ?? "");
  const ctx = useMemo(() => ({ threadId: worker, cwd }), [worker, cwd]);
  const root = useRef<HTMLDivElement>(null);
  const resolved = synced && steps.slots.length > 0 && !steps.current;
  // The requests shown here: once none is pending, these are the ones answered.
  const [shown, setShown] = useState<readonly string[]>([]);
  if (pending.some((p) => !shown.includes(p.requestId))) setShown([...new Set([...shown, ...pending.map((p) => p.requestId)])]);
  useEffect(() => {
    if (resolved) answered(worker, shown);
  }, [resolved, answered, worker, shown]);
  const back = () => {
    const active = document.activeElement;
    // The composer on screen: a request in Focus has its own.
    if (!active || active === document.body || root.current?.contains(active)) focusCiteTarget(visibleThreadDraftKey(emberId));
  };
  if (!error && synced && steps.pending) {
    return (
      <ThreadContext.Provider value={ctx}>
        <div ref={root} className="cf-ember-ask-request" data-thread-id={worker}>
          <RequestPanel steps={steps} back={back} />
        </div>
      </ThreadContext.Provider>
    );
  }
  return (
    <div className="space-y-2 px-3 pb-3">
      <p className="text-body">{ask.question || (synced ? "The question was answered or withdrawn." : "Loading the question…")}</p>
      {error && <p role="alert" className="text-caption text-cf-warning-text">{error}</p>}
    </div>
  );
}

/** A worker's stream, kept open (nothing drawn) to hear its next request. */
function KeepWatch({ worker }: { worker: string }) {
  useEffect(() => startThreadWatch(worker), [worker]);
  return null;
}

/**
 * The workers' questions above Ember's composer, one at a time ("1 of 3" with previous and
 * next), each with a link to its worker's thread; the chevron folds them to one line, "2
 * questions waiting". Shows every question, so each is always answerable here.
 */
export function EmberAsk({ threadId }: { threadId: string }) {
  // Answer on a Board card brings a question here while this is mounted (boardAnswer.ts).
  useEffect(() => registerEmberQuestions(), []);
  const tasks = useEmberTasks();
  // Each worker answered here, with the requests answered: the board says so a moment after
  // the answer, so until then the worker's next request (asking again at once, or while
  // another worker's answer is on its way) is what brings it back.
  const [gone, setGone] = useState<ReadonlyMap<string, ReadonlySet<string>>>(new Map());
  const answered = useCallback((worker: string, requests: readonly string[]) => {
    setGone((g) => new Map(g).set(worker, new Set([...(g.get(worker) ?? []), ...requests])));
  }, []);
  const all = useMemo(() => waitingAsks(tasks), [tasks]);
  const again = useThreadStore(useShallow((s) => [...gone].flatMap(([worker, done]) => (pendingOf(s, worker).some((p) => !done.has(p.requestId)) ? [worker] : []))));
  const asks = useMemo(() => all.filter((a) => !gone.has(a.worker) || again.includes(a.worker)), [all, gone, again]);
  if (gone.size && !all.some((a) => gone.has(a.worker))) setGone(new Map());
  // The answered workers' streams stay open while the board catches up, to hear a next request.
  const watching = all.flatMap((a) => (gone.has(a.worker) && !again.includes(a.worker) ? [a.worker] : []));
  const folded = useEmberQuestionsFolded();
  const front = useEmberQuestionFront();
  const [seen, setSeen] = useState(front?.seq ?? 0);
  const [current, setCurrent] = useState(front?.worker ?? "");
  if (front && front.seq !== seen) {
    setSeen(front.seq);
    setCurrent(front.worker);
  }
  const index = Math.max(0, asks.findIndex((a) => a.worker === current));
  const ask = asks[index];
  const watches = watching.map((worker) => <KeepWatch key={worker} worker={worker} />);
  if (!ask) return watches;
  const count = asks.length;
  const go = (i: number) => { setCurrent(asks[i]?.worker ?? ""); };
  if (folded) {
    return (
      <>
      {watches}
      <button type="button" data-testid="ember-ask" data-folded=""
        className="cf-ember-ask flex w-full cursor-pointer items-center gap-2 rounded-lg border border-cf-warning/30 bg-cf-surface bg-linear-to-r from-cf-warning-surface to-transparent px-3 py-1.5 text-left text-label font-medium text-cf-warning-text hover:border-cf-warning/60"
        aria-expanded={false} onClick={() => { foldEmberQuestions(false); }}>
        <MessageCircleQuestion aria-hidden className="size-4 shrink-0" />
        <span className="min-w-0 flex-1 truncate">{waitingLabel(count)}</span>
        <ChevronUp aria-hidden className="size-4 shrink-0 text-cf-text-muted" />
      </button>
      </>
    );
  }
  return (
    <>
    {watches}
    <section data-testid="ember-ask" aria-label={count === 1 ? "Question from " + ask.title : `Question ${String(index + 1)} of ${String(count)}, from ${ask.title}`}
      className="cf-ember-ask overflow-hidden rounded-lg border border-cf-warning/40 bg-cf-surface-raised">
      <div className="flex min-w-0 items-center gap-1.5 py-1.5 pr-1.5 pl-3 text-caption">
        <MessageCircleQuestion aria-hidden className="size-3.5 shrink-0 text-cf-warning-text" />
        <Tip label={ask.title} whenTruncated>
          <button type="button" className="flex min-w-0 cursor-pointer items-center gap-1 rounded-sm font-medium text-cf-text-muted hover:text-cf-text hover:underline"
            aria-label={"Open thread " + ask.title} onClick={() => { openThread(ask.worker); }}>
            <span className="truncate">{ask.title}</span><ArrowUpRight aria-hidden className="size-3 shrink-0" />
          </button>
        </Tip>
        <span className="flex-1" />
        {count > 1 && (
          <span className="flex shrink-0 items-center gap-0.5 text-cf-text-muted tabular-nums">
            <Button type="button" variant="ghost" size="icon-xs" aria-label="Previous question" disabled={index === 0} onClick={() => { go(index - 1); }}><ChevronLeft /></Button>
            {index + 1} of {count}
            <Button type="button" variant="ghost" size="icon-xs" aria-label="Next question" disabled={index === count - 1} onClick={() => { go(index + 1); }}><ChevronRight /></Button>
          </span>
        )}
        <Tip label="Fold the questions">
          <Button type="button" variant="ghost" size="icon-xs" aria-label="Fold the questions" aria-expanded onClick={() => { foldEmberQuestions(true); }}><ChevronDown /></Button>
        </Tip>
      </div>
      <Question key={ask.worker} ask={ask} emberId={threadId} answered={answered} />
    </section>
    </>
  );
}
