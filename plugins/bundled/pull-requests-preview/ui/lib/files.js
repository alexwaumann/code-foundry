import { jsxs as _jsxs, Fragment as _Fragment, jsx as _jsx } from "react/jsx-runtime";
import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, ChevronRight, FileDiff, Search } from "@cf/icons";
import { parsePatch, readPullRequestDiff, readPullRequestFile, useDraft, usePreference, useView, VirtualList } from "@cf/view";
import { Empty } from "./common.js";
import { contextLines, matchingFiles, patchRows } from "./patch.js";
const labels = { modified: "Modified", added: "Added", deleted: "Deleted", renamed: "Renamed" };
const message = (error) => error instanceof Error ? error.message : String(error);
const pageSize = 2000;
function Stats({ file }) {
    return _jsx("span", { className: "changes", children: file.binary ? "Binary" : _jsxs(_Fragment, { children: [_jsxs("span", { className: "success", children: ["+", file.added] }), _jsxs("span", { className: "error", children: ["\u2212", file.deleted] })] }) });
}
function Line({ row, split }) {
    if (row.heading)
        return _jsx("div", { className: "hunk", children: row.heading });
    const old = row.before !== undefined;
    const next = row.after !== undefined;
    const before = old && !row.context ? "deletion" : "";
    const after = next && !row.context ? "addition" : "";
    const mark = (text, prefix) => text === undefined ? null :
        _jsxs("code", { children: [prefix, text.replace(/\r?\n$/, ""), !text.endsWith("\n") && _jsx("span", { className: "muted", children: " (no final newline)" })] });
    if (split)
        return _jsxs("div", { className: "split-line", children: [_jsxs("div", { className: "code-line " + before, children: [_jsx("span", { children: row.old }), mark(row.before, before ? "− " : "  ")] }), _jsxs("div", { className: "code-line " + after, children: [_jsx("span", { children: row.next }), mark(row.after, after ? "+ " : "  ")] })] });
    return _jsxs("div", { className: "code-line " + (before || after), children: [_jsx("span", { children: row.old }), _jsx("span", { children: row.next }), mark(row.before ?? row.after, before ? "− " : after ? "+ " : "  ")] });
}
function Patch({ file, target, truncated, diff, back, location }) {
    const [split, setSplit] = usePreference("split", false);
    const [head, setHead] = useState();
    const [error, setError] = useState("");
    const [busy, setBusy] = useState(false);
    const marker = useRef(null);
    const top = useRef(null);
    function jump(offset) {
        setPage(offset);
        top.current?.scrollIntoView({ block: "start" });
    }
    const controller = useRef(null);
    useEffect(() => () => controller.current?.abort(), []);
    const granted = useView()?.reads.includes("pr.file");
    const rows = useMemo(() => patchRows(file, split, head), [file, split, head]);
    const index = location ? rows.locate(location) : -1;
    const [page, setPage] = useState(() => index < 0 ? 0 : Math.floor(index / pageSize) * pageSize);
    useEffect(() => {
        if (!location)
            return;
        const el = marker.current ?? top.current;
        el?.focus({ preventScroll: true });
        el?.scrollIntoView({ block: "center" });
    }, [location]);
    const keys = useMemo(() => Array.from({ length: Math.min(pageSize, rows.count - page) }, (_, i) => String(page + i)), [rows, page]);
    async function expand() {
        if (busy)
            return;
        setError("");
        if (head) {
            setHead(undefined);
            setPage(0);
            return;
        }
        const request = new AbortController();
        controller.current = request;
        setBusy(true);
        try {
            const result = await readPullRequestFile({ ...target, path: file.path }, request.signal);
            if (!request.signal.aborted) {
                setHead(contextLines(file, result));
                setPage(0);
            }
        }
        catch (e) {
            if (!request.signal.aborted)
                setError(message(e));
        }
        finally {
            if (!request.signal.aborted)
                setBusy(false);
        }
    }
    return _jsxs(_Fragment, { children: [_jsxs("div", { className: "tools", children: [_jsxs("button", { className: "control", onClick: back, children: [_jsx(ArrowLeft, {}), "Files"] }), _jsxs("button", { className: "control push", onClick: () => diff(file.path), children: [_jsx(FileDiff, {}), "Open diff"] })] }), _jsxs("div", { className: "file-name", children: [_jsx("strong", { children: file.path }), _jsx(Stats, { file: file }), file.previousPath && _jsxs("span", { className: "muted", children: ["Renamed from ", file.previousPath] })] }), file.binary ? _jsx("p", { className: "muted", children: "Binary file. No text changes to display." }) : _jsxs(_Fragment, { children: [location && index < 0 && _jsxs("p", { className: "alert warning", children: ["Line ", location.line, " is outside the current patch."] }), _jsxs("div", { className: "tools patch-tools", tabIndex: -1, ref: top, children: [_jsx("button", { className: "control", "aria-pressed": !split, onClick: () => { setPage(0); setSplit(false); }, children: "Unified" }), _jsx("button", { className: "control", "aria-pressed": split, onClick: () => { setPage(0); setSplit(true); }, children: "Split" }), granted && !truncated && file.status !== "added" && file.status !== "deleted" &&
                                _jsx("button", { className: "control push", disabled: busy, "aria-expanded": !!head, onClick: () => void expand(), children: busy ? "Loading…" : head ? "Hide context" : "Show context" })] }), error && _jsx("p", { role: "alert", className: "alert warning", children: error }), rows.count > pageSize && _jsxs("div", { className: "tools patch-pages", children: [_jsx("button", { className: "control", disabled: !page, onClick: () => jump(page - pageSize), children: "Previous" }), _jsx("select", { "aria-label": "Visible diff rows", value: page, onChange: e => jump(Number(e.target.value)), children: Array.from({ length: Math.ceil(rows.count / pageSize) }, (_, i) => _jsxs("option", { value: i * pageSize, children: ["Rows ", i * pageSize + 1, "\u2013", Math.min((i + 1) * pageSize, rows.count)] }, i)) }), _jsx("button", { className: "control", disabled: page + keys.length >= rows.count, onClick: () => jump(page + pageSize), children: "Next" }), _jsxs("span", { className: "muted", children: [rows.count, " rows"] })] }), !keys.length ? _jsx("p", { className: "muted", children: "No text changes in this file." }) :
                        _jsx(VirtualList, { className: "patch", label: "Changes to " + file.path, items: keys, ...(index >= page && index < page + keys.length && { activeItem: String(index) }), estimateSize: 21, renderItem: (_, i) => {
                                const line = _jsx(Line, { row: rows.at(page + i), split: split });
                                return page + i === index ? _jsx("div", { className: "review-line", tabIndex: -1, ref: marker, "aria-label": "Review on line " + location.line, children: line }) : line;
                            } }, String(split) + String(!!head) + page)] })] });
}
export function Files({ target, baseSha, diff, location, clearLocation }) {
    const { repo, number, headSha } = target;
    const [selected, select] = useDraft("file", "");
    const [query, search] = useDraft("filterFiles", "");
    const [result, setResult] = useState();
    const [error, setError] = useState("");
    const [retry, reload] = useState(0);
    const region = useRef(null);
    useEffect(() => {
        const controller = new AbortController();
        const { signal } = controller;
        void readPullRequestDiff({ repo, number, headSha }, signal).then(async (data) => {
            if (signal.aborted)
                return;
            if (baseSha && data.baseSha && baseSha !== data.baseSha)
                throw new Error("The base changed. Refresh the pull request.");
            const files = await parsePatch(data.text);
            if (!signal.aborted)
                setResult({ files, truncated: data.truncated });
        }).catch(e => { if (!signal.aborted)
            setError(message(e)); });
        return () => controller.abort();
    }, [repo, number, headSha, baseSha, retry]);
    const files = useMemo(() => matchingFiles(result?.files ?? [], query), [result, query]);
    const keys = useMemo(() => files.map(f => f.path), [files]);
    const file = result?.files.find(f => f.path === selected) ??
        (location && result?.files.find(f => f.previousPath === location.path));
    function choose(path) {
        clearLocation();
        select(path);
        requestAnimationFrame(() => {
            const root = region.current;
            root?.querySelector(path ? "button" : "input")?.focus({ preventScroll: true });
            root?.scrollIntoView({ block: "nearest" });
        });
    }
    if (error)
        return _jsxs("div", { className: "alert warning", role: "alert", children: [error, " ", _jsx("button", { className: "text-link", onClick: () => { setError(""); reload(retry + 1); }, children: "Retry" })] });
    if (!result)
        return _jsx(Empty, { title: "Loading changes\u2026" });
    return _jsxs("div", { className: "files", ref: region, children: [result.truncated && _jsx("p", { className: "alert warning", children: "The patch was cut at 4 MiB. Some files or changes may be missing." }), location && !file && _jsxs("p", { className: "alert warning", children: [location.path, " is no longer in this patch."] }), file ? _jsx(Patch, { location: location, file: file, target: target, diff: diff, truncated: result.truncated, back: () => choose("") }) : _jsxs(_Fragment, { children: [_jsxs("div", { className: "tools file-tools", children: [_jsxs("label", { className: "search", children: [_jsx(Search, {}), _jsx("input", { type: "search", "aria-label": "Filter changed files", value: query, onChange: e => search(e.target.value), placeholder: "Filter changed files" })] }), _jsxs("span", { className: "muted push", children: [query && files.length + " of ", result.files.length, " ", result.files.length === 1 ? "file" : "files"] })] }), !files.length ? _jsx(Empty, { title: query ? "No matching files" : "No files in this patch" }) :
                        _jsx(VirtualList, { label: "Changed files", items: keys, estimateSize: 48, renderItem: (_, i) => {
                                const f = files[i];
                                return _jsxs("button", { className: "file-row", onClick: () => choose(f.path), children: [_jsx("span", { className: "file-status " + f.status, children: labels[f.status] }), _jsxs("span", { className: "file-path", children: [f.path, f.previousPath && _jsxs("span", { className: "muted", children: ["from ", f.previousPath] })] }), _jsx(Stats, { file: f }), _jsx(ChevronRight, { className: "muted" })] });
                            } })] })] });
}
