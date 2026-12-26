import { jsxs as _jsxs, jsx as _jsx, Fragment as _Fragment } from "react/jsx-runtime";
import { Ban, Check, CircleCheck, CircleDashed, CircleDot, CircleX, Clock, Eye, GitCompareArrows, GitPullRequest, GitPullRequestDraft, MessageCircle, RotateCw, TriangleAlert, UserX } from "@cf/icons";
import { Changes, PullIcon, Time } from "./common.js";
import { checksBadge, reasonText } from "./columns.js";
import { key, sections, statusLabel } from "./model.js";
export const headings = { ...sections, authored: "Your open pull requests", projects: "Everything else open in your projects", merged: "Merged in the last 7 days" };
export function TableHeading({ section, count, subtitle, layout }) {
    const caption = section === "projects" ? "not yours, not waiting on you · updated in the last month" :
        section === "reviewed" || section === "merged" ? subtitle : "";
    return _jsxs(_Fragment, { children: [_jsxs("h2", { className: "section text-heading", children: [headings[section], " ", _jsxs("span", { children: ["(", count, ")"] }), caption && _jsx("span", { children: caption })] }), _jsx("div", { className: "queue-head text-overline", style: layout.style, "aria-hidden": "true", children: layout.names.map(n => _jsx("span", { className: n === "Age" || n === "Diff" || n === "Merged" ? "right" : "", children: n }, n)) })] });
}
function Status({ status: { label, tone } }) {
    const Icon = label === "Conflicts" ? GitCompareArrows : label === "Checks failing" ? CircleX :
        label === "Changes requested" ? TriangleAlert : label === "Behind base" ? Clock : label === "Blocked" ? Ban :
            label === "Draft" ? GitPullRequestDraft : label.startsWith("Awaiting") ? Eye : label === "No reviewers" ? UserX :
                label === "Checks running" ? CircleDot : tone === "success" ? CircleCheck : GitPullRequest;
    return _jsxs("span", { className: "pill text-caption " + (label === "Checks running" ? "muted" : tone), children: [_jsx(Icon, {}), _jsx("span", { children: statusLabel(label) })] });
}
function Reason({ reason }) {
    const text = reasonText(reason);
    if (reason === "New commits" || reason === "Dismissed")
        return _jsxs("span", { className: "warning", children: [_jsx(RotateCw, {}), text] });
    if (reason === "Approved")
        return _jsxs("span", { className: "success", children: [_jsx(Check, {}), text] });
    if (reason === "Changes requested")
        return _jsxs("span", { className: "error", children: [_jsx(TriangleAlert, {}), text] });
    if (reason === "Commented")
        return _jsxs("span", { className: "muted", children: [_jsx(MessageCircle, {}), text] });
    return _jsxs("span", { children: [_jsx(Eye, {}), text] });
}
export function Cells({ layout, row, viewer, now }) {
    const { pr, reason, status } = row;
    const checks = checksBadge(pr.checks);
    const Badge = checks.tone === "error" ? CircleX : checks.tone === "warning" ? CircleDot : checks.tone === "success" ? CircleCheck : CircleDashed;
    const cells = {
        Repository: _jsx("span", { title: pr.repo, className: "muted", children: pr.repo.split("/").at(-1) }),
        "#": _jsxs("span", { className: "muted num", children: [_jsx(PullIcon, { pr: pr }), "#", pr.number] }),
        Author: _jsx("span", { className: "muted", children: viewer && pr.author?.login.toLowerCase() === viewer.toLowerCase() ? "you" : pr.author?.login || "ghost" }),
        Title: _jsxs("span", { className: "row-title", title: pr.title, children: [pr.draft && _jsx("small", { children: "DRAFT" }), pr.title || key(pr)] }),
        Why: _jsx(Reason, { reason: reason }),
        "Your review": _jsx(Reason, { reason: reason }),
        Status: _jsx(Status, { status: status }),
        Checks: _jsxs("span", { className: checks.tone, children: [_jsx(Badge, {}), checks.text] }),
        Comments: _jsx("span", { className: "muted", children: !pr.partial && _jsxs(_Fragment, { children: [_jsx(MessageCircle, {}), pr.commentCount + pr.reviewCount] }) }),
        Diff: pr.partial ? null : _jsx(Changes, { pr: pr }),
        Age: _jsx(Time, { now: now, value: pr.updatedAt }),
        Merged: _jsx(Time, { now: now, value: pr.mergedAt || pr.updatedAt }),
    };
    return layout.names.map(n => _jsx("span", { className: "cell " + (n === "Title" || n === "Repository" || n === "Author" || n === "#" ? "" : "text-body-sm"), children: cells[n] }, n));
}
