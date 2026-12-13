import { useMemo, useState } from "react";
import { ChevronDown, CircleAlert, CircleCheck, CircleDashed, CircleX, GitMerge, RotateCcw, X, Zap } from "@cf/icons";
import { useDraft, usePreference, useView, view } from "@cf/view";
import { Time } from "./common.js";
import { Modal, type EditorProps } from "./compose.js";
import { allowedMethods, keepBranchReason, mergeGuard, methodHint, methods, preferredMethod, readiness, taskLabels,
  type Change, type Method, type Operation } from "./readiness.js";

const labels = {
  merge: "Merge…", auto: "Enable auto-merge…", cancel: "Cancel auto-merge", ready: "Ready for review",
  draft: "Convert to draft", close: "Close pull request", reopen: "Reopen pull request", revert: "Revert…",
};
const commands = {
  merge: "pr.merge", auto: "pr.auto-merge", cancel: "pr.auto-merge", ready: "pr.ready",
  draft: "pr.draft", close: "pr.close", reopen: "pr.reopen", revert: "pr.revert",
} as const;

interface Outcome { text: string; revert?: number; pending?: boolean; warning?: boolean }
type Recorded = Outcome & { operation: Change | Operation; fetchedAt?: string };

function MergeOptions(props: EditorProps & { operation: Operation; done: (outcome: Outcome) => void }) {
  const { operation, actions, target, login, detail, writable, close, done } = props;
  // Freeze what the user is reviewing. Never substitute a new SHA into
  // a merge that was prepared against the previous commit.
  const [start] = useState(() => ({ detail, login }));
  const pr = start.detail.pullRequest!;
  const allowed = allowedMethods(start.detail.mergeMethodsAllowed);
  const [local, remember] = usePreference<Method | null>("method", null);
  const shared = useView()?.controls?.mergeMethod;
  const preferred = shared === undefined ? local : shared;
  const [method, setMethod] = useState(() => preferredMethod(allowed, preferred));
  const auto = operation === "auto";
  const keep = keepBranchReason(start.detail);
  const [remove, setRemove] = useState(!auto && !keep);
  const problem = mergeGuard(start.detail, detail, operation, method, remove, writable && start.login === login, login);
  const busy = !!actions.busy;

  async function submit() {
    if (problem || busy || !method) return;
    const args = { ...target, method, headSha: pr.headSha };
    const completed = auto ?
      await actions.run("auto", () => view.invoke("pr.auto-merge", args),
        message => done({ text: message || "Auto-merge requested" })) :
      await actions.run("merge", () => view.invoke("pr.merge", { ...args, deleteBranch: remove }), (message, data) => {
        const pending = data?.merged === false;
        const kept = remove && data?.merged && !data.branchDeleted;
        done({ text: message || (pending ? "GitHub accepted the merge. Waiting for completion." : "Merge requested"),
          pending, warning: kept });
      });
    if (completed) {
      if (shared === undefined) remember(method);
      close();
    }
  }

  return <Modal {...props} title={auto ? "Set up auto-merge" : "Merge pull request"}>
    <div className="merge-target">
      <strong>{pr.headRef}</strong> at <code title={pr.headSha}>{pr.headSha.slice(0, 7)}</code> into <strong>{pr.baseRef}</strong>
    </div>
    <div className="verdicts" role="group" aria-label="Merge method">
      {allowed.map(key => <button className="control" key={key} aria-pressed={key === method} disabled={busy}
        onClick={() => {
          setMethod(key);
          if (shared === undefined) remember(key);
          else view.selectMergeMethod?.(key);
        }}>{methods[key].title}</button>)}
    </div>
    {method && <p className="hint muted">{methodHint(method, start.detail.commitCount, pr.baseRef)}</p>}
    {auto ? <p className="merge-note">GitHub will merge when required reviews and checks pass.</p> :
      <label className="merge-note">
        <input type="checkbox" checked={remove} disabled={busy || !!keep} onChange={e => setRemove(e.target.checked)} />
        <span>Delete remote branch after merge
          <small>{keep || "Deletes origin/" + pr.headRef + ". Local branches and worktrees stay in place."}</small>
        </span>
      </label>}
    {pr.mergeStateStatus === "MERGE_STATE_STATUS_UNSTABLE" && <p className="alert warning">Some optional checks have failed.</p>}
    {problem && <p role="alert" className="alert warning">{problem}</p>}
    <footer className="headline">
      <button data-focus className="control push" disabled={busy} onClick={close}>Cancel</button>
      <button className="control primary" disabled={busy || !!problem} onClick={() => void submit()}>
        {busy ? "Waiting for host…" : "Continue to confirmation"}
      </button>
    </footer>
  </Modal>;
}

