import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
import { useRef, useState } from "react";
import { FileDiff, FileX, GitCompare, TriangleAlert, WrapText } from "@cf/icons";
import { Button, Tip } from "@cf/ui";
import { Diff } from "@cf/view";
import { IconButton } from "./buttons.js";
import { Folder } from "./fileList.js";
import { Quote } from "./quote.js";
import { besideContents, firstChange, markOf, modeChange, splitPath } from "./rows.js";
import { Notice, State } from "./states.js";
const isSame = ({ patch, base, head }) => (patch === undefined ? base !== undefined && base === head : !/^@@ /m.test(patch));
/** One file: its name, what can be done with it, and its lines. It is drawn anew for another one. */
export function FileView({ file, path, fullPath, compared, look, gone, same, notice, quotes, actions, at }) {
    const { folder, name } = splitPath(path);
    const [selected, setSelected] = useState(null);
    // The line that an editor opens at: the one selected, the one the reader scrolled to, else the first that changed.
    const top = useRef(undefined);
    const line = () => (selected?.side === "head" ? selected.start : undefined) ?? top.current ?? firstChange(file?.base, file?.head);
    const read = file && (file.patch !== undefined || file.base !== undefined);
    const failed = file?.error !== undefined && !read;
    const drawn = file && !file.binary && !failed && !isSame(file);
    const moved = file?.oldPath && file.status !== "modified";
    // Where nothing else changed, the body says it.
    const mode = file && !failed && (file.binary || (read && (drawn || moved))) && modeChange(file);
    const why = file && (besideContents(file) ?? same);
    const marked = markOf(at, path);
    function body() {
        if (!file)
            return _jsx(State, { icon: GitCompare, title: "No changes", detail: gone });
        if (file.binary)
            return _jsx(State, { icon: FileX, title: "Binary file", detail: file.status === "added" || file.status === "untracked" ? "Added" : file.status === "deleted" ? "Deleted" : "Changed" });
        if (failed)
            return _jsx(State, { icon: TriangleAlert, title: "Cannot read the diff", detail: file.error, children: _jsx(Button, { variant: "outline", size: "sm", onClick: file.load, children: "Retry" }) });
        if (!drawn)
            return moved
                ? _jsx(State, { icon: GitCompare, title: file.status === "copied" ? "Copied" : "Renamed", detail: `From ${file.oldPath}; the contents are the same.` })
                : _jsx(State, { icon: GitCompare, title: "No changes in the contents", ...(why && { detail: why }) });
        return _jsx(Diff, { className: "diff", name: `${compared}: ${path}`, files: [file], header: false, split: look.split, wrap: look.wrap, marked: marked, ...(marked && { reveal: at.seq }), onTop: (at) => { top.current = at.side === "head" ? at.line : undefined; }, ...(quotes && { onSelect: setSelected }) });
    }
    return _jsxs("section", { className: "shown", "aria-label": path, children: [_jsxs("header", { className: "row", children: [_jsx(FileDiff, { className: "file-icon" }), _jsx(Tip, { label: fullPath, align: "start", children: _jsxs("span", { className: "file", children: [_jsx("span", { className: "name text-heading", children: name }), folder && _jsx(Folder, { path: folder, className: "code text-caption" })] }) }), _jsxs("span", { className: "buttons", children: [drawn && read && _jsx(IconButton, { icon: WrapText, label: "Wrap lines", pressed: look.wrap, onClick: () => look.setWrap(!look.wrap) }), actions(line)] })] }), notice && _jsx(Notice, { children: notice }), read && file.error !== undefined && _jsxs(Notice, { children: ["Refresh failed: ", file.error] }), mode && _jsx(Notice, { children: mode }), drawn && file.truncated && _jsx(Notice, { children: "Over 1 MiB: the diff covers the first MiB of each side" }), body(), drawn && selected && _jsx(Quote, { selected: selected, compared: compared }, `${selected.side}:${selected.start}:${selected.end}`)] });
}
