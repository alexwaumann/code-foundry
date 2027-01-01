import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
import { Button, DropdownMenuItem, DropdownMenuItemContent } from "@cf/ui";
import { useMemo, useState } from "react";
import { ArrowLeft, CircleAlert, CircleCheck, Ellipsis, GitMerge, GitPullRequest, GitPullRequestClosed, GitPullRequestDraft, RotateCcw, X, Zap } from "@cf/icons";
import { useDraft, useView, view } from "@cf/view";
import { ActionMenu } from "./actionMenu.js";
import { offer, Time } from "./common.js";
import { askEnded } from "./feedback.js";
import { readiness, stands } from "./readiness.js";
const labels = {
    merge: "Merge…", auto: "Merge when ready…", cancel: "Cancel auto-merge", ready: "Ready for review",
    draft: "Convert to draft", close: "Close pull request", reopen: "Reopen pull request", revert: "Revert",
};
const commands = {
    merge: "pr.merge", auto: "pr.merge", cancel: "pr.auto-merge", ready: "pr.draft",
    draft: "pr.draft", close: "pr.close", reopen: "pr.close", revert: "pr.revert",
};
/** The switches that turn a command's change back: ready is pr.draft's off, reopen pr.close's. */
const off = { ready: { draft: false }, reopen: { closed: false } };
export function Lifecycle(props) {
    const { target, detail, login, writable, actions, now, hosted } = props;
    const snapshot = useView();
    const grants = snapshot?.commands;
    const { pullRequest: pr, commit } = detail;
    const status = useMemo(() => readiness(detail, login), [detail, login]);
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
    // Close and Revert answer their own question (the page's yes, InvokeOptions.yes): each is a clear
    // step of its own, taken back from the toast that says it. Its Reopen and Open act on the press.
    const open = (number) => void actions.run("open", () => hosted
        ? view.invoke("pr.open", { repo: target.repo, number })
        : view.invoke("plugin.open", { view: "detail", repo: target.repo, number }));
    const reopen = () => void actions.run("reopen", () => view.invoke("pr.close", { ...target, closed: false }), message => record("reopen", { text: message || "Change requested" }));
    function change(key) {
        if (busy || !writable || !grants?.includes(commands[key]))
            return;
        if (key === "merge" || key === "auto") {
            // The app's merge dialog asks how, and whether the branch goes, of the commit shown here; it
            // merges now or when ready, as the pull request allows by then. Its run is the answer.
            void actions.run(key, () => view.invoke("pr.merge", { ...target, head: commit.sha }, { ask: true }), (message, data) => {
                // The merge dialog's toast says it, with Turn off.
                if (data?.autoMerge)
                    return record("auto", { text: message || "Auto-merge requested", toasted: true });
                const pending = data?.merged === false;
                record("merge", { text: message || (pending ? "GitHub accepted the merge. Waiting for completion." : "Merge requested"), pending });
            }, askEnded);
        }
        else if (key === "revert") {
            void actions.run(key, () => view.invoke("pr.revert", target, { yes: true }), (message, data) => {
                record(key, { text: data ? "Created a revert pull request" : message || "Revert requested", revert: data?.number });
                const opened = data?.number;
                if (opened)
                    void offer("Opened #" + opened + ", which reverts #" + pr.number, "Open").then(pressed => { if (pressed)
                        open(opened); });
            });
        }
        else if (key === "close") {
            void actions.run(key, () => view.invoke("pr.close", target, { yes: true }), message => {
                record(key, { text: message || "Change requested", toasted: true });
                void offer("Closed #" + pr.number, "Reopen").then(pressed => { if (pressed)
                    reopen(); });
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
        const label = labels[key];
        if (secondary)
            return _jsx(DropdownMenuItem, { variant: key === "close" ? "destructive" : "default", disabled: !writable || busy || waiting, onSelect: () => change(key), children: _jsx(DropdownMenuItemContent, { title: label }) }, key);
        // Merge… is the header's main button, in the theme's primary colour as in the merge dialog it
        // opens, unless Review is: one filled button at a time.
        return _jsxs(Button, { size: "sm", variant: merge && !props.reviewAsked ? "default" : "outline", disabled: !writable || busy || waiting, title: waiting ? "Refresh to check the current state" : undefined, onClick: e => { if (e.detail < 2)
                change(key); }, children: [merge ? _jsx(GitMerge, {}) : key === "auto" ? _jsx(Zap, {}) : key === "revert" ? _jsx(RotateCcw, {}) : null, actions.busy === key ? "Working…" : label] }, key);
    }
    // What the last action said, until the pull request is no longer as that left it.
    const told = outcome && !outcome.toasted && stands(outcome, detail) ? outcome : null;
    const revert = told?.revert;
    return _jsxs("header", { className: "review-header wash-" + status.tone, children: [_jsxs("div", { className: "headline", children: [_jsxs("span", { className: "repo text-caption muted", children: [pr.repo, " ", _jsxs("span", { children: ["#", pr.number] })] }), _jsx(ActionMenu, { label: "Pull request actions", icon: _jsx(Ellipsis, {}), open: menuOpen, onOpenChange: setMenuOpen, onClosed: props.menuClosed, children: props.menu(status.secondary.map(key => control(key, true)), () => setMenuOpen(false)) })] }), _jsx("h1", { className: "text-heading", tabIndex: -1, children: pr.title || "#" + pr.number }), _jsxs("div", { className: "branches muted text-caption", title: into + " ← " + from, children: [_jsx("span", { children: into }), _jsx(ArrowLeft, {}), _jsx("span", { children: from })] }), _jsxs("div", { className: "headline readiness", "aria-label": "Merge status", children: [_jsxs("div", { className: "status text-heading " + status.tone, children: [_jsx(Icon, {}), status.title] }), merged && detail.mergeCommitSha && _jsx("code", { title: detail.mergeCommitSha, children: detail.mergeCommitSha.slice(0, 7) }), _jsx(Time, { value: merged ? pr.mergedAt : detail.closedAt, now: now, relative: true }), _jsxs("div", { className: "tools push decisions", children: [props.review, status.main && control(status.main)] })] }), told && _jsxs("div", { className: "headline outcome", role: "status", children: [told.pending || told.warning ? _jsx(CircleAlert, { className: "warning" }) : _jsx(CircleCheck, { className: "success" }), _jsx("span", { children: told.text }), revert && _jsxs("button", { className: "text-link", disabled: busy, onClick: () => open(revert), children: ["Open #", revert] }), _jsx("button", { className: "icon push", "aria-label": "Dismiss outcome", onClick: () => setOutcome(null), children: _jsx(X, {}) })] })] });
}
