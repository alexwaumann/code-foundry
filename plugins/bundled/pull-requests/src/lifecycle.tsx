import { Button, DropdownMenuItem, DropdownMenuItemContent } from "@cf/ui";
import { useMemo, useState, type ReactNode } from "react";
import { ArrowLeft, CircleAlert, CircleCheck, Ellipsis, GitMerge, GitPullRequest, GitPullRequestClosed, GitPullRequestDraft, RotateCcw, X, Zap } from "@cf/icons";
import { useDraft, useView, view } from "@cf/view";
import { ActionMenu } from "./actionMenu.js";
import { offer, Time } from "./common.js";
import type { EditorProps } from "./common.js";
import { askEnded } from "./feedback.js";
import { readiness, stands, type Change, type Operation } from "./readiness.js";

const labels = {
  merge: "Merge…", auto: "Merge when ready…", cancel: "Cancel auto-merge", ready: "Ready for review",
  draft: "Convert to draft", close: "Close pull request", reopen: "Reopen pull request", revert: "Revert",
};
const commands = {
  merge: "pr.merge", auto: "pr.merge", cancel: "pr.auto-merge", ready: "pr.draft",
  draft: "pr.draft", close: "pr.close", reopen: "pr.close", revert: "pr.revert",
} as const;
/** The switches that turn a command's change back: ready is pr.draft's off, reopen pr.close's. */
const off: Partial<Record<keyof typeof commands, { draft: false } | { closed: false }>> = { ready: { draft: false }, reopen: { closed: false } };

/** toasted: the app's toast said it, with its way back, so the page does not say it again. */
interface Outcome { text: string; revert?: number; pending?: boolean; warning?: boolean; toasted?: boolean }
type Recorded = Outcome & { operation: Change | Operation; fetchedAt?: string };

