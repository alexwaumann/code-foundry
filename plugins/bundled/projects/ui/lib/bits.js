import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
import { useEffect, useRef, useState } from "react";
import { Button, Input, Tip, cn } from "@cf/ui";
import { Check, CircleCheck, CircleDashed, Copy, CircleDot, CircleX, Folder, FolderGit2, GitMerge, GitPullRequest, GitPullRequestClosed, GitPullRequestDraft, Layers } from "@cf/icons";
import { copyText } from "@cf/view";
import { checksSummary, formatAge } from "./model.js";
import { openUrl } from "./actions.js";
/** The GitHub mark as a line icon: the package's own, as the page library has no brand icons. */
export function GithubMark(props) {
    return (_jsxs("svg", { xmlns: "http://www.w3.org/2000/svg", viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true, ...props, children: [_jsx("path", { d: "M15 22v-4a4.8 4.8 0 0 0-1-3.5c3 0 6-2 6-5.5.08-1.25-.27-2.48-1-3.5.28-1.15.28-2.35 0-3.5 0 0-1 0-3 1.5-2.64-.5-5.36-.5-8 0C6 2 5 2 5 2c-.3 1.15-.3 2.35 0 3.5A5.403 5.403 0 0 0 4 9c0 3.5 3 5.5 6 5.5-.39.49-.68 1.05-.85 1.65-.17.6-.22 1.23-.15 1.85v4" }), _jsx("path", { d: "M9 18c-4.51 2-5-2-7-2" })] }));
}
/** A project's kind as the app draws it everywhere: the GitHub mark in the info tint, a git folder, a plain folder. */
export function KindIcon({ kind, className }) {
    const cls = cn("size-4 shrink-0", kind === "github" ? "github-mark" : "text-cf-text-muted", className);
    return (_jsx("span", { className: "flex shrink-0", "data-kind": kind, children: kind === "github" ? _jsx(GithubMark, { className: cls }) : kind === "git" ? _jsx(FolderGit2, { className: cls, "aria-hidden": true }) : _jsx(Folder, { className: cls, "aria-hidden": true }) }));
}
export function WorkspaceIcon({ className }) {
    return _jsx(Layers, { className: cn("size-4 shrink-0 text-cf-text-muted", className), "aria-hidden": true });
}
const PILL_TONE = {
    neutral: "bg-cf-control text-cf-text-secondary",
    success: "bg-cf-success-surface text-cf-success-text",
    warning: "bg-cf-warning-surface text-cf-warning-text",
    error: "bg-cf-error-surface text-cf-error-text",
    info: "bg-cf-info-surface text-cf-info-text",
};
/** A small tinted pill: what needs a look, where threads start, a pull request. */
export function Pill({ tone = "neutral", small = false, className, children }) {
    return _jsx("span", { className: cn("pill inline-flex shrink-0 items-center gap-1 rounded-full whitespace-nowrap tabular-nums", small ? "pill-small h-4 px-1.5 text-caption-sm" : "h-5 px-2 text-caption", PILL_TONE[tone], className), children: children });
}
/** Green while a thread works, grey otherwise. */
export function StatusDot({ live }) {
    return _jsx("span", { className: cn("size-1.5 shrink-0 rounded-full", live ? "bg-cf-success" : "bg-cf-border-strong"), "aria-hidden": true });
}
/**
 * A section's title: the heading, its count, a muted "· hint" and something at the right. It never
 * runs out of its pane, as a page scrolls sideways to show what does: the hint gives way first
 * (its basis is 0), then what is at the right (a HeaderButton cuts its label). The heading and the
 * count keep their width.
 */
