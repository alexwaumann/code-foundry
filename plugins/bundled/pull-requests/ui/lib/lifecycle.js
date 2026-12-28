import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
import { Button, DropdownMenuItem, DropdownMenuItemContent } from "@cf/ui";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, Check, ChevronDown, CircleAlert, CircleCheck, Ellipsis, GitMerge, GitPullRequest, GitPullRequestClosed, GitPullRequestDraft, RotateCcw, X, Zap } from "@cf/icons";
import { useDraft, useView, view } from "@cf/view";
import { ActionMenu } from "./actionMenu.js";
import { Time, useRepositoryPreference } from "./common.js";
import { usePrompt } from "./compose.js";
import { allowedMethods, keepBranchReason, mergeGuard, methodHint, methods, optionalChecks, preferredMethod, readiness, stands } from "./readiness.js";
const labels = {
    merge: "Merge…", auto: "Enable auto-merge…", cancel: "Cancel auto-merge", ready: "Ready for review",
    draft: "Convert to draft", close: "Close pull request", reopen: "Reopen pull request", revert: "Revert…",
};
const commands = {
    merge: "pr.merge", auto: "pr.auto-merge", cancel: "pr.auto-merge", ready: "pr.draft",
    draft: "pr.draft", close: "pr.close", reopen: "pr.close", revert: "pr.revert",
};
/** The switches that turn a command's change back: ready is pr.draft's off, reopen pr.close's. */
const off = { ready: { draft: false }, reopen: { closed: false } };
const mergeLabels = { merge: "Create a merge commit", squash: "Squash and merge", rebase: "Rebase and merge" };
export function Lifecycle(props) {
    const { target, detail, login, writable, actions, now, hosted } = props;
    const snapshot = useView();
    const grants = snapshot?.commands;
    // The method chosen last in this repository, in every pull request of it.
    const [chosen, select] = useRepositoryPreference("method", target.repo, null);
    const allowed = allowedMethods(detail.merging.methods);
    const method = preferredMethod(allowed, chosen);
    const { pullRequest: pr, commit } = detail;
    const status = useMemo(() => readiness(detail, login), [detail, login]);
    const current = useRef({ detail, login, writable, grants });
    useLayoutEffect(() => { current.current = { detail, login, writable, grants }; });
    const prompt = usePrompt(actions, JSON.stringify([target.repo, target.number, login]));
    const [outcome, setOutcome] = useDraft("outcome", null);
    const [menuOpen, setMenuOpen] = useState(false);
    const merged = pr.state === "merged";
    const busy = !!actions.busy;
    const from = pr.head.branch ?? "its branch", into = pr.base.branch ?? "the base branch";
    const Icon = merged ? GitMerge : pr.state === "closed" ? GitPullRequestClosed :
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
                const problem = mergeGuard(detail, latest.detail, key, chosen, answer.checked, latest.writable && login === latest.login && !!latest.grants?.includes(commands[key]), latest.login);
                if (problem || !chosen) {
                    actions.fail(problem || "Select a merge method.");
                    return;
                }
                const args = { ...target, method: chosen, head: commit.sha };
                // This dialog is the confirmation: the app asks nothing more.
                if (auto)
                    void actions.run(key, () => view.invoke("pr.auto-merge", args, { yes: true }), message => record(key, { text: message || "Auto-merge requested" }));
                else
                    void actions.run(key, () => view.invoke("pr.merge", { ...args, deleteBranch: answer.checked }, { yes: true }), (message, data) => {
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
            void actions.run(key, () => key === "cancel" ? view.invoke("pr.auto-merge", { ...target, on: false }) :
                view.invoke(commands[key], { ...target, ...off[key] }), message => record(key, { text: message || "Change requested" }));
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
    // What the last action said, until the pull request is no longer as that left it.
    const told = outcome && stands(outcome, detail) ? outcome : null;
    const revert = told?.revert;
    return _jsxs("header", { className: "review-header wash-" + status.tone, children: [_jsxs("div", { className: "headline", children: [_jsxs("span", { className: "repo text-caption muted", children: [pr.repo, " ", _jsxs("span", { children: ["#", pr.number] })] }), _jsx(ActionMenu, { label: "Pull request actions", icon: _jsx(Ellipsis, {}), open: menuOpen, onOpenChange: setMenuOpen, children: props.menu(status.secondary.map(key => control(key, true)), () => setMenuOpen(false)) })] }), _jsx("h1", { className: "text-heading", tabIndex: -1, children: pr.title || "#" + pr.number }), _jsxs("div", { className: "branches muted text-caption", title: into + " ← " + from, children: [_jsx("span", { children: into }), _jsx(ArrowLeft, {}), _jsx("span", { children: from })] }), _jsxs("div", { className: "headline readiness", "aria-label": "Merge status", children: [_jsxs("div", { className: "status text-heading " + status.tone, children: [_jsx(Icon, {}), status.title] }), merged && detail.mergeCommitSha && _jsx("code", { title: detail.mergeCommitSha, children: detail.mergeCommitSha.slice(0, 7) }), _jsx(Time, { value: merged ? pr.mergedAt : detail.closedAt, now: now, relative: true }), _jsxs("div", { className: "tools push decisions", children: [props.review, status.main && control(status.main)] })] }), told && _jsxs("div", { className: "headline outcome", role: "status", children: [told.pending || told.warning ? _jsx(CircleAlert, { className: "warning" }) : _jsx(CircleCheck, { className: "success" }), _jsx("span", { children: told.text }), revert && _jsxs("button", { className: "text-link", disabled: busy, onClick: () => void actions.run("open", () => hosted
                            ? view.invoke("pr.open", { repo: target.repo, number: revert })
                            : view.invoke("plugin.open", { view: "detail", repo: target.repo, number: revert })), children: ["Open #", revert] }), _jsx("button", { className: "icon push", "aria-label": "Dismiss outcome", onClick: () => setOutcome(null), children: _jsx(X, {}) })] })] });
}