export function Lifecycle(props: Omit<EditorProps, "close"> & { now: number; hosted: boolean }) {
  const { target, detail, login, writable, actions, now, hosted } = props;
  const grants = useView()?.commands;
  const pr = detail.pullRequest!;
  const status = useMemo(() => readiness(detail, login), [detail, login]);
  const [operation, setOperation] = useState<Operation>();
  const [outcome, setOutcome] = useDraft<Recorded | null>("outcome", null);
  const [expanded, setExpanded] = useDraft<boolean | null>("requirements", null);
  const merged = pr.state === "PULL_REQUEST_STATE_MERGED";
  const show = expanded ?? status.rows.some(r => r.tone === "error" || r.tone === "warning");
  const busy = !!actions.busy;
  const Icon = merged ? GitMerge : status.tone === "success" ? CircleCheck : status.tone === "error" ? CircleX :
    status.tone === "warning" ? CircleAlert : detail.autoMergeEnabled ? Zap : CircleDashed;

  function record(operation: Change | Operation, outcome: Outcome) {
    setOutcome({ ...outcome, operation, fetchedAt: detail.fetchedAt });
  }

  function change(key: Change | Operation) {
    if (busy || !writable || !grants?.includes(commands[key])) return;
    actions.clear();
    if (key === "merge" || key === "auto") {
      setOperation(key);
    } else if (key === "revert") {
      void actions.run(key, () => view.invoke("pr.revert", target), (message, data) => {
        record(key, { text: data ? "Created a revert pull request" : message || "Revert requested", revert: data?.number });
      });
    } else {
      void actions.run(key, () => key === "cancel" ? view.invoke("pr.auto-merge", { ...target, off: true }) :
        view.invoke(commands[key], target), message => record(key, { text: message || "Change requested" }));
    }
  }

  function control(key: Change | Operation) {
    if (!grants?.includes(commands[key])) return null;
    // Wait for a new detail before repeating an accepted write. A
    // successful revert stays available through the new PR link.
    if (key === "revert" && outcome?.revert) return null;
    const waiting = outcome?.operation === key && outcome.fetchedAt === detail.fetchedAt;
    return <button key={key} className={"control" + (key === "close" ? " danger" : "")}
      disabled={!writable || busy || waiting} title={waiting ? "Refresh to check the current state" : undefined}
      onClick={e => { if (e.detail < 2) change(key); }}>
      {key === "merge" ? <GitMerge /> : key === "auto" ? <Zap /> : key === "revert" ? <RotateCcw /> : null}
      {actions.busy === key ? "Working…" : labels[key]}
    </button>;
  }

  const title = <><Icon className={status.tone} /><strong>{status.title}</strong></>;
  const more = status.rows.length > 0 || status.secondary.length > 0;
  const revert = outcome?.revert;
  const pending = outcome?.pending && !merged;
  return <section className="readiness" aria-label="Merge status">
    <div className="headline">
      {more ? <button className="disclosure" aria-expanded={show} title="Merge requirements and actions" onClick={() => setExpanded(!show)}>
        {title}<ChevronDown className="muted" />
      </button> : <div className="disclosure">{title}</div>}
      {merged && detail.mergeCommitSha && <code title={detail.mergeCommitSha}>{detail.mergeCommitSha.slice(0, 7)}</code>}
      <Time value={merged ? pr.mergedAt : detail.closedAt} now={now} />
      {status.main && <div className="push">{control(status.main)}</div>}
    </div>
    {more && show && <div className="requirements">
      {status.rows.map(row => {
        const Mark = row.tone === "success" ? CircleCheck : row.tone === "error" ? CircleX :
          row.tone === "warning" ? CircleAlert : CircleDashed;
        const kind = row.task;
        return <div key={row.text} className="requirement">
          <Mark className={row.tone} /><span>{row.text}{row.detail && <span className="muted"> · {row.detail}</span>}</span>
          {row.link && grants?.includes("pr.link.open") && <button className="text-link push" disabled={busy}
            onClick={() => void actions.run("link", () => view.invoke("pr.link.open", { ...target, url: row.link! }))}>
            Open workflow
          </button>}
          {kind && grants?.includes("pr.thread.task") && <button className="text-link push" disabled={busy || !writable}
            onClick={() => void actions.run(kind, () => view.invoke("pr.thread.task", { ...target, kind }))}>
            {taskLabels[kind]} in thread…
          </button>}
        </div>;
      })}
      {!!status.secondary.length && <div className="tools">{status.secondary.map(control)}</div>}
    </div>}
    {outcome && !(outcome.pending && merged) && <div className="headline outcome" role="status">
      {pending || outcome.warning ? <CircleAlert className="warning" /> : <CircleCheck className="success" />}
      <span>{outcome.text}</span>
      {revert && <button className="text-link" disabled={busy} onClick={() => void actions.run("open", () => hosted
        ? view.invoke("pr.show", { repo: target.repo, number: revert })
        : view.invoke("surface.open", { surface: "detail", repo: target.repo, number: revert }))}>Open #{revert}</button>}
      <button className="icon push" aria-label="Dismiss outcome" onClick={() => setOutcome(null)}><X /></button>
    </div>}
    {operation && <MergeOptions {...props} writable={writable && !!grants?.includes(commands[operation])} operation={operation}
      close={() => setOperation(undefined)} done={outcome => record(operation, outcome)} />}
  </section>;
}
