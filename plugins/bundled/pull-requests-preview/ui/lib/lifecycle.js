import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
import { Button, DropdownMenuItem, DropdownMenuItemContent } from "@cf/ui";
import { useLayoutEffect, useMemo, useRef } from "react";
import { ArrowLeft, Check, ChevronDown, CircleAlert, CircleCheck, Ellipsis, GitMerge, GitPullRequest, GitPullRequestClosed, GitPullRequestDraft, RotateCcw, X, Zap } from "@cf/icons";
import { useDraft, usePreference, useView, view } from "@cf/view";
import { ActionMenu } from "./actionMenu.js";
import { Time } from "./common.js";
import { usePrompt } from "./compose.js";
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
    const { summary: pr, commit } = detail;
    const status = useMemo(() => readiness(detail, login), [detail, login]);
    const current = useRef({ detail, login, writable, grants });
    useLayoutEffect(() => { current.current = { detail, login, writable, grants }; });
    const prompt = usePrompt(actions, JSON.stringify([target.repo, target.number, login]));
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
            if (!method)
                return;
            const auto = key === "auto";
            const keep = keepBranchReason(detail);
            const note = [auto && "GitHub will merge when required reviews and checks pass.",
                commit.mergeStateStatus === "MERGE_STATE_STATUS_UNSTABLE" && "Some optional checks have failed."].filter(Boolean).join(" ");
            prompt(key, {
                kind: "confirm", title: auto ? "Set up auto-merge" : "Merge pull request",
                subject: target.repo + " #" + target.number, description: pr.headRef + " at " + commit.headSha.slice(0, 7) + " into " + pr.baseRef,
                confirm: "Continue to confirmation", ...(note && { note }),
                choices: allowed.map(m => ({ id: m, label: methods[m].title, tone: "success", hint: methodHint(m, commit.commitCount, pr.baseRef) })),
                ...(!auto && { checkbox: { label: "Delete remote branch after merge", disabled: !!keep,
                        hint: keep || "Deletes origin/" + pr.headRef + ". Local branches and worktrees stay in place." } }),
            }, { choice: method, checked: !auto && !keep }, answer => {
                // Keep the approved head pinned and recheck live authority and branch protection.
                const latest = current.current;
                const chosen = allowed.find(m => m === answer.choice);
                const problem = mergeGuard(detail, latest.detail, key, chosen, answer.checked, latest.writable && login === latest.login && !!latest.grants?.includes(commands[key]), latest.login);
                if (problem || !chosen) {
                    actions.fail(problem || "Select a merge method.");
                    return;
                }
                const args = { ...target, method: chosen, headSha: commit.headSha };
                if (auto)
                    void actions.run(key, () => view.invoke("pr.auto-merge", args), message => record(key, { text: message || "Auto-merge requested" }));
                else
                    void actions.run(key, () => view.invoke("pr.merge", { ...args, deleteBranch: answer.checked }), (message, data) => {
                        const pending = data?.merged === false;
                        record(key, { text: message || (pending ? "GitHub accepted the merge. Waiting for completion." : "Merge requested"),
                            pending, warning: !!(answer.checked && data?.merged && !data.branchDeleted) });
                    });
            });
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
    function control(key, secondary = false) {
        if (!grants?.includes(commands[key]))
            return null;
        // Wait for a new detail before repeating an accepted write. A
        // successful revert stays available through the new PR link.
        if (key === "revert" && outcome?.revert)
            return null;
        const waiting = outcome?.operation === key && outcome.fetchedAt === detail.fetchedAt;
        const merge = key === "merge";
        const label = merge && method ? mergeLabels[method] : labels[key];
        if (secondary)
            return _jsx(DropdownMenuItem, { variant: key === "close" ? "destructive" : "default", disabled: !writable || busy || waiting, onSelect: () => change(key), children: _jsx(DropdownMenuItemContent, { title: label }) }, key);
        const button = _jsxs(Button, { size: "sm", variant: "outline", className: merge ? "merge" : "", disabled: !writable || busy || waiting, title: waiting ? "Refresh to check the current state" : undefined, onClick: e => { if (e.detail < 2)
                change(key); }, children: [merge ? _jsx(GitMerge, {}) : key === "auto" ? _jsx(Zap, {}) : key === "revert" ? _jsx(RotateCcw, {}) : null, actions.busy === key ? "Working…" : label] }, key);
        if (!merge || allowed.length <= 1)
            return button;
        return _jsxs("div", { className: "merge-split", children: [button, _jsx(ActionMenu, { label: "Choose merge method", icon: _jsx(ChevronDown, {}), children: allowed.map(m => _jsxs(DropdownMenuItem, { disabled: busy, onSelect: () => select(m), children: [_jsx(Check, { style: { visibility: method === m ? "visible" : "hidden" } }), mergeLabels[m]] }, m)) })] });
    }
    const revert = outcome?.revert;
    const pending = outcome?.pending && !merged;
    return _jsxs("header", { className: "review-header wash-" + status.tone, children: [_jsxs("div", { className: "headline", children: [_jsxs("span", { className: "repo text-caption muted", children: [pr.repoSlug, " ", _jsxs("span", { children: ["#", pr.number] })] }), _jsx(ActionMenu, { label: "Pull request actions", icon: _jsx(Ellipsis, {}), children: props.menu(status.secondary.map(key => control(key, true))) })] }), _jsx("h1", { className: "text-heading", tabIndex: -1, children: pr.title || "#" + pr.number }), _jsxs("div", { className: "branches muted text-caption", title: pr.baseRef + " ← " + pr.headRef, children: [_jsx("span", { children: pr.baseRef }), _jsx(ArrowLeft, {}), _jsx("span", { children: pr.headRef })] }), _jsxs("div", { className: "headline readiness", "aria-label": "Merge status", children: [_jsxs("div", { className: "status text-heading " + status.tone, children: [_jsx(Icon, {}), status.title] }), merged && detail.mergeCommitSha && _jsx("code", { title: detail.mergeCommitSha, children: detail.mergeCommitSha.slice(0, 7) }), _jsx(Time, { value: merged ? pr.mergedAt : detail.closedAt, now: now, relative: true }), _jsxs("div", { className: "tools push decisions", children: [props.review, status.main && control(status.main)] })] }), outcome && !(outcome.pending && merged) && _jsxs("div", { className: "headline outcome", role: "status", children: [pending || outcome.warning ? _jsx(CircleAlert, { className: "warning" }) : _jsx(CircleCheck, { className: "success" }), _jsx("span", { children: outcome.text }), revert && _jsxs("button", { className: "text-link", disabled: busy, onClick: () => void actions.run("open", () => hosted
                            ? view.invoke("pr.show", { repo: target.repo, number: revert })
                            : view.invoke("surface.open", { surface: "detail", repo: target.repo, number: revert })), children: ["Open #", revert] }), _jsx("button", { className: "icon push", "aria-label": "Dismiss outcome", onClick: () => setOutcome(null), children: _jsx(X, {}) })] })] });
}