export function SectionHeader({ label, count, detail, right }) {
    return (_jsxs("div", { className: "mb-2 flex min-h-7 min-w-0 items-center gap-2", children: [_jsx("h2", { className: "shrink-0 text-title", children: label }), count !== undefined && _jsxs("span", { className: "shrink-0 text-caption text-cf-text-muted tabular-nums", children: ["(", count, ")"] }), detail !== undefined && detail !== "" && _jsxs("span", { className: "min-w-0 flex-1 truncate text-caption text-cf-text-muted", children: ["\u00B7 ", detail] }), right !== undefined && _jsx("span", { className: "ml-auto flex min-w-0 items-center justify-end gap-1.5", children: right })] }));
}
/** A button at a SectionHeader's right: its label is cut with an ellipsis when the pane is narrow, and then shows whole in a tooltip. */
export function HeaderButton({ icon, label, variant, className, onClick }) {
    return (_jsx(Tip, { label: label, whenTruncated: true, children: _jsxs(Button, { type: "button", variant: variant, size: "sm", className: cn("min-w-0 shrink", className), onClick: onClick, children: [icon, _jsx("span", { className: "truncate", children: label })] }) }));
}
/** The first thing on a project's or workspace's page: its icon, name, a muted meta line, and its ⋯. */
export function TitleBlock({ icon, name, meta, right }) {
    return (_jsxs("div", { className: "flex min-w-0 items-center gap-3", children: [_jsx("span", { className: "title-icon flex shrink-0", "aria-hidden": true, children: icon }), _jsxs("div", { className: "flex min-w-0 flex-1 flex-col", children: [_jsx("h1", { className: "truncate text-title", children: name }), _jsx("div", { className: "flex min-h-5 min-w-0 items-center gap-1.5 text-caption whitespace-nowrap text-cf-text-muted", children: meta })] }), _jsx("span", { className: "flex shrink-0 items-center", children: right })] }));
}
export const MetaDot = () => _jsx("span", { "aria-hidden": true, children: "\u00B7" });
/** A clock for ages: the time now, again every `every` ms. */
export function useNow(every) {
    const [now, set] = useState(() => Date.now());
    useEffect(() => {
        const id = setInterval(() => set(Date.now()), every);
        return () => clearInterval(id);
    }, [every]);
    return now;
}
/** A table cell's age: "now", "5m", "3w"; ticks every 30 s. */
export function AgeText({ at, className }) {
    const now = useNow(30_000);
    return _jsx("span", { className: cn("text-caption text-cf-text-muted tabular-nums", className), children: at === null ? "" : formatAge(at, now, false) });
}
const TONE_TEXT = { success: "text-cf-success-text", failure: "text-cf-error-text", pending: "text-cf-warning-text", none: "text-cf-text-muted" };
/** The checks' icon and words in their tone ("2/16 failing"); `compact` shows the icon with the words as its tooltip. */
export function ChecksBadge({ checks, compact = false, branch, className }) {
    const { tone, label } = checksSummary(checks);
    const Icon = tone === "success" ? CircleCheck : tone === "failure" ? CircleX : tone === "pending" ? CircleDot : CircleDashed;
    return (_jsx(Tip, { label: compact ? label : null, children: _jsxs("span", { className: cn("inline-flex items-center gap-1 text-body-sm tabular-nums", TONE_TEXT[tone], className), role: compact ? "img" : undefined, "aria-label": compact ? label : undefined, children: [_jsx(Icon, { className: "size-3.5 shrink-0", "aria-hidden": true }), !compact && _jsx("span", { className: "truncate", children: branch ? `${branch} ${label}` : label })] }) }));
}
/** The checks, a button to the first failed one when there is one. */
export function Checks({ url, children }) {
    if (!url)
        return _jsx("span", { className: "flex min-w-0 shrink-0", children: children });
    return (_jsx("button", { type: "button", tabIndex: -1, className: "flex min-w-0 shrink-0 hover:underline", onClick: (e) => { e.stopPropagation(); openUrl(url); }, children: children }));
}
export function PrStateIcon({ state, draft }) {
    const [Icon, tone, label] = state === "merged" ? [GitMerge, "text-cf-highlight-text", "merged"] :
        state === "closed" ? [GitPullRequestClosed, "text-cf-error-text", "closed"] :
            state === "open" && draft ? [GitPullRequestDraft, "text-cf-text-muted", "draft"] :
                state === "open" ? [GitPullRequest, "text-cf-success-text", "open"] : [GitPullRequest, "text-cf-text-muted", "unknown"];
    return _jsx(Icon, { className: cn("size-3.5 shrink-0", tone), "aria-label": label });
}
/** A small icon button for a row's action, named by its tooltip. */
export function RowAction({ label, onClick, children, destructive, testId }) {
    return (_jsx(Tip, { label: label, children: _jsx("button", { type: "button", tabIndex: -1, "aria-label": label, "data-testid": testId, className: cn("row-action flex size-6 shrink-0 items-center justify-center rounded-md text-cf-text-muted hover:bg-cf-control-hover hover:text-cf-text", destructive && "destructive"), onDoubleClick: (e) => e.stopPropagation(), onClick: (e) => {
                e.stopPropagation();
                onClick();
            }, children: children }) }));
}
/**
 * A name edited in place: Enter (or leaving the field) renames, once; Escape keeps the stored
 * name. Until the user types, the field follows the stored name. Keys stay in the field.
 */
