import { Send } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { useArmed } from "@/components/confirm/useArmed";
import { PanelComposer } from "@/components/compose/PanelComposer";
import { detailFresh, type TaskKind } from "@/lib/pr/readiness";
import { reviewMenu, taskMenu } from "@/lib/pr/reviewRouting";
import { pushes, taskVerb, type TaskTarget } from "@/lib/pr/taskRouting";
import { useReadiness } from "@/lib/pr/useReadiness";
import { links, useSpaceThreads } from "@/lib/pr/useSpaceThreads";
import { useTaskRouting, type RowRouting } from "@/lib/pr/useTaskRouting";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/components/ui/dialog";
import { pullRequestDetailResource, pullRequestKey, usePullRequestDetail, useViewerLogin } from "@/stores/gh";
import { linkPullRequestToThread } from "@/stores/prPanel";
import { runPrTask } from "@/stores/prTasks";
import { askedRun, clearPrQuestion, closePrThreadDialog, finishPrThreadDialog, prQuestion, setPrQuestion, usePrThreadDialogStore, type AskedRun, type PrThreadIntent } from "@/stores/prThreadDialog";
import { startPrThread } from "@/stores/prThreads";
import { useResource } from "@/stores/resource";
import { useThreadsStore } from "@/stores/threads";
import type { PullRequestDetailView } from "@/api/gh";
import type { PrRef } from "@/surfaces/pullrequestTarget";

/**
 * The dialog's request: what it asks, and how it ends. `accept` runs a choice, which answers the
 * caller and closes the dialog once it succeeds; one that fails leaves it open, and `retry` hears
 * why, so that the user can try again, or copy what they typed.
 */
interface ThreadRequest {
  intent: PrThreadIntent;
  cancel: () => void;
  accept: (run: (r: AskedRun) => Promise<boolean>, retry: (why?: string) => void) => void;
}

interface Choice {
  id: string;
  label: string;
  hint?: string;
  disabled?: boolean;
  submit: string;
  run: (r: AskedRun) => Promise<boolean>;
}

/** The choice that is chosen and how the user picks another, when the caller keeps them (TaskRequest). */
interface Pick {
  selected: string | undefined;
  select: (id: string) => void;
}

function Prompt({ request, heading, description, choices, warn, pick }: {
  request: ThreadRequest; heading: string; description: string; choices: Choice[]; warn?: boolean; pick?: Pick;
}) {
  const armed = useArmed(true);
  const [own, setOwn] = useState(request.intent.operation === "link" ? undefined : choices[0]?.id);
  const { selected, select } = pick ?? { selected: own, select: setOwn };
  const [busy, setBusy] = useState(false);
  const { pr, caller } = request.intent;
  const choice = choices.find(c => c.id === selected);
  // Keep the exact user choice through the grant round trip. A removed
  // thread, newly linked destination or changed review head invalidates it.
  const current = useRef(choice);
  useLayoutEffect(() => {
    current.current = choice;
    return () => { current.current = undefined; };
  }, [choice]);
  function confirm() {
    if (!armed || busy || !choice || choice.disabled) return;
    setBusy(true);
    request.accept(async (r) => {
      const live = current.current;
      if (!live || live.id !== choice.id || live.disabled) return false;
      return choice.run(r);
    }, () => { setBusy(false); });
  }
  return <Dialog open onOpenChange={open => { if (!open) request.cancel(); }}>
    <DialogContent className="cf-guarded max-h-[80vh] max-w-md overflow-auto p-5" data-tone={warn ? undefined : "success"}
      onOpenAutoFocus={event => {
        if (!(event.currentTarget instanceof HTMLElement)) return;
        event.preventDefault();
        event.currentTarget.querySelector<HTMLElement>("[data-cancel]")?.focus();
      }}>
      <DialogTitle>{heading}</DialogTitle>
      <DialogDescription className="mt-2 break-words">
        <strong>{pr.slug} #{pr.number}</strong>{caller && <> · Requested by <bdi>{caller}</bdi></>}
      </DialogDescription>
      <p className="text-body mt-3">{description}</p>
      {choices.some(c => c.label) && <fieldset disabled={busy} className="mt-3 max-h-56 overflow-auto">
        <legend className="sr-only">Destination</legend>
        {choices.map(c => <label key={c.id} className="flex items-center gap-2 py-1.5 text-body">
          <input type="radio" name="destination" value={c.id} disabled={c.disabled}
            checked={selected === c.id} onChange={() => { select(c.id); }} />
          <span className="min-w-0 break-words"><bdi>{c.label}</bdi>
            {c.hint && <span className="block text-caption">{c.hint}</span>}
          </span>
        </label>)}
      </fieldset>}
      <DialogFooter className="mt-5">
        <Button variant="ghost" size="sm" data-cancel onClick={request.cancel}>Cancel</Button>
        {choices.length > 0 && <Button size="sm" data-confirm-answer disabled={busy || !armed || !choice || choice.disabled}
          onClick={confirm}>{choice?.submit ?? choices[0]?.submit}</Button>}
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}

