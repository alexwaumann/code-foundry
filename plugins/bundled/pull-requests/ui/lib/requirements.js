import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
import { useState } from "react";
import { ChevronDown, CircleAlert, CircleCheck, CircleDashed, CircleDot, CircleX, ExternalLink, Eye, ShieldAlert } from "@cf/icons";
import { view, useView } from "@cf/view";
import { useWork } from "./data.js";
import { checkSummary, checkTone, readiness, taskButton } from "./readiness.js";
function Runs({ detail, links, fix, seeded }) {
    const [all, expand] = useState(false);
    const { items: checkRuns, more: checkRunsTruncated } = detail.commit.checks;
    const summary = checkSummary(detail);
    const { total, text, failure, waiting, passed } = summary;
    if (!failure && !waiting && !total && !checkRunsTruncated)
        return null;
    const Icon = failure ? CircleX : waiting ? CircleDashed : passed ? CircleCheck : CircleDashed;
    const tone = failure ? "error" : waiting ? "warning" : passed ? "success" : "muted";
    const visible = checkRuns.filter(c => all || checkTone(c) === "pending" || checkTone(c) === "error");
    return _jsxs("section", { className: "requirement", children: [_jsx(Icon, { className: tone }), _jsxs("div", { className: "condition", children: [_jsx("strong", { children: text }), summary.detail && _jsxs("span", { className: "muted", children: [" \u00B7 ", summary.detail] }), visible.map((check, i) => {
                        const outcome = checkTone(check);
                        const skip = outcome === "skipped";
                        const Mark = skip ? CircleDashed : outcome === "pending" ? CircleDot : outcome === "approval" ? ShieldAlert :
                            outcome === "success" ? CircleCheck : CircleX;
                        const label = check.name || check.workflow || check.app || "Check";
                        const result = outcome === "pending" ? check.status : check.conclusion;
                        return _jsxs("div", { className: "check", children: [_jsx(Mark, { className: outcome === "pending" || outcome === "approval" ? "warning" : skip ? "muted" : outcome }), check.url ? _jsxs("button", { className: "check-link", onClick: () => links.external(check.url), children: [label, _jsx(ExternalLink, {})] }) : label, _jsx("span", { className: "push muted", children: outcome === "approval" ? "Needs approval" : (result ?? "").replaceAll("-", " ") })] }, i);
                    }), all && checkRuns.length === 0 && _jsx("div", { className: "muted", children: "Check details unavailable" }), checkRunsTruncated && _jsx("button", { className: "text-link", onClick: links.github, children: "More checks on GitHub" })] }), _jsxs("div", { className: "check-actions", children: [fix && _jsx("button", { className: "control", onClick: fix.run, children: fix.label }), !!total && !seeded && _jsxs("button", { className: "control", "aria-expanded": all, onClick: () => expand(!all), children: [all ? "Show less" : "All " + total + (total === 1 ? " check" : " checks"), " ", _jsx(ChevronDown, {})] })] })] });
}
export function Requirements({ target, detail, login, actions, writable, links, seeded }) {
    const grants = useView()?.commands;
    const rows = readiness(detail, login).rows;
    const approvals = detail.commit.checks.items.filter(c => checkTone(c) === "approval");
    // A task's button waits for where the task goes, as the window's does.
    const work = useWork(target);
    const fix = !seeded && work && rows.some(r => r.task === "checks") && grants?.includes("pr.task") && writable && !actions.busy ?
        { label: taskButton("checks", work), run: () => void actions.runAsked("checks", () => view.invoke("pr.task", { ...target, kind: "checks" }, { ask: true })) } : undefined;
    return _jsxs("div", { className: "requirements", children: [_jsx(Runs, { detail: detail, links: links, fix: fix, seeded: seeded }), rows.filter(row => row.check !== "rollup").map(row => {
                const approval = row.check === "approval";
                const request = row.requested;
                const Mark = request ? Eye : approval ? ShieldAlert : row.tone === "success" ? CircleCheck :
                    row.tone === "error" ? CircleX : row.tone === "warning" ? CircleAlert : CircleDashed;
                const kind = row.task;
                const text = approval ? approvals.length + (approvals.length === 1 ? " workflow" : " workflows") + " waiting for approval" :
                    request ? "Your review is requested" : row.text;
                const note = approval ? "A maintainer has to approve the run before it starts." : request ?
                    (detail.pullRequest.author?.login || "The author") + " asked for your review" : row.detail;
                return _jsxs("section", { className: "requirement", children: [_jsx(Mark, { className: row.tone }), _jsxs("div", { className: "condition", children: [_jsx("strong", { children: text }), note && _jsx("p", { className: "muted", children: note })] }), !seeded && row.link && grants?.includes("url.open") && _jsxs("button", { className: "control", disabled: !!actions.busy, onClick: () => links.external(row.link), children: ["Approve on GitHub ", _jsx(ExternalLink, {})] }), !seeded && kind && work && grants?.includes("pr.task") && _jsx("button", { className: "control", disabled: !!actions.busy || !writable, onClick: () => void actions.runAsked(kind, () => view.invoke("pr.task", { ...target, kind }, { ask: true })), children: taskButton(kind, work) })] }, row.text);
            })] });
}