export function NameEditor({ name, validate, onRename, onDone, label }) {
    const [draft, setDraft] = useState(null);
    const settled = useRef(false);
    const input = useRef(null);
    const value = draft ?? name;
    const changed = draft !== null && draft.trim() !== name;
    const error = changed ? validate(value) : "";
    const settle = (rename) => {
        if (settled.current)
            return;
        settled.current = true;
        if (rename && changed && !error)
            onRename(value);
        onDone();
    };
    const backToList = () => input.current?.closest("[data-focus-root]")?.focus({ preventScroll: true });
    return (_jsxs("span", { className: "flex min-w-0 items-center gap-2", children: [_jsx(Input, { ref: input, autoFocus: true, value: value, "aria-label": label, "aria-invalid": error ? true : undefined, spellCheck: false, autoComplete: "off", className: "h-6 w-48 px-1.5 text-body font-medium", onFocus: (e) => e.currentTarget.select(), onChange: (e) => setDraft(e.target.value), onClick: (e) => e.stopPropagation(), onDoubleClick: (e) => e.stopPropagation(), onKeyDown: (e) => {
                    e.stopPropagation();
                    if (e.key === "Escape") {
                        e.preventDefault();
                        settle(false);
                        backToList();
                    }
                    else if (e.key === "Enter") {
                        e.preventDefault();
                        if (error)
                            return;
                        settle(true);
                        backToList();
                    }
                }, onBlur: () => settle(!error) }), error && _jsx("span", { className: "truncate text-caption text-cf-error-text", children: error })] }));
}
/** One fact of a Details-like card: label | value | its controls. A cut value shows whole in a tooltip. */
export function DetailRow({ label, icon, value, full, detail, right }) {
    const shown = full ?? value;
    return (_jsxs("div", { className: "detail-row grid min-h-10 items-center gap-4 border-b border-cf-divider px-3 py-1", children: [icon ? (_jsxs("span", { className: "detail-label flex min-w-0 items-center gap-1.5 text-caption text-cf-text-muted", children: [icon, _jsx("span", { className: "truncate", children: label })] })) : (_jsx("span", { className: "truncate text-caption text-cf-text-muted", children: label })), _jsx(Tip, { label: detail ? `${shown} · ${detail}` : shown, whenTruncated: true, children: _jsxs("span", { className: "min-w-0 truncate text-body-sm text-cf-text-secondary", children: [value, detail && _jsxs("span", { className: "text-cf-text-muted", children: [" \u00B7 ", detail] })] }) }), _jsx("span", { className: "flex shrink-0 items-center gap-1", children: right })] }));
}
/** A Details row's text button (View, Edit instructions, Browse marketplace). */
export function DetailButton({ busy, children, onClick }) {
    return (_jsx(Button, { type: "button", variant: "ghost", size: "sm", tabIndex: -1, disabled: busy, className: "h-7 px-2 text-body-sm text-cf-text-secondary hover:text-cf-text", onClick: onClick, children: children }));
}
/** The path's copy button: its icon turns to a check, and its name to "Copied", for a moment. */
export function CopyPath({ path }) {
    const [copied, setCopied] = useState(false);
    useEffect(() => {
        if (!copied)
            return;
        const id = setTimeout(() => setCopied(false), 1500);
        return () => clearTimeout(id);
    }, [copied]);
    const name = copied ? "Copied" : "Copy path";
    return (_jsx(Tip, { label: name, children: _jsx(Button, { type: "button", variant: "ghost", size: "icon-xs", tabIndex: -1, className: "copy-path size-7 shrink-0 text-cf-text-muted hover:text-cf-text", "aria-label": name, onClick: () => void copyText(path).then((ok) => setCopied(ok)), children: copied ? _jsx(Check, { className: "text-cf-success-text", "data-copied": "" }) : _jsx(Copy, {}) }) }));
}
