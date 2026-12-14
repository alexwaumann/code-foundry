import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
import { useMemo, useState } from "react";
import { ArrowLeft, Check, ChevronDown, CircleAlert, CircleCheck, Ellipsis, GitMerge, GitPullRequest, GitPullRequestClosed, GitPullRequestDraft, RotateCcw, X, Zap } from "@cf/icons";
import { useDraft, usePreference, useView, view } from "@cf/view";
import { ActionMenu } from "./actionMenu.js";
import { Time } from "./common.js";
import { Modal } from "./compose.js";
import { allowedMethods, keepBranchReason, mergeGuard, methodHint, methods, preferredMethod, readiness } from "./readiness.js";
const labels = {
    merge: "Merge…", auto: "Enable auto-merge…", cancel: "Cancel auto-merge", ready: "Ready for review",
    draft: "Convert to draft", close: "Close pull request", reopen: "Reopen pull request", revert: "Revert…",
};
const commands = {
    merge: "pr.merge", auto: "pr.auto-merge", cancel: "pr.auto-merge", ready: "pr.ready",
    draft: "pr.draft", close: "pr.close", reopen: "pr.reopen", revert: "pr.revert",
};
const mergeLabels = { merge: "Create a merge commit", squash: "Squash and merge", rebase: "Rebase and merge" };
function MergeOptions(props) {
    const { operation, actions, target, login, detail, writable, close, done } = props;
    // Freeze what the user is reviewing. Never substitute a new SHA into
    // a merge that was prepared against the previous commit.
    const [start] = useState(() => ({ detail, login }));
    const pr = start.detail.pullRequest;
    const allowed = allowedMethods(start.detail.mergeMethodsAllowed);
    const [method, setMethod] = useState(props.initial);
    const auto = operation === "auto";
    const keep = keepBranchReason(start.detail);
    const [remove, setRemove] = useState(!auto && !keep);
    const problem = mergeGuard(start.detail, detail, operation, method, remove, writable && start.login === login, login);
    const busy = !!actions.busy;
    async function submit() {
        if (problem || busy || !method)
            return;
        const args = { ...target, method, headSha: pr.headSha };
        const completed = auto ?
            await actions.run("auto", () => view.invoke("pr.auto-merge", args), message => done({ text: message || "Auto-merge requested" })) :
            await actions.run("merge", () => view.invoke("pr.merge", { ...args, deleteBranch: remove }), (message, data) => {
                const pending = data?.merged === false;
                const kept = remove && data?.merged && !data.branchDeleted;
                done({ text: message || (pending ? "GitHub accepted the merge. Waiting for completion." : "Merge requested"),
                    pending, warning: kept });
            });
        if (completed) {
            close();
        }
    }
    return _jsxs(Modal, { ...props, title: auto ? "Set up auto-merge" : "Merge pull request", children: [_jsxs("div", { className: "merge-target", children: [_jsx("strong", { children: pr.headRef }), " at ", _jsx("code", { title: pr.headSha, children: pr.headSha.slice(0, 7) }), " into ", _jsx("strong", { children: pr.baseRef })] }), _jsx("div", { className: "verdicts", role: "group", "aria-label": "Merge method", children: allowed.map(key => _jsx("button", { className: "control", "aria-pressed": key === method, disabled: busy, onClick: () => {
                        setMethod(key);
                        props.select(key);
                    }, children: methods[key].title }, key)) }), method && _jsx("p", { className: "hint muted", children: methodHint(method, start.detail.commitCount, pr.baseRef) }), auto ? _jsx("p", { className: "merge-note", children: "GitHub will merge when required reviews and checks pass." }) :
                _jsxs("label", { className: "merge-note", children: [_jsx("input", { type: "checkbox", checked: remove, disabled: busy || !!keep, onChange: e => setRemove(e.target.checked) }), _jsxs("span", { children: ["Delete remote branch after merge", _jsx("small", { children: keep || "Deletes origin/" + pr.headRef + ". Local branches and worktrees stay in place." })] })] }), pr.mergeStateStatus === "MERGE_STATE_STATUS_UNSTABLE" && _jsx("p", { className: "alert warning", children: "Some optional checks have failed." }), problem && _jsx("p", { role: "alert", className: "alert warning", children: problem }), _jsxs("footer", { className: "headline", children: [_jsx("button", { "data-focus": true, className: "control push", disabled: busy, onClick: close, children: "Cancel" }), _jsx("button", { className: "control primary", disabled: busy || !!problem, onClick: () => void submit(), children: busy ? "Waiting for host…" : "Continue to confirmation" })] })] });
}
export function Lifecycle(props) {
    const { target, detail, login, writable, actions, now, hosted } = props;
    const snapshot = useView();
    const grants = snapshot?.commands;
    const [local, remember] = usePreference("method", null);
    const shared = snapshot?.controls?.mergeMethod;
    const allowed = allowedMethods(detail.mergeMethodsAllowed);
    const method = preferredMethod(allowed, shared === undefined ? local : shared);
    function select(key) {
        if (shared === undefined)
            remember(key);
        else
            view.selectMergeMethod?.(key);
    }
    const pr = detail.pullRequest;
    const status = useMemo(() => readiness(detail, login), [detail, login]);
    const [operation, setOperation] = useState();
    const [outcome, setOutcome] = useDraft("outcome", null);
    const merged = pr.state === "PULL_REQUEST_STATE_MERGED";
    const busy = !!actions.busy;
    const Icon = merged ? GitMerge : pr.state === "PULL_REQUEST_STATE_CLOSED" ? GitPullRequestClosed :
        pr.draft ? GitPullRequestDraft : GitPullRequest;
    function record(operation, outcome) {
        setOutcome({ ...outcome, operation, fetchedAt: detail.fetchedAt });
    }
    function change(key) {
        if (busy || !writable || !grants?.includes(commands[key]))
            return;
        actions.clear();
        if (key === "merge" || key === "auto") {
            setOperation(key);
        }
        else if (key === "revert") {
            void actions.run(key, () => view.invoke("pr.revert", target), (message, data) => {
                record(key, { text: data ? "Created a revert pull request" : message || "Revert requested", revert: data?.number });
            });
        }
        else {
            void actions.run(key, () => key === "cancel" ? view.invoke("pr.auto-merge", { ...target, off: true }) :
                view.invoke(commands[key], target), message => record(key, { text: message || "Change requested" }));
        }
    }
    function control(key) {
        if (!grants?.includes(commands[key]))
            return null;
        // Wait for a new detail before repeating an accepted write. A
        // successful revert stays available through the new PR link.
        if (key === "revert" && outcome?.revert)
            return null;
        const waiting = outcome?.operation === key && outcome.fetchedAt === detail.fetchedAt;
        const merge = key === "merge";
        const label = merge && method ? mergeLabels[method] : labels[key];
        const button = _jsxs("button", { className: "control" + (key === "close" ? " danger" : merge ? " merge" : ""), disabled: !writable || busy || waiting, title: waiting ? "Refresh to check the current state" : undefined, onClick: e => { if (e.detail < 2)
                change(key); }, children: [merge ? _jsx(GitMerge, {}) : key === "auto" ? _jsx(Zap, {}) : key === "revert" ? _jsx(RotateCcw, {}) : null, actions.busy === key ? "Working…" : label] }, key);
        if (!merge || allowed.length <= 1)
            return button;
        return _jsxs("div", { className: "merge-split", children: [button, _jsx(ActionMenu, { label: "Choose merge method", icon: _jsx(ChevronDown, {}), children: allowed.map(m => _jsxs("button", { "aria-pressed": method === m, disabled: busy, onClick: () => select(m), children: [_jsx(Check, { style: { visibility: method === m ? "visible" : "hidden" } }), mergeLabels[m]] }, m)) })] });
    }
    const revert = outcome?.revert;
    const pending = outcome?.pending && !merged;
    return _jsxs("header", { className: "review-header wash-" + status.tone, children: [_jsxs("div", { className: "headline", children: [_jsxs("span", { className: "repo text-caption muted", children: [pr.repoSlug, " ", _jsxs("span", { children: ["#", pr.number] })] }), _jsxs(ActionMenu, { label: "Pull request actions", icon: _jsx(Ellipsis, {}), children: [props.menu, status.secondary.map(control)] })] }), _jsx("h1", { className: "text-heading", tabIndex: -1, children: pr.title || "#" + pr.number }), _jsxs("div", { className: "branches muted text-caption", title: pr.baseRef + " ← " + pr.headRef, children: [_jsx("span", { children: pr.baseRef }), _jsx(ArrowLeft, {}), _jsx("span", { children: pr.headRef })] }), _jsxs("div", { className: "headline readiness", "aria-label": "Merge status", children: [_jsxs("div", { className: "status text-heading " + status.tone, children: [_jsx(Icon, {}), status.title] }), merged && detail.mergeCommitSha && _jsx("code", { title: detail.mergeCommitSha, children: detail.mergeCommitSha.slice(0, 7) }), _jsx(Time, { value: merged ? pr.mergedAt : detail.closedAt, now: now, relative: true }), _jsxs("div", { className: "tools push decisions", children: [props.review, status.main && control(status.main)] })] }), outcome && !(outcome.pending && merged) && _jsxs("div", { className: "headline outcome", role: "status", children: [pending || outcome.warning ? _jsx(CircleAlert, { className: "warning" }) : _jsx(CircleCheck, { className: "success" }), _jsx("span", { children: outcome.text }), revert && _jsxs("button", { className: "text-link", disabled: busy, onClick: () => void actions.run("open", () => hosted
                            ? view.invoke("pr.show", { repo: target.repo, number: revert })
                            : view.invoke("surface.open", { surface: "detail", repo: target.repo, number: revert })), children: ["Open #", revert] }), _jsx("button", { className: "icon push", "aria-label": "Dismiss outcome", onClick: () => setOutcome(null), children: _jsx(X, {}) })] }), operation && _jsx(MergeOptions, { ...props, initial: method, select: select, writable: writable && !!grants?.includes(commands[operation]), operation: operation, close: () => setOperation(undefined), done: outcome => record(operation, outcome) })] });
}