function Link({ request }: { request: ThreadRequest }) {
  const { pr } = request.intent;
  const ids = useSpaceThreads();
  const threads = useThreadsStore(useShallow(s => ids.map(id => s.byId[id])));
  const linked = useThreadsStore(useShallow(s => ids.map(id => links(s.byId, id, pr))));
  const choices = ids.map((id, i) => ({
    id, label: threads[i]?.name || id, hint: linked[i] ? "Already linked" : "", disabled: linked[i] || !threads[i],
    submit: "Link thread", run: (r: AskedRun) => linkPullRequestToThread(id, pr, r),
  }));
  return <Prompt request={request} heading="Link to thread" choices={choices}
    description={ids.length ? "Choose a thread in this space. The link is permanent." : "Open a thread in this space first."} />;
}

/** A task's choice: the head it is offered for and the place, so that a new head or another place is another choice. */
const taskChoice = (head: string, target: TaskTarget): string => JSON.stringify([head, target]);

/** A task's choices: where the daemon would send it for the page's thread, and the other places, in its order. */
function Task({ request, detail, kind, routing, pick }: { request: ThreadRequest; detail: PullRequestDetailView; kind: TaskKind; routing: RowRouting | null; pick: Pick }) {
  const { pr } = request.intent;
  const readiness = useReadiness(detail);
  const verb = taskVerb(kind, detail, useViewerLogin());
  if (!verb || !readiness.rows.some(r => r.task === kind)) {
    return <Prompt request={request} heading="Task unavailable" choices={[]} description="Check the latest pull request status and your access." />;
  }
  if (!routing) return <Prompt request={request} heading="Check pull request status" choices={[]} description="Checking available tasks…" />;
  const menu = kind === "review" ? reviewMenu(routing.review) : taskMenu(kind, verb, routing.tasks);
  const choices = menu.items.map(({ target, text, hint }) => ({
    id: taskChoice(detail.pullRequest.headSha, target), label: target.kind === "open" ? "Open " + target.name : text,
    hint, submit: target.kind === "open" ? "Open thread" : target.kind === "new" ? "Start thread" : "Send task",
    // Open runs the review with no place named: the daemon answers with the review thread that
    // this head has (opened), which the window opens, and sends nothing.
    run: async (r: AskedRun) => await runPrTask(pr, kind, target.kind === "open" ? null : target, r) !== null,
  }));
  const description = pushes(kind) ? "This asks the agent to change code, run tests and push to the PR branch." +
    (kind === "conversations" ? " It also asks the agent to reply on GitHub and resolve addressed conversations." : "") :
    routing.review.state === "current" ? "Open the existing review without sending a task, or start a new review." :
      "Choose a thread for the agent’s review. You decide what to submit on GitHub.";
  return <Prompt request={request} heading={menu.title} description={description} choices={choices} warn={pushes(kind)} pick={pick} />;
}

function TaskRequest({ request, kind, thread }: { request: ThreadRequest; kind: TaskKind; thread: string | null }) {
  const { pr } = request.intent;
  const key = pullRequestKey(pr.slug, pr.number);
  const entry = useResource(pullRequestDetailResource, key);
  const detail = usePullRequestDetail(key);
  // The answer for the page's own thread only: another thread's names other places.
  const routing = useTaskRouting(pr, thread, true);
  const fresh = detail && !entry?.error && detailFresh(detail) ? detail : null;
  // The dialog opens with the place chosen that pr.get's work names for this kind, the place the
  // page's button names, so that its submit does what the button said. It is chosen once, when the
  // dialog first knows it: a place that went since (an archived thread) leaves nothing chosen, not
  // another place. Kept here, a choice outlasts a refresh of the pull request.
  const [selected, select] = useState<string | null>(null);
  if (selected === null && fresh && routing) {
    select(taskChoice(fresh.pullRequest.headSha, (kind === "review" ? routing.review : routing.tasks).default));
  }
  if (!fresh) {
    return <Prompt request={request} heading="Check pull request status" choices={[]} description={
      entry?.error || detail?.fetchFailed ? "Could not verify the latest status. Refresh and try again." : "Checking available tasks…"} />;
  }
  return <Task request={request} kind={kind} detail={fresh} routing={routing} pick={{ selected: selected ?? undefined, select }} />;
}