export function Lifecycle(props: Omit<EditorProps, "close"> & {
  now: number; hosted: boolean; menu: (secondary: ReactNode, close: () => void) => ReactNode; menuClosed?: () => void; review: ReactNode;
  /** Review is the header's filled button: the user's review is asked. */
  reviewAsked: boolean;
}) {
  const { target, detail, login, writable, actions, now, hosted } = props;
  const snapshot = useView();
  const grants = snapshot?.commands;
  const { pullRequest: pr, commit } = detail;
  const status = useMemo(() => readiness(detail, login), [detail, login]);
  const [outcome, setOutcome] = useDraft<Recorded | null>("outcome", null);
  const [menuOpen, setMenuOpen] = useState(false);
  const merged = pr.state === "merged";
  const busy = !!actions.busy;
  const from = pr.head.branch ?? "its branch", into = pr.base.branch ?? "the base branch";
  const Icon = merged ? GitMerge : pr.state === "closed" ? GitPullRequestClosed :
    pr.draft ? GitPullRequestDraft : GitPullRequest;

  function record(operation: Change | Operation, outcome: Outcome) {
    setOutcome({ ...outcome, operation, fetchedAt: detail.fetchedAt });
  }

  // Close and Revert answer their own question (the page's yes, InvokeOptions.yes): each is a clear
  // step of its own, taken back from the toast that says it. Its Reopen and Open act on the press.
  const open = (number: number) => void actions.run("open", () => hosted
    ? view.invoke("pr.open", { repo: target.repo, number })
    : view.invoke("plugin.open", { view: "detail", repo: target.repo, number }));
  const reopen = () => void actions.run("reopen", () => view.invoke("pr.close", { ...target, closed: false }),
    message => record("reopen", { text: message || "Change requested" }));

  function change(key: Change | Operation) {
    if (busy || !writable || !grants?.includes(commands[key])) return;
    if (key === "merge" || key === "auto") {
      // The app's merge dialog asks how, and whether the branch goes, of the commit shown here; it
      // merges now or when ready, as the pull request allows by then. Its run is the answer.
      void actions.run(key, () => view.invoke("pr.merge", { ...target, head: commit.sha }, { ask: true }), (message, data) => {
        // The merge dialog's toast says it, with Turn off.
        if (data?.autoMerge) return record("auto", { text: message || "Auto-merge requested", toasted: true });
        const pending = data?.merged === false;
        record("merge", { text: message || (pending ? "GitHub accepted the merge. Waiting for completion." : "Merge requested"), pending });
      }, askEnded);
    } else if (key === "revert") {
      void actions.run(key, () => view.invoke("pr.revert", target, { yes: true }), (message, data) => {
        record(key, { text: data ? "Created a revert pull request" : message || "Revert requested", revert: data?.number });
        const opened = data?.number;
        if (opened) void offer("Opened #" + opened + ", which reverts #" + pr.number, "Open").then(pressed => { if (pressed) open(opened); });
      });
    } else if (key === "close") {
      void actions.run(key, () => view.invoke("pr.close", target, { yes: true }), message => {
        record(key, { text: message || "Change requested", toasted: true });
        void offer("Closed #" + pr.number, "Reopen").then(pressed => { if (pressed) reopen(); });
      });
    } else {
      void actions.run(key, () => key === "cancel" ? view.invoke("pr.auto-merge", { ...target, on: false }) :
        view.invoke(commands[key], { ...target, ...off[key] }), message => record(key, { text: message || "Change requested" }));
    }
  }

  function control(key: Change | Operation, secondary = false) {
    if (!grants?.includes(commands[key])) return null;
    // Wait for a new detail before repeating an accepted write. A
    // successful revert stays available through the new PR link.
    if (key === "revert" && outcome?.revert) return null;
    const waiting = outcome?.operation === key && outcome.fetchedAt === detail.fetchedAt;
    const merge = key === "merge";
    const label = labels[key];
    if (secondary) return <DropdownMenuItem key={key} variant={key === "close" ? "destructive" : "default"}
      disabled={!writable || busy || waiting} onSelect={() => change(key)}><DropdownMenuItemContent title={label} /></DropdownMenuItem>;
    // Merge… is the header's main button, in the theme's primary colour as in the merge dialog it
    // opens, unless Review is: one filled button at a time.
    return <Button key={key} size="sm" variant={merge && !props.reviewAsked ? "default" : "outline"}
      disabled={!writable || busy || waiting} title={waiting ? "Refresh to check the current state" : undefined}
      onClick={e => { if (e.detail < 2) change(key); }}>
      {merge ? <GitMerge /> : key === "auto" ? <Zap /> : key === "revert" ? <RotateCcw /> : null}
      {actions.busy === key ? "Working…" : label}
    </Button>;
  }

  // What the last action said, until the pull request is no longer as that left it.
  const told = outcome && !outcome.toasted && stands(outcome, detail) ? outcome : null;
  const revert = told?.revert;
  return <header className={"review-header wash-" + status.tone}>
    <div className="headline">
      <span className="repo text-caption muted">{pr.repo} <span>#{pr.number}</span></span>
      <ActionMenu label="Pull request actions" icon={<Ellipsis />} open={menuOpen} onOpenChange={setMenuOpen} onClosed={props.menuClosed}>
        {props.menu(status.secondary.map(key => control(key, true)), () => setMenuOpen(false))}
      </ActionMenu>
    </div>
    <h1 className="text-heading" tabIndex={-1}>{pr.title || "#" + pr.number}</h1>
    <div className="branches muted text-caption" title={into + " ← " + from}>
      <span>{into}</span><ArrowLeft /><span>{from}</span>
    </div>
    <div className="headline readiness" aria-label="Merge status">
      <div className={"status text-heading " + status.tone}><Icon />{status.title}</div>
      {merged && detail.mergeCommitSha && <code title={detail.mergeCommitSha}>{detail.mergeCommitSha.slice(0, 7)}</code>}
      <Time value={merged ? pr.mergedAt : detail.closedAt} now={now} relative />
      <div className="tools push decisions">
        {props.review}
        {status.main && control(status.main)}
      </div>
    </div>
    {told && <div className="headline outcome" role="status">
      {told.pending || told.warning ? <CircleAlert className="warning" /> : <CircleCheck className="success" />}
      <span>{told.text}</span>
      {revert && <button className="text-link" disabled={busy} onClick={() => open(revert)}>Open #{revert}</button>}
      <button className="icon push" aria-label="Dismiss outcome" onClick={() => setOutcome(null)}><X /></button>
    </div>}
  </header>;
}
