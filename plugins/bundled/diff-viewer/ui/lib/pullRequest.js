import { jsx as _jsx, jsxs as _jsxs, Fragment as _Fragment } from "react/jsx-runtime";
import { useCallback, useEffect, useMemo, useState } from "react";
import { ChevronDown, Copy, ExternalLink, GitCompare, RefreshCw, TriangleAlert } from "@cf/icons";
import { Button, Popover, PopoverContent, PopoverTrigger, Tip } from "@cf/ui";
import { useDraft, usePullRequestDiff, useResource, useView, view } from "@cf/view";
import { CopyButton, IconButton } from "./buttons.js";
import { Counts, FileList } from "./fileList.js";
import { FileView } from "./fileView.js";
import { Layout, useLook } from "./layout.js";
import { Review } from "./review.js";
import { count, ROW } from "./rows.js";
import { Notice, State } from "./states.js";
import { useAct } from "./useAct.js";
import { useLocation } from "./useLocation.js";
import { useWidthOver } from "./useWindow.js";
/** From this width the files have a column of their own. Narrower they are in the menu alone. */
const BESIDE = 680;
const MENU = 360;
const fields = ["error", "commit.sha", "commit.baseSha", "pullRequest.head.branch", "pullRequest.base.branch", "pullRequest.url"];
/** The keys go through the files as soon as the menu is open. */
function toList(e) {
    e.preventDefault();
    e.target.querySelector("[role=listbox]")?.focus();
}
/** What a pull request changes, one file at a time, from GitHub's patch. */
export function PullRequest({ target, threadId, given }) {
    const { location, go } = useLocation(given);
    const beside = useWidthOver(BESIDE);
    const look = useLook();
    const { act, problem, setProblem } = useAct();
    const [query, setQuery] = useDraft("filter", "");
    const [menu, setMenu] = useState(false);
    // The diff is the commit's, since "diff.get" is of the head that "pr.get" has read in `commit`. Its `pullRequest` can have a newer one already.
    const { data: detail, error: unread } = useResource("pr.get", target, { select: fields });
    const pr = detail?.pullRequest, commit = detail?.commit;
    const { data, error: failed, code, reload } = usePullRequestDiff(commit ? { ...target, headSha: commit.sha, baseSha: commit.baseSha } : null);
    const error = failed ?? (commit ? undefined : unread ?? detail?.error);
    const files = data?.files;
    const totals = useMemo(() => ({ files: files?.length ?? 0, added: files?.reduce((n, { added = 0 }) => n + added, 0) ?? 0, deleted: files?.reduce((n, { deleted = 0 }) => n + deleted, 0) ?? 0 }), [files]);
    const path = location.path ?? files?.[0]?.path;
    const file = files?.find((one) => one.path === path);
    const pick = useCallback((to) => { setMenu(false); go({ path: to.path }); }, [go]);
    useEffect(() => { if (!location.path && file)
        go({ path: file.path }); }, [location.path, file, go]);
    const instance = useView()?.instance;
    // The tab names the file shown: "Diff #12 · parser.go".
    useEffect(() => { if (path)
        view.setTitle?.(`Diff #${target.number} · ${path.slice(path.lastIndexOf("/") + 1)}`, instance); }, [path, target.number, instance]);
    const onGitHub = () => void act(view.invoke("url.open", { url: `${pr?.url ?? `https://github.com/${target.repo}/pull/${target.number}`}/files` }));
    const refresh = () => void act(view.read("pr.get", { ...target, fresh: true }, { select: ["fetchedAt"] })).then(reload);
    const refs = pr?.base.branch && pr.head.branch ? `${pr.base.branch} ← ${pr.head.branch}` : "";
    const list = files && _jsx(FileList, { files: files, current: file?.path, onPick: pick, beside: true, query: query, onQuery: setQuery });
    function body() {
        if (!files)
            return error
                ? _jsx(State, { icon: TriangleAlert, title: "Cannot load the diff", detail: error, children: _jsxs("span", { className: "row", children: [code !== "too-large" && _jsx(Button, { variant: "outline", size: "sm", onClick: refresh, children: "Retry" }), _jsx(Button, { variant: "outline", size: "sm", onClick: onGitHub, children: "Open on GitHub" })] }) })
                : _jsx("p", { className: "loading text-caption", children: "Loading\u2026" });
        if (!path || !files.length)
            return _jsx(State, { icon: GitCompare, title: "No changes", detail: "This pull request changes no files." });
        return _jsxs("div", { className: "columns", children: [beside && list, _jsx("div", { className: "right", children: _jsx(FileView, { file: file, path: path, fullPath: file?.oldPath ? `${path}\nrenamed from ${file.oldPath}` : path, compared: `${target.repo}#${target.number}`, look: look, gone: `${path} is no longer in this pull request's diff.`, quotes: !!threadId, actions: () => _jsxs(_Fragment, { children: [_jsx(CopyButton, { icon: Copy, label: "Copy path", text: path }), _jsx(IconButton, { icon: ExternalLink, label: "Open on GitHub", onClick: onGitHub }), _jsx(IconButton, { icon: RefreshCw, label: "Refresh", onClick: refresh })] }) }, path) })] });
    }
    return _jsxs("main", { children: [_jsxs("div", { className: "bar pr row", children: [_jsx(Tip, { label: refs, whenTruncated: true, align: "start", children: _jsx("span", { className: "refs code text-caption", children: refs }) }), files && files.length > 0 && _jsxs(Popover, { open: menu, onOpenChange: setMenu, children: [_jsx(PopoverTrigger, { asChild: true, children: _jsxs(Button, { variant: "outline", size: "xs", className: "files-menu", "aria-label": `Files: ${files.length}`, children: [_jsxs("span", { className: "counts", children: [count(totals.files, "file"), " ", _jsx(Counts, { ...totals, grouped: true })] }), _jsx(ChevronDown, {})] }) }), _jsx(PopoverContent, { align: "end", className: "menu", style: { height: Math.min(MENU, 44 + files.length * ROW) }, onOpenAutoFocus: toList, children: list })] }), _jsx(Layout, { look: look }), _jsx(Review, { target: target, head: data?.headSha || commit?.sha, onProblem: setProblem })] }), problem && _jsx(Notice, { onDismiss: () => setProblem(""), children: problem }), data?.truncated && _jsxs(Notice, { children: ["The diff is over 4 MiB: showing its first ", count(totals.files, "file"), ". ", _jsx("button", { type: "button", className: "link", onClick: onGitHub, children: "Open on GitHub" })] }), data && error && _jsxs(Notice, { children: ["Could not refresh: ", error] }), body()] });
}
