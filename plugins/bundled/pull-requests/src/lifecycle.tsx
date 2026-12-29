import { Button, DropdownMenuItem, DropdownMenuItemContent } from "@cf/ui";
import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowLeft, Check, ChevronDown, CircleAlert, CircleCheck, CircleX, Ellipsis, GitMerge, GitPullRequest, GitPullRequestClosed, GitPullRequestDraft, RotateCcw, X, Zap } from "@cf/icons";
import { useDraft, useView, view } from "@cf/view";
import { ActionMenu } from "./actionMenu.js";
import { Time, useRepositoryPreference } from "./common.js";
import { usePrompt, type EditorProps } from "./compose.js";
import { allowedMethods, keepBranchReason, mergeGuard, methodHint, methods, optionalChecks, preferredMethod, readiness, stands,
  type Change, type Method, type Operation } from "./readiness.js";

const labels = {
  merge: "Merge…", auto: "Enable auto-merge…", cancel: "Cancel auto-merge", ready: "Ready for review",
  draft: "Convert to draft", close: "Close pull request", reopen: "Reopen pull request", revert: "Revert…",
};
const commands = {
  merge: "pr.merge", auto: "pr.auto-merge", cancel: "pr.auto-merge", ready: "pr.draft",
  draft: "pr.draft", close: "pr.close", reopen: "pr.close", revert: "pr.revert",
} as const;
/** The switches that turn a command's change back: ready is pr.draft's off, reopen pr.close's. */
const off: Partial<Record<keyof typeof commands, { draft: false } | { closed: false }>> = { ready: { draft: false }, reopen: { closed: false } };

interface Outcome { text: string; revert?: number; pending?: boolean; warning?: boolean }
type Recorded = Outcome & { operation: Change | Operation; fetchedAt?: string };

const mergeLabels = { merge: "Create a merge commit", squash: "Squash and merge", rebase: "Rebase and merge" };

export function Lifecycle(props: Omit<EditorProps, "close"> & { now: number; hosted: boolean; menu: (secondary: ReactNode, close: () => void) => ReactNode; review: ReactNode }) {
  const { target, detail, login, writable, actions, now, hosted } = props;
  const snapshot = useView();
  const grants = snapshot?.commands;
  // The method chosen last in this repository, in every pull request of it.
  const [chosen, select] = useRepositoryPreference<Method | null>("method", target.repo, null);
  const allowed = allowedMethods(detail.merging.methods);
  const method = preferredMethod(allowed, chosen);
  const { pullRequest: pr, commit } = detail;
  const status = useMemo(() => readiness(detail, login), [detail, login]);
  const current = useRef({ detail, login, writable, grants });
  useLayoutEffect(() => { current.current = { detail, login, writable, grants }; });
  const prompt = usePrompt(actions, JSON.stringify([target.repo, target.number, login]));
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

  function change(key: Change | Operation) {
    if (busy || !writable || !grants?.includes(commands[key])) return;
    actions.clear();
    if (key === "merge" || key === "auto") {
      if (!method) return;
      const auto = key === "auto";
      const keep = keepBranchReason(detail);
      const note = [auto && "GitHub will merge when required reviews and checks pass.",
        { "": "", running: "Some optional checks are still running.", failing: "Some optional checks have failed." }[optionalChecks(detail)]].filter(Boolean).join(" ");
      prompt(key, {
        kind: "confirm", title: auto ? "Set up auto-merge" : "Merge pull request",
        subject: target.repo + " #" + target.number, description: from + " at " + commit.sha.slice(0, 7) + " into " + into,
        confirm: auto ? "Enable auto-merge" : "Merge", ...(note && { note }),
        choices: allowed.map(m => ({ id: m, label: methods[m].title, tone: "success", hint: methodHint(m, commit.commits.total, into) })),
        ...(!auto && { checkbox: { label: "Delete remote branch after merge", disabled: !!keep,
          hint: keep || "Deletes origin/" + from + ". Local branches and worktrees stay in place." } }),
      }, { choice: method, checked: !auto && !keep }, answer => {
        // Keep the approved head pinned and recheck live authority and branch protection.
        const latest = current.current;
        const chosen = allowed.find(m => m === answer.choice);
        const problem = mergeGuard(detail, latest.detail, key, chosen, answer.checked,
          latest.writable && login === latest.login && !!latest.grants?.includes(commands[key]), latest.login);
        if (problem || !chosen) { actions.fail(problem || "Select a merge method."); return; }
        const args = { ...target, method: chosen, head: commit.sha };
        // This dialog is the confirmation: the app asks nothing more.
        if (auto) void actions.run(key, () => view.invoke("pr.auto-merge", args, { yes: true }),
          message => record(key, { text: message || "Auto-merge requested" }));
        else void actions.run(key, () => view.invoke("pr.merge", { ...args, deleteBranch: answer.checked }, { yes: true }), (message, data) => {
          const pending = data?.merged === false;
          record(key, { text: message || (pending ? "GitHub accepted the merge. Waiting for completion." : "Merge requested"),
            pending, warning: !!(answer.checked && data?.merged && !data.branchDeleted) });
        });
      });
    } else if (key === "revert") {
      void actions.run(key, () => view.invoke("pr.revert", target), (message, data) => {
        record(key, { text: data ? "Created a revert pull request" : message || "Revert requested", revert: data?.number });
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
    const label = merge && method ? mergeLabels[method] : labels[key];
    if (secondary) return <DropdownMenuItem key={key} variant={key === "close" ? "destructive" : "default"}
      disabled={!writable || busy || waiting} onSelect={() => change(key)}><DropdownMenuItemContent title={label} /></DropdownMenuItem>;
    const button = <Button key={key} size="sm" variant="outline" className={merge ? "merge" : ""}
      disabled={!writable || busy || waiting} title={waiting ? "Refresh to check the current state" : undefined}
      onClick={e => { if (e.detail < 2) change(key); }}>
      {merge ? <GitMerge /> : key === "auto" ? <Zap /> : key === "revert" ? <RotateCcw /> : null}
      {actions.busy === key ? "Working…" : label}
    </Button>;
    if (!merge || allowed.length <= 1) return button;
    return <div className="merge-split">{button}
      <ActionMenu label="Choose merge method" icon={<ChevronDown />}>
        {allowed.map(m => <DropdownMenuItem key={m} disabled={busy} onSelect={() => select(m)}>
          <Check style={{ visibility: method === m ? "visible" : "hidden" }} />{mergeLabels[m]}
        </DropdownMenuItem>)}
      </ActionMenu>
    </div>;
  }

  // What the last action said, until the pull request is no longer as that left it.
  const told = outcome && stands(outcome, detail) ? outcome : null;
  const revert = told?.revert;
  return <header className={"review-header wash-" + status.tone}>
    <div className="headline">
      <span className="repo text-caption muted">{pr.repo} <span>#{pr.number}</span></span>
      <ActionMenu label="Pull request actions" icon={<Ellipsis />} open={menuOpen} onOpenChange={setMenuOpen}>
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
      {revert && <button className="text-link" disabled={busy} onClick={() => void actions.run("open", () => hosted
        ? view.invoke("pr.open", { repo: target.repo, number: revert })
        : view.invoke("plugin.open", { view: "detail", repo: target.repo, number: revert }))}>Open #{revert}</button>}
      <button className="icon push" aria-label="Dismiss outcome" onClick={() => setOutcome(null)}><X /></button>
    </div>}
  </header>;
}
