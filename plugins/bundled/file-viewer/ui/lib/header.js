import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
import { useLayoutEffect, useRef, useState } from "react";
import { ClipboardCopy, Copy, Folder, Pencil, RefreshCw, SquareArrowOutUpRight, WrapText } from "@cf/icons";
import { RadioGroup, RadioGroupChoice, Tip } from "@cf/ui";
import { CopyButton, IconButton } from "./buttons.js";
import { fitting, lineCounts, WRAP_MAX_LINE } from "./format.js";
export function Header({ icon: Icon, name, folder, path, copy, look, source, onSource, controls, below, wrap, longLine, onWrap, onRefresh, edit, status, actions, onEditor, onFinder, details, drop }) {
    return _jsxs("header", { children: [_jsxs("div", { className: "row", children: [_jsx(Icon, { className: "file-icon" }), _jsx(Tip, { label: path, align: "start", children: _jsxs("span", { className: "path", children: [_jsx("strong", { className: "text-heading", children: name }), folder && _jsx("span", { className: "folder text-caption", children: `\u200e${folder}\u200e` })] }) }), _jsxs("div", { className: "file-actions", children: [edit && (edit.on && edit.unsaved
                                ? _jsx(IconButton, { icon: Pencil, label: "Editing: save or discard to stop", pressed: true, disabled: true, onClick: () => { } })
                                : _jsx(IconButton, { icon: Pencil, label: "Edit", pressed: edit.on, onClick: edit.onClick })), _jsx(CopyButton, { icon: Copy, label: "Copy path", text: path }), copy && _jsx(CopyButton, { icon: ClipboardCopy, label: "Copy contents", text: copy }), onEditor && _jsx(IconButton, { icon: SquareArrowOutUpRight, label: "Open in editor", onClick: onEditor }), _jsx(IconButton, { icon: Folder, label: "Open in Finder", onClick: onFinder }), _jsx(IconButton, { icon: RefreshCw, label: "Refresh", onClick: onRefresh })] })] }), _jsxs("div", { className: "row", children: [look && _jsxs(RadioGroup, { variant: "segmented", size: "sm", "aria-label": "Show as", value: source ? "source" : "look", onValueChange: (v) => onSource(v === "source"), children: [_jsx(RadioGroupChoice, { value: "look", children: look }), _jsx(RadioGroupChoice, { value: "source", children: "Source" })] }), controls, status, _jsx(Details, { parts: details, drop: drop }), wrap !== null && (longLine
                        ? _jsx(IconButton, { icon: WrapText, label: `Wrap lines (off here: a line is over ${WRAP_MAX_LINE.toLocaleString("en-US")} characters)`, pressed: false, disabled: true, onClick: () => { } })
                        : _jsx(IconButton, { icon: WrapText, label: "Wrap lines", pressed: wrap, onClick: () => onWrap(!wrap) })), actions] }), below && _jsx("div", { className: "row below", children: below })] });
}
/** Lines added and taken away, "+3 −1", in the diff's colours. */
function tinted(text) {
    return lineCounts(text).map((piece, i) => i % 2 ? _jsx("span", { className: piece.startsWith("+") ? "added" : "removed", children: piece }, i) : piece);
}
/** The parts that fit, in their order, the least useful given up first: never cut in the middle of one but the last. */
function Details({ parts, drop }) {
    const box = useRef(null);
    const ruler = useRef(null);
    const [shown, setShown] = useState(null);
    const key = parts.join("\n");
    useLayoutEffect(() => {
        const el = box.current;
        const measure = ruler.current;
        if (!el || !measure)
            return;
        const fit = () => {
            const [sep, ...widths] = [...measure.children].map((child) => child.getBoundingClientRect().width);
            const next = fitting(widths, drop, sep ?? 0, el.getBoundingClientRect().width);
            setShown((now) => (now && now.join() === next.join() ? now : next));
        };
        fit();
        const watch = new ResizeObserver(fit);
        watch.observe(el);
        return () => watch.disconnect();
    }, [key, drop]);
    const visible = parts.filter((_, i) => shown?.[i] !== false);
    return _jsxs("span", { ref: box, className: "details text-caption-sm", children: [tinted(visible.join(" \u00b7 ")), _jsxs("span", { ref: ruler, className: "ruler", "aria-hidden": true, children: [_jsx("span", { children: " \u00b7 " }), parts.map((part, i) => _jsx("span", { children: part }, i))] })] });
}
