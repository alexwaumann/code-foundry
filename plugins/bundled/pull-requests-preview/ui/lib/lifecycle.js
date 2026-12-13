import { jsx as _jsx, jsxs as _jsxs, Fragment as _Fragment } from "react/jsx-runtime";
import { useMemo, useState } from "react";
import { ChevronDown, CircleAlert, CircleCheck, CircleDashed, CircleX, GitMerge, RotateCcw, X, Zap } from "@cf/icons";
import { useDraft, usePreference, useView, view } from "@cf/view";
import { Time } from "./common.js";
import { Modal } from "./compose.js";
import { allowedMethods, keepBranchReason, mergeGuard, methodHint, methods, preferredMethod, readiness, taskLabels } from "./readiness.js";
const labels = {
    merge: "Merge…", auto: "Enable auto-merge…", cancel: "Cancel auto-merge", ready: "Ready for review",
    draft: "Convert to draft", close: "Close pull request", reopen: "Reopen pull request", revert: "Revert…",
};
const commands = {
    merge: "pr.merge", auto: "pr.auto-merge", cancel: "pr.auto-merge", ready: "pr.ready",
    draft: "pr.draft", close: "pr.close", reopen: "pr.reopen", revert: "pr.revert",
};
function MergeOptions(props) {
    const { operation, actions, target, login, detail, writable, close, done } = props;
    // Freeze what the user is reviewing. Never substitute a new SHA into
    // a merge that was prepared against the previous commit.
    const [start] = useState(() => ({ detail, login }));
    const pr = start.detail.pullRequest;
    const allowed = allowedMethods(start.detail.mergeMethodsAllowed);
    const [local, remember] = usePreference("method", null);
    const shared = useView()?.controls?.mergeMethod;
    const preferred = shared === undefined ? local : shared;
    const [method, setMethod] = useState(() => preferredMethod(allowed, preferred));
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
            if (shared === undefined)
                remember(method);
            close();
        }
    }
    return _jsxs(Modal, { ...props, title: auto ? "Set up auto-merge" : "Merge pull request", children: [_jsxs("div", { className: "merge-target", children: [_jsx("strong", { children: pr.headRef }), " at ", _jsx("code", { title: pr.headSha, children: pr.headSha.slice(0, 7) }), " into ", _jsx("strong", { children: pr.baseRef })] }), _jsx("div", { className: "verdicts", role: "group", "aria-label": "Merge method", children: allowed.map(key => _jsx("button", { className: "control", "aria-pressed": key === method, disabled: busy, onClick: () => {
                        setMethod(key);
                        if (shared === undefined)
                            remember(key);
                        else
                            view.selectMergeMethod?.(key);
                    }, children: methods[key].title }, key)) }), method && _jsx("p", { className: "hint muted", children: methodHint(method, start.detail.commitCount, pr.baseRef) }), auto ? _jsx("p", { className: "merge-note", children: "GitHub will merge when required reviews and checks pass." }) :
                _jsxs("label", { className: "merge-note", children: [_jsx("input", { type: "checkbox", checked: remove, disabled: busy || !!keep, onChange: e => setRemove(e.target.checked) }), _jsxs("span", { children: ["Delete remote branch after merge", _jsx("small", { children: keep || "Deletes origin/" + pr.headRef + ". Local branches and worktrees stay in place." })] })] }), pr.mergeStateStatus === "MERGE_STATE_STATUS_UNSTABLE" && _jsx("p", { className: "alert warning", children: "Some optional checks have failed." }), problem && _jsx("p", { role: "alert", className: "alert warning", children: problem }), _jsxs("footer", { className: "headline", children: [_jsx("button", { "data-focus": true, className: "control push", disabled: busy, onClick: close, children: "Cancel" }), _jsx("button", { className: "control primary", disabled: busy || !!problem, onClick: () => void submit(), children: busy ? "Waiting for host…" : "Continue to confirmation" })] })] });
}
export function Lifecycle(props) {
    const { target, detail, login, writable, actions, now, hosted } = props;
    const grants = useView()?.commands;
    const pr = detail.pullRequest;
    const status = useMemo(() => readiness(detail, login), [detail, login]);
    const [operation, setOperation] = useState();
    const [outcome, setOutcome] = useDraft("outcome", null);
    const [expanded, setExpanded] = useDraft("requirements", null);
    const merged = pr.state === "PULL_REQUEST_STATE_MERGED";
    const show = expanded ?? status.rows.some(r => r.tone === "error" || r.tone === "warning");
    const busy = !!actions.busy;
    const Icon = merged ? GitMerge : status.tone === "success" ? CircleCheck : status.tone === "error" ? CircleX :
        status.tone === "warning" ? CircleAlert : detail.autoMergeEnabled ? Zap : CircleDashed;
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
        return _jsxs("button", { className: "control" + (key === "close" ? " danger" : ""), disabled: !writable || busy || waiting, title: waiting ? "Refresh to check the current state" : undefined, onClick: e => { if (e.detail < 2)
                change(key); }, children: [key === "merge" ? _jsx(GitMerge, {}) : key === "auto" ? _jsx(Zap, {}) : key === "revert" ? _jsx(RotateCcw, {}) : null, actions.busy === key ? "Working…" : labels[key]] }, key);
    }
    const title = _jsxs(_Fragment, { children: [_jsx(Icon, { className: status.tone }), _jsx("strong", { children: status.title })] });
    const more = status.rows.length > 0 || status.secondary.length > 0;
    const revert = outcome?.revert;
    const pending = outcome?.pending && !merged;
    return _jsxs("section", { className: "readiness", "aria-label": "Merge status", children: [_jsxs("div", { className: "headline", children: [more ? _jsxs("button", { className: "disclosure", "aria-expanded": show, title: "Merge requirements and actions", onClick: () => setExpanded(!show), children: [title, _jsx(ChevronDown, { className: "muted" })] }) : _jsx("div", { className: "disclosure", children: title }), merged && detail.mergeCommitSha && _jsx("code", { title: detail.mergeCommitSha, children: detail.mergeCommitSha.slice(0, 7) }), _jsx(Time, { value: merged ? pr.mergedAt : detail.closedAt, now: now }), status.main && _jsx("div", { className: "push", children: control(status.main) })] }), more && show && _jsxs("div", { className: "requirements", children: [status.rows.map(row => {
                        const Mark = row.tone === "success" ? CircleCheck : row.tone === "error" ? CircleX :
                            row.tone === "warning" ? CircleAlert : CircleDashed;
                        const kind = row.task;
                        return _jsxs("div", { className: "requirement", children: [_jsx(Mark, { className: row.tone }), _jsxs("span", { children: [row.text, row.detail && _jsxs("span", { className: "muted", children: [" \u00B7 ", row.detail] })] }), row.link && grants?.includes("pr.link.open") && _jsx("button", { className: "text-link push", disabled: busy, onClick: () => void actions.run("link", () => view.invoke("pr.link.open", { ...target, url: row.link })), children: "Open workflow" }), kind && grants?.includes("pr.thread.task") && _jsxs("button", { className: "text-link push", disabled: busy || !writable, onClick: () => void actions.run(kind, () => view.invoke("pr.thread.task", { ...target, kind })), children: [taskLabels[kind], " in thread\u2026"] })] }, row.text);
                    }), !!status.secondary.length && _jsx("div", { className: "tools", children: status.secondary.map(control) })] }), outcome && !(outcome.pending && merged) && _jsxs("div", { className: "headline outcome", role: "status", children: [pending || outcome.warning ? _jsx(CircleAlert, { className: "warning" }) : _jsx(CircleCheck, { className: "success" }), _jsx("span", { children: outcome.text }), revert && _jsxs("button", { className: "text-link", disabled: busy, onClick: () => void actions.run("open", () => hosted
                            ? view.invoke("pr.show", { repo: target.repo, number: revert })
                            : view.invoke("surface.open", { surface: "detail", repo: target.repo, number: revert })), children: ["Open #", revert] }), _jsx("button", { className: "icon push", "aria-label": "Dismiss outcome", onClick: () => setOutcome(null), children: _jsx(X, {}) })] }), operation && _jsx(MergeOptions, { ...props, writable: writable && !!grants?.includes(commands[operation]), operation: operation, close: () => setOperation(undefined), done: outcome => record(operation, outcome) })] });
}
