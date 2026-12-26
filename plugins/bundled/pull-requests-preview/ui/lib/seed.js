import { jsx as _jsx, jsxs as _jsxs, Fragment as _Fragment } from "react/jsx-runtime";
/** What the pull request tab shows before its detail: the app's row of it, or bars where it will be. */
import { SegmentedTabs, Skeleton } from "@cf/ui";
import { ArrowLeft, Ellipsis, GitMerge, GitPullRequestClosed } from "@cf/icons";
/** Bars of the header, the status and the text, so that nothing jumps when the detail comes. */
export function Loading() {
    return _jsxs("div", { className: "loading-detail", role: "status", "aria-busy": "true", "aria-label": "Loading pull request", children: [_jsx(Skeleton, { style: { height: 14, width: "50%" } }), _jsx(Skeleton, { style: { height: 20, width: "83%" } }), _jsx(Skeleton, { style: { height: 14, width: "33%" } }), _jsx(Skeleton, { style: { height: 12, width: "67%" } }), _jsx(Skeleton, { style: { height: 28, width: 192, marginTop: 16 } }), _jsx(Text, {})] });
}
function Text() {
    return _jsxs(_Fragment, { children: [_jsx(Skeleton, { style: { height: 12 } }), _jsx(Skeleton, { style: { height: 12, width: "92%" } }), _jsx(Skeleton, { style: { height: 12, width: "80%" } })] });
}
/**
 * The row the app already has (its lists, or the last read), drawn as the header will be: the
 * actions and the verdict of an open pull request need the detail, so they are not there yet.
 */
export function Seeded({ pr, failed, tabs, requirements, diff }) {
    const from = pr.head.branch ?? "its branch", into = pr.base.branch ?? "the base branch";
    const ended = pr.state === "merged" ? { tone: "merged", title: "Merged into " + into, Icon: GitMerge } :
        pr.state === "closed" ? { tone: "muted", title: "Closed without merging", Icon: GitPullRequestClosed } : undefined;
    return _jsxs(_Fragment, { children: [_jsxs("header", { className: "review-header wash-" + (ended?.tone ?? ""), children: [_jsxs("div", { className: "headline", children: [_jsxs("span", { className: "repo text-caption muted", children: [pr.repo, " ", _jsxs("span", { children: ["#", pr.number] })] }), _jsx("span", { className: "menu-pending", "aria-hidden": "true", children: _jsx(Ellipsis, {}) })] }), _jsx("h1", { className: "text-heading", tabIndex: -1, children: pr.title || "#" + pr.number }), _jsxs("div", { className: "branches muted text-caption", title: into + " ← " + from, children: [_jsx("span", { children: into }), _jsx(ArrowLeft, {}), _jsx("span", { children: from })] }), ended ? _jsx("div", { className: "headline readiness", "aria-label": "Merge status", children: _jsxs("div", { className: "status text-heading " + ended.tone, children: [_jsx(ended.Icon, {}), ended.title] }) }) : _jsxs("div", { className: "headline readiness", "aria-hidden": "true", children: [_jsx(Skeleton, { style: { height: 24, width: 160 } }), _jsxs("div", { className: "tools push decisions", children: [_jsx(Skeleton, { style: { height: 28, width: 80 } }), _jsx(Skeleton, { style: { height: 28, width: 128 } })] })] })] }), failed && _jsxs("p", { className: "alert warning", role: "alert", children: ["Couldn\u2019t load the rest of this pull request: ", failed] }), _jsxs("div", { className: "detail-nav", children: [_jsx(SegmentedTabs, { ...tabs }), diff] }), tabs.value === "overview" && _jsx("div", { className: "seed-requirements", children: requirements }), !failed && _jsxs("div", { className: "loading-detail", role: "status", "aria-busy": "true", "aria-label": "Loading pull request", children: [_jsx(Text, {}), _jsx(Skeleton, { style: { height: 12, width: "33%", marginTop: 12 } }), _jsx(Skeleton, { style: { height: 12 } }), _jsx(Skeleton, { style: { height: 12, width: "67%" } })] })] });
}
