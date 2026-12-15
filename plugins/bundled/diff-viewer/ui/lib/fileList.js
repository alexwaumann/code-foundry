import { jsx as _jsx, jsxs as _jsxs, Fragment as _Fragment } from "react/jsx-runtime";
import { useCallback, useMemo } from "react";
import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp } from "@cf/icons";
import { Input, ListBox } from "@cf/ui";
import { IconButton } from "./buttons.js";
import { count, filterFiles, filters, fitTop, letters, ROW, splitPath, step } from "./rows.js";
/** A folder that is cut from the left, so that what is next to the name stays. The marks keep its slashes in their places. */
export const Folder = ({ path, className = "" }) => _jsx("span", { className: `folder ${className}`, children: `‎${path}‎` });
export function Counts({ added = 0, deleted = 0, grouped = false }) {
    const shown = (n) => (grouped ? n.toLocaleString() : n);
    return _jsxs(_Fragment, { children: [added > 0 && _jsxs("span", { className: "added", children: ["+", shown(added)] }), deleted > 0 && _jsxs("span", { className: "deleted", children: ["\u2212", shown(deleted)] })] });
}
function Row({ file }) {
    const { folder, name } = splitPath(file.path);
    const { letter, tone } = letters[file.status ?? "modified"];
    return _jsxs(_Fragment, { children: [_jsx("span", { className: `letter ${tone}`, children: letter }), _jsxs("span", { className: "file", children: [_jsx("span", { className: "name", children: name }), folder && _jsx(Folder, { path: folder, className: "text-caption-sm" }), file.status === "conflicted" && _jsx("span", { className: "conflict text-caption-sm", children: "conflict" })] }), _jsx("span", { className: "counts", children: file.submodule ? "sub" : file.binary ? "bin" : _jsx(Counts, { ...file }) })] });
}
/** The changed files, the place among them, and the way to the next. */
export function FileList({ files, current, onPick, beside, height = 0, query, onQuery, folded = null, onFold, totals, notes = [], foot, footHeight = 0 }) {
    const shown = useMemo(() => filterFiles(files, query), [files, query]);
    const paths = useMemo(() => shown.map(({ path }) => path), [shown]);
    const byPath = useMemo(() => new Map(shown.map((file) => [file.path, file])), [shown]);
    const pick = useCallback((path) => { const file = byPath.get(path); if (file)
        onPick(file); }, [byPath, onPick]);
    const at = current === undefined ? -1 : paths.indexOf(current);
    const go = (by) => { const to = step(shown, current, by); if (to)
        onPick(to); };
    const filter = query !== "" || filters(files.length, beside);
    const fit = fitTop(height, files.length, filter, footHeight);
    const closed = !beside && (folded ?? fit.folded);
    return _jsxs("section", { className: beside ? "files beside" : "files above", "aria-label": "Files", children: [_jsxs("div", { className: "totals row text-body-sm", children: [totals && _jsxs("span", { children: [count(totals.files, "file"), " ", _jsx(Counts, { ...totals })] }), _jsx("span", { className: "place text-caption", children: at >= 0 && `${at + 1} of ${shown.length}` }), _jsxs("span", { className: "buttons", children: [_jsx(IconButton, { icon: ChevronLeft, label: "Previous file", onClick: () => go(-1) }), _jsx(IconButton, { icon: ChevronRight, label: "Next file", onClick: () => go(1) }), !beside && _jsx(IconButton, { icon: closed ? ChevronDown : ChevronUp, label: closed ? "Show files" : "Hide files", onClick: () => onFold?.(!closed) })] })] }), !closed && _jsxs(_Fragment, { children: [filter && _jsx(Input, { className: "filter", "aria-label": "Filter files", placeholder: "Filter files", value: query, onChange: (e) => onQuery(e.target.value) }), _jsx("div", { className: "list", children: _jsx(ListBox, { label: "Changed files", items: paths, current: current, onPick: pick, rowHeight: ROW, maxHeight: beside ? "100%" : fit.rows * ROW, tip: (path) => { const from = byPath.get(path)?.oldPath; return from ? { label: `${from} → ${path}` } : { label: path, whenTruncated: true }; }, renderItem: (path) => { const file = byPath.get(path); return file && _jsx(Row, { file: file }); } }) }), query && shown.length === 0 && _jsx("p", { className: "none text-caption", children: "No files match" }), notes.map((note) => _jsx("p", { className: "foot text-caption-sm", children: note }, note))] }), foot] });
}
