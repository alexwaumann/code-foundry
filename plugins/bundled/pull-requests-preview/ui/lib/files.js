import { jsxs as _jsxs, Fragment as _Fragment, jsx as _jsx } from "react/jsx-runtime";
import { useEffect, useMemo, useRef } from "react";
import { ArrowLeft, ChevronRight, FileDiff, Search } from "@cf/icons";
import { Diff, useDraft, usePreference, usePullRequestDiff, VirtualList } from "@cf/view";
import { Empty } from "./common.js";
import { matchingFiles } from "./model.js";
const labels = {
    modified: "Modified", added: "Added", deleted: "Deleted", renamed: "Renamed", copied: "Copied", "type-changed": "Type",
};
function Stats({ file }) {
    return _jsx("span", { className: "changes", children: file.binary ? "Binary" : _jsxs(_Fragment, { children: [_jsxs("span", { className: "success", children: ["+", file.added] }), _jsxs("span", { className: "error", children: ["\u2212", file.deleted] })] }) });
}
function OneFile({ file, location, diff, back }) {
    const [split, setSplit] = usePreference("split", false);
    const [context, showContext] = useDraft("context", false);
    const code = useRef(null);
    const files = useMemo(() => [file], [file]);
    useEffect(() => {
        if (!location)
            return;
        code.current?.focus({ preventScroll: true });
        code.current?.parentElement?.scrollIntoView({ block: "start" });
    }, [location]);
    return _jsxs("div", { className: "one-file", children: [_jsxs("div", { className: "tools file-tools", children: [_jsxs("button", { className: "control", onClick: back, children: [_jsx(ArrowLeft, {}), "Files"] }), _jsx("button", { className: "control", "aria-pressed": !split, onClick: () => setSplit(false), children: "Unified" }), _jsx("button", { className: "control", "aria-pressed": split, onClick: () => setSplit(true), children: "Split" }), file.expand && _jsx("button", { className: "control push", "aria-expanded": context, onClick: () => showContext(!context), children: context ? "Hide context" : "Show context" }), _jsxs("button", { className: "control" + (file.expand ? "" : " push"), onClick: () => diff(file.path), children: [_jsx(FileDiff, {}), "Open diff"] })] }), _jsx("div", { className: "file-diff", ref: code, tabIndex: -1, role: "group", "aria-label": location ? "Review on line " + location.line : file.path, children: _jsx(Diff, { name: file.path, files: files, split: split, wrap: true, whole: context, marked: location ? { path: file.path, side: location.side, start: location.line, end: location.line } : null, ...(location && { reveal: location.at }) }) })] });
}
export function Files({ target, baseSha, diff, location, clearLocation }) {
    const [selected, select] = useDraft("file", "");
    const [query, search] = useDraft("filterFiles", "");
    const { data, error: failed, reload } = usePullRequestDiff(target);
    const region = useRef(null);
    const files = useMemo(() => matchingFiles(data?.files ?? [], query), [data, query]);
    const keys = useMemo(() => files.map(f => f.path), [files]);
    const rebased = !!data && !!baseSha && !!data.baseSha && data.baseSha !== baseSha;
    const error = failed ?? (rebased && "The base changed. Refresh the pull request.");
    const alert = error && _jsxs("div", { className: "alert warning", role: "alert", children: [error, " ", _jsx("button", { className: "text-link", onClick: reload, children: "Retry" })] });
    if (!data || rebased)
        return _jsx("div", { className: "files", children: alert || _jsx(Empty, { title: "Loading changes\u2026" }) });
    const file = data.files.find(f => f.path === selected) ?? (location && data.files.find(f => f.oldPath === location.path));
    // The lines of a comment are those of its own commit, so it waits for that one's patch.
    const marked = location?.head === data.headSha ? location : undefined;
    function choose(path) {
        clearLocation();
        select(path);
        requestAnimationFrame(() => {
            const root = region.current;
            root?.querySelector(path ? "button" : "input")?.focus({ preventScroll: true });
            (root?.querySelector(".one-file") ?? root)?.scrollIntoView({ block: path ? "start" : "nearest" });
        });
    }
    return _jsxs("div", { className: "files", ref: region, children: [alert, data.truncated && _jsx("p", { className: "alert warning", children: "The patch was cut at 4 MiB. Some files or changes may be missing." }), location && !file && _jsxs("p", { className: "alert warning", children: [location.path, " is no longer in this patch."] }), file ? _jsx(OneFile, { file: file, location: marked, diff: diff, back: () => choose("") }) : _jsxs(_Fragment, { children: [_jsxs("div", { className: "tools file-tools", children: [_jsxs("label", { className: "search", children: [_jsx(Search, {}), _jsx("input", { type: "search", "aria-label": "Filter changed files", value: query, onChange: e => search(e.target.value), placeholder: "Filter changed files" })] }), _jsxs("span", { className: "muted push", children: [query && files.length + " of ", data.files.length, " ", data.files.length === 1 ? "file" : "files"] })] }), !files.length ? _jsx(Empty, { title: query ? "No matching files" : "No files in this patch" }) :
                        _jsx(VirtualList, { label: "Changed files", items: keys, estimateSize: 48, renderItem: (_, i) => {
                                const f = files[i];
                                return _jsxs("button", { className: "file-row", onClick: () => choose(f.path), children: [_jsx("span", { className: "file-status " + f.status, children: f.status && labels[f.status] }), _jsxs("span", { className: "file-path", children: [f.path, f.oldPath && _jsxs("span", { className: "muted", children: ["from ", f.oldPath] })] }), _jsx(Stats, { file: f }), _jsx(ChevronRight, { className: "muted" })] });
                            } })] })] });
}