const starts = {
  ask: ["Ask a question", "Start a new thread with your question about this pull request."],
  explain: ["Explain this pull request", "Start a new thread to walk through the changes for a first-time reviewer."],
  fix: ["Fix findings", "Start a new thread to edit code for review findings and failed checks. This may create a worktree on the PR branch."],
} as const;

/**
 * pr.task's ask: the question, kept as the pull request's unsent one until a thread starts with it.
 * The question goes straight to the new thread; a start that fails leaves the dialog open with the
 * text, and says why when it is known.
 */
function Ask({ request, caller, pr }: { request: ThreadRequest; caller: string; pr: PrRef }) {
  const text = usePrThreadDialogStore(s => prQuestion(s, pr));
  const [busy, lock] = useState(false);
  // Why the last start failed: "" when it is not known, null when it did not fail.
  const [failed, retry] = useState<string | null>(null);
  const armed = useArmed(true);
  const disabled = !armed || !text.trim() || busy;
  function close() {
    if (!busy) request.cancel();
  }
  return <Dialog open onOpenChange={open => { if (!open) close(); }}>
    <DialogContent className="cf-guarded max-w-lg p-5" data-tone="success" onOpenAutoFocus={event => {
      if (!(event.currentTarget instanceof HTMLElement)) return;
      event.preventDefault();
      event.currentTarget.querySelector("textarea")?.focus();
    }}>
      <DialogTitle>Ask a question</DialogTitle>
      <DialogDescription className="mt-2 mb-3 break-words">
        Start a new thread about <strong>{pr.slug + " #" + String(pr.number)}</strong>{caller && <> · Requested by <bdi>{caller}</bdi></>}
      </DialogDescription>
      {failed !== null && <p role="alert" className="mb-2 select-text text-body break-words">{failed ? `Couldn’t start the thread: ${failed}. Your question is still here.` : "Couldn’t start the thread. Your question is still here. Try again."}</p>}
      <PanelComposer ariaLabel="Question" label="Question" text={text} onTextChange={next => { setPrQuestion(pr, next); }}
        placeholder="What would you like to know?" hint="Enter to ask · Shift+Enter for a new line" submitKey="enter"
        submit={{ label: "Ask in new thread", icon: Send, armed, className: "bg-cf-accent text-cf-accent-foreground enabled:hover:bg-cf-accent/90", disabled, busy }}
        onSubmit={() => {
          if (!disabled) {
            lock(true);
            retry(null);
            const sent = text;
            request.accept(async (r) => {
              const started = await startPrThread("ask", pr, sent.trim(), r) !== null;
              if (started) clearPrQuestion(pr, sent);
              return started;
            }, (why) => { lock(false); retry(why ?? ""); });
          }
          // The dialog closes once the thread started (finishPrThreadDialog).
          return Promise.resolve(false);
        }} locked={busy} focusRequest={0} onClose={close}
        testIds={{ root: "page-composer", input: "page-text", hint: "page-hint", cancel: "page-cancel", submit: "page-submit" }} />
    </DialogContent>
  </Dialog>;
}

/** The dialog that a call of thread.pr.link or pr.task with ask opens (stores/prThreadDialog.ts). */
function ThreadDialog({ request, thread }: { request: ThreadRequest; thread: string | null }) {
  const { intent } = request;
  if (intent.operation === "link") return <Link request={request} />;
  if (intent.operation === "task") return <TaskRequest request={request} kind={intent.kind} thread={thread} />;
  const { operation, pr } = intent;
  const [title, description] = starts[operation];
  if (operation === "ask") return <Ask request={request} caller={intent.caller} pr={pr} />;
  return <Prompt request={request} heading={title} description={description} warn={operation === "fix"}
    choices={[{ id: operation, label: "", submit: "Start thread",
      run: async (r: AskedRun) => await startPrThread(operation, pr, "", r) !== null }]} />;
}

/** The app's one such dialog, mounted once (App.tsx). */
export function PrThreadDialog() {
  const intent = usePrThreadDialogStore(s => s.intent);
  const thread = usePrThreadDialogStore(s => s.thread);
  const asked = usePrThreadDialogStore(s => s.asked);
  const seq = usePrThreadDialogStore(s => s.seq);
  if (!intent) return null;
  const request: ThreadRequest = {
    intent,
    cancel: closePrThreadDialog,
    accept: (run, retry) => {
      let why: string | undefined;
      void run(askedRun(message => { why = message; })).catch(() => false).then(ok => {
        if (ok) finishPrThreadDialog(asked);
        else retry(why);
      });
    },
  };
  return <ThreadDialog key={seq} request={request} thread={thread} />;
}
