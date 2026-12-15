import { jsx as _jsx, Fragment as _Fragment, jsxs as _jsxs } from "react/jsx-runtime";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Copy, FileText, FolderOpen, GitCompare, RefreshCw, SquareArrowOutUpRight, TriangleAlert } from "@cf/icons";
import { Button } from "@cf/ui";
import { useComparison, useDraft, usePreference, useResource, view } from "@cf/view";
import { CopyButton, IconButton } from "./buttons.js";
import { CommitBand, CommitList, commitsHeight, useCommits } from "./commits.js";
import { CompareBar } from "./compareBar.js";
import { FileList } from "./fileList.js";
import { FileView } from "./fileView.js";
import { useLook } from "./layout.js";
import { count, inOrder } from "./rows.js";
import { commitSides, sideName, visitAt, visitTo } from "./sides.js";
import { Notice, State } from "./states.js";
import { open, useAct } from "./useAct.js";
import { useLocation } from "./useLocation.js";
import { useHeight, useWidthOver } from "./useWindow.js";
/** From this width the list has room beside a diff that can be read. */
const BESIDE = 620;
const none = [];
const at = ({ path, oldPath }) => ({ path, ...(oldPath && { oldPath }) });
/** What the list leaves out. */
function notesOf({ skippedNames, refusedFiles }) {
    return [
        ...(refusedFiles ? [`${count(refusedFiles, "private file")} not shown`] : []),
        ...(skippedNames ? [`${count(skippedNames, "more file")} not listed: ${skippedNames === 1 ? "its name is" : "their names are"} not UTF-8`] : []),
    ];
}
/** Two sides of a checkout, one file at a time. */
export function Checkout({ model, given }) {
    const { projectId, worktreePath: worktree } = model;
    const { location, go } = useLocation(given);
    const { base, head, paths, hide = [] } = location;
    const beside = useWidthOver(BESIDE);
    const height = useHeight();
    const look = useLook();
    const { act, problem } = useAct();
    const [query, setQuery] = useDraft("filter", "");
    const [folded, setFolded] = usePreference("folded", null);
    const [commitsOpen, setCommitsOpen] = usePreference("commits", false);
    const [lastVisit, setVisit] = usePreference("visit", null);
    const visit = visitAt(lastVisit, location);
    const target = { projectId, worktree, base, head, ...(paths && { paths }) };
    const { data, error, reload } = useComparison(target);
    // On the way to and from a commit the last list stays until the next is there, and with it the reader's place.
    const [last, setLast] = useState();
    if (data && data !== last?.data)
        setLast({ data, visit: !!visit });
    const listed = data ?? (!error && (visit || last?.visit) ? last?.data : undefined);
    const listedFiles = useMemo(() => inOrder(listed?.files ?? none), [listed]);
    const files = data ? listedFiles : none;
    const path = location.path ?? files[0]?.path;
    const found = files.find((file) => file.path === path);
    // A tab that lists only some paths can still be opened at another file.
    const other = useComparison(path && data && !data.more && !found && paths ? { ...target, paths: [path] } : null);
    const file = found ?? other.data?.files.find((one) => one.path === path);
    const pick = useCallback((to) => go(at(to)), [go]);
    // The first file shown is the tab's from here on, or the next one to sort above it takes over.
    useEffect(() => { if (!location.path && found)
        go(at(found)); }, [location.path, found, go]);
    const checkouts = useResource("git.worktrees", { projectId });
    const checkout = checkouts.data?.worktrees.find((one) => one.path === worktree);
    const branch = checkout?.status?.base;
    const named = [data?.base, data?.head].find((side) => side?.kind === "merge-base")?.ref ?? branch?.name;
    const mergeBase = named ?? (checkouts.data || error ? "HEAD" : "…");
    const names = { base: sideName(base, mergeBase), head: sideName(head, mergeBase), mergeBase };
    const compared = `${names.head} against ${names.base}`;
    const same = `${names.head} and ${names.base} are the same here.`;
    // A thread that took something away fixed what the tab shows, and a commit would change that.
    const hasCommits = !hide.length && !paths;
    const of = visit?.back ?? location;
    // What moves the list: the commit that is checked out, the base branch, and a branch or a tag that is a side.
    const stamp = checkouts.data || checkouts.error ? JSON.stringify([checkout?.head, branch, !visit && [data?.base, data?.head].map((side) => side?.kind === "ref" && side.commit)]) : null;
    const { log, reload: readLog } = useCommits(hasCommits ? { projectId, worktree, base: of.base, head: of.head } : null, stamp);
    const commits = log?.commits ?? [];
    const pickCommit = useCallback((commit) => {
        if (commit.commit === visit?.commit)
            return;
        setVisit(visitTo(commit, visit, location));
        go({ ...commitSides(commit), path: null });
    }, [visit, location, go, setVisit]);
    const setSides = (toBase, toHead) => {
        // A rename runs the other way once the sides are swapped.
        const swapped = toBase === head && toHead === base;
        go({ base: toBase, head: toHead, ...(swapped && file?.oldPath && { path: file.oldPath, oldPath: file.path }) });
    };
    const refresh = () => { reload(); readLog(); };
    const refreshButton = _jsx(Button, { variant: "outline", size: "sm", onClick: refresh, children: "Refresh" });
    const notes = useMemo(() => (listed ? notesOf(listed) : []), [listed]);
    function shown() {
        if (!data)
            return _jsx("p", { className: "loading text-caption", children: "Loading\u2026" });
        if (path) {
            if (!file && (data.more || other.loading))
                return _jsx("p", { className: "loading text-caption", children: "Loading\u2026" });
            const full = `${worktree}/${path}`;
            const there = !!file && file.status !== "deleted";
            return _jsx(FileView, { file: file, path: path, fullPath: file?.oldPath ? `${full}\nrenamed from ${file.oldPath}` : full, compared: compared, look: look, gone: `${path} is no longer in this comparison.`, same: same, quotes: !!model.threadId, ...(file && !found && { notice: "Not in this comparison's file list" }), actions: (line) => _jsxs(_Fragment, { children: [there && !file.submodule && _jsx(IconButton, { icon: FileText, label: "Open file", onClick: () => { const to = line(); void act(view.invoke("file.open", { path, base: worktree, ...(to && { line: to }) })); } }), _jsx(CopyButton, { icon: Copy, label: "Copy path", text: full }), there && _jsx(IconButton, { icon: SquareArrowOutUpRight, label: "Open in editor", onClick: () => void act(open.editor(full, line())) }), there && _jsx(IconButton, { icon: FolderOpen, label: "Open in Finder", onClick: () => void act(open.finder(full)) }), _jsx(IconButton, { icon: RefreshCw, label: "Refresh", onClick: refresh })] }) }, `${compared}\n${path}`);
        }
        if (notes.length)
            return _jsx(State, { icon: GitCompare, title: "Nothing to show", detail: `${notes.join(". ")}.` });
        return _jsx(State, { icon: GitCompare, title: "No changes", detail: same, children: refreshButton });
    }
    function body() {
        if (!listed)
            return error
                ? _jsx(State, { icon: TriangleAlert, title: "Cannot compare", detail: error, children: _jsx(Button, { variant: "outline", size: "sm", onClick: refresh, children: "Retry" }) })
                : _jsx("p", { className: "loading text-caption", children: "Loading\u2026" });
        if (data && !path && !visit && !commits.length)
            return shown();
        return _jsxs("div", { className: beside ? "columns" : "stack", children: [!hide.includes("files") && _jsx(FileList, { files: listedFiles, current: found?.path, onPick: pick, beside: beside, height: height, query: query, onQuery: setQuery, folded: folded, onFold: setFolded, totals: listed.totals, notes: notes, footHeight: commits.length ? commitsHeight(commits.length, height, beside, commitsOpen) : 0, foot: log && commits.length > 0 && _jsx(CommitList, { log: log, current: visit?.commit, open: commitsOpen, onOpen: setCommitsOpen, onPick: pickCommit, beside: beside, height: height }) }, String(beside)), _jsxs("div", { className: "right", children: [visit && _jsx(CommitBand, { projectId: projectId, worktree: worktree, sha: visit.commit, commit: commits.find(({ commit }) => commit === visit.commit), onUrl: (url) => void act(view.invoke("url.open", { url })) }, visit.commit), shown()] })] });
    }
    return _jsxs("main", { children: [!hide.includes("compare") && _jsx(CompareBar, { projectId: projectId, base: base, head: head, names: names, wide: beside, look: look, onSides: setSides, onAll: visit ? () => go({ base: visit.back.base, head: visit.back.head, path: visit.back.path ?? null, ...(visit.back.oldPath && { oldPath: visit.back.oldPath }) }) : undefined }), problem && _jsx(Notice, { children: problem }), data && error && _jsxs(Notice, { children: ["Refresh failed: ", error] }), body()] });
}
