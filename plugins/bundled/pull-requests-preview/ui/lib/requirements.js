import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
import { useState } from "react";
import { ChevronDown, CircleAlert, CircleCheck, CircleDashed, CircleDot, CircleX, ExternalLink, Eye, ShieldAlert } from "@cf/icons";
import { view, useView } from "@cf/view";
import { checkSummary, checkTone, readiness, taskLabels } from "./readiness.js";
function Runs({ detail, links, fix }) {
    const [all, expand] = useState(false);
    const { checkRuns, checkRunsTruncated } = detail.commit;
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
                        const result = outcome === "pending" ? check.status.replace("CHECK_STATUS_", "") : check.conclusion.replace("CHECK_CONCLUSION_", "");
                        return _jsxs("div", { className: "check", children: [_jsx(Mark, { className: outcome === "pending" || outcome === "approval" ? "warning" : skip ? "muted" : outcome }), check.url ? _jsxs("button", { className: "check-link", onClick: () => links.external(check.url), children: [label, _jsx(ExternalLink, {})] }) : label, _jsx("span", { className: "push muted", children: outcome === "approval" ? "Needs approval" : result.toLowerCase().replaceAll("_", " ") })] }, i);
                    }), all && checkRuns.length === 0 && _jsx("div", { className: "muted", children: "Check details unavailable" }), checkRunsTruncated && _jsx("button", { className: "text-link", onClick: links.github, children: "More checks on GitHub" })] }), _jsxs("div", { className: "check-actions", children: [fix && _jsx("button", { className: "control", onClick: fix, children: "Fix in new thread" }), !!total && _jsxs("button", { className: "control", "aria-expanded": all, onClick: () => expand(!all), children: [all ? "Show less" : "All " + total + (total === 1 ? " check" : " checks"), " ", _jsx(ChevronDown, {})] })] })] });
}
export function Requirements({ target, detail, login, actions, writable, links }) {
    const grants = useView()?.commands;
    const rows = readiness(detail, login).rows;
    const approvals = detail.commit.checkRuns.filter(c => checkTone(c) === "approval");
    const fix = rows.some(r => r.task === "checks") && grants?.includes("pr.thread.task") && writable && !actions.busy;
    return _jsxs("div", { className: "requirements", children: [_jsx(Runs, { detail: detail, links: links, fix: fix ? () => void actions.run("checks", () => view.invoke("pr.thread.task", { ...target, kind: "checks" })) : undefined }), rows.filter(row => row.check !== "rollup").map(row => {
                const approval = row.check === "approval";
                const request = row.requested;
                const Mark = request ? Eye : approval ? ShieldAlert : row.tone === "success" ? CircleCheck :
                    row.tone === "error" ? CircleX : row.tone === "warning" ? CircleAlert : CircleDashed;
                const kind = row.task;
                const text = approval ? approvals.length + (approvals.length === 1 ? " workflow" : " workflows") + " waiting for approval" :
                    request ? "Your review is requested" : row.text;
                const note = approval ? "A maintainer has to approve the run before it starts." : request ?
                    (detail.summary.author || "The author") + " asked for your review" : row.detail;
                return _jsxs("section", { className: "requirement", children: [_jsx(Mark, { className: row.tone }), _jsxs("div", { className: "condition", children: [_jsx("strong", { children: text }), note && _jsx("p", { className: "muted", children: note })] }), row.link && grants?.includes("pr.link.open") && _jsxs("button", { className: "control", disabled: !!actions.busy, onClick: () => links.external(row.link), children: ["Approve on GitHub ", _jsx(ExternalLink, {})] }), kind && grants?.includes("pr.thread.task") && _jsxs("button", { className: "control", disabled: !!actions.busy || !writable, onClick: () => void actions.run(kind, () => view.invoke("pr.thread.task", { ...target, kind })), children: [taskLabels[kind], " in new thread"] })] }, row.text);
            })] });
}
