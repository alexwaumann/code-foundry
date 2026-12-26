import { jsx as _jsx, jsxs as _jsxs, Fragment as _Fragment } from "react/jsx-runtime";
import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { RadioGroup, RadioGroupChoice, Tip } from "@cf/ui";
import { useDraft, VirtualList } from "@cf/view";
import { ansiLine } from "../ansi.js";
import { countLines } from "../format.js";
import { filterCount, logDoc, pieces, plainText, shows } from "../logDoc.js";
import { DEBUG, ERROR, INFO, LEVEL_NAMES, TRACE, WARN } from "../logLine.js";
import { endsIn } from "./kind.js";
const css = ({ color, background, bold, dim, italic, underline }) => ({
    color, background, fontWeight: bold ? 600 : undefined, opacity: dim ? 0.7 : undefined,
    fontStyle: italic ? "italic" : undefined, textDecoration: underline ? "underline" : undefined,
});
const styled = (runs) => runs.map((run, k) => run.style ? _jsx("span", { style: css(run.style), children: run.text }, k) : run.text);
/** How near the end still counts as being there, in CSS pixels. */
const NEAR = 24;
/** The filter's choices in their order. One shows when its level has lines. Error has fatal lines too. */
const FILTERS = [["all", "All"], [INFO, "Info"], [WARN, "Warn"], [ERROR, "Error"], [DEBUG, "Debug"], [TRACE, "Trace"]];
/** One line. A `.log`'s has columns for its time and level, and its fields are dimmed. */
function Row({ doc, line }) {
    const raw = doc.raw[line];
    if (!doc.structured)
        return _jsxs("code", { children: [styled(ansiLine(raw)), "\n"] });
    const view = doc.view(line);
    const level = (LEVEL_NAMES[doc.levels[line]] ?? "").toLowerCase();
    const { time } = view;
    return _jsxs("div", { className: "log-row", "data-level": level || undefined, children: [doc.timeCols > 0 && _jsx("span", { className: "log-time", style: { width: `${doc.timeCols}ch` }, children: time && (time.short === time.full ? time.short : _jsx(Tip, { label: time.full, children: _jsx("span", { children: time.short }) })) }), doc.leveled && _jsx("span", { className: "log-level", children: doc.own[line] ? LEVEL_NAMES[doc.levels[line]] : "" }), _jsxs("code", { children: [pieces(view, view.asWritten && raw !== view.text ? ansiLine(raw) : []).map((piece, k) => piece.role || piece.run ? _jsx("span", { className: piece.role && `log-${piece.role}`, style: piece.run?.style && css(piece.run.style), children: piece.text }, k) : piece.text), "\n"] })] });
}
/** What a row says, for ⌘F: what it draws. */
function rowText(doc, line) {
    if (!doc.structured)
        return doc.plain[line];
    const view = doc.view(line);
    return [view.time?.short, doc.own[line] ? LEVEL_NAMES[doc.levels[line]] : "", view.text.slice(view.from)].filter(Boolean).join(" ");
}
/** The last part of a file that something writes to. A reader at its end stays there, and one who
 * left it further up comes back to that place, which the app keeps. */
function Log({ content, wrap, onCopy, structured }) {
    const doc = logDoc(content.text, structured);
    const [picked] = useDraft("level", "all");
    // A level that went with a new read leaves the filter on All.
    const filter = doc.leveled && filterCount(doc, picked) > 0 ? picked : "all";
    const keys = useMemo(() => doc.raw.flatMap((_, i) => shows(doc, i, filter) ? [String(i)] : []), [doc, filter]);
    useEffect(() => { onCopy(() => plainText(doc)); return () => onCopy(null); }, [doc, onCopy]);
    const [stays, setStays] = useDraft("atEnd", true);
    const atEnd = useRef(stays);
    const put = useRef(0);
    const look = () => {
        const now = innerHeight + scrollY >= document.documentElement.scrollHeight - NEAR;
        if (now !== atEnd.current)
            setStays(now);
        atEnd.current = now;
    };
    const end = () => {
        // Further up than it was put: the reader scrolled, and the event for it is still to come.
        if (scrollY < put.current)
            look();
        if (!atEnd.current)
            return;
        window.scrollTo(0, document.documentElement.scrollHeight);
        put.current = scrollY;
    };
    useLayoutEffect(end, [keys, wrap]);
    useEffect(() => {
        // Rows take their height once they are drawn, which moves the end.
        const sizes = new ResizeObserver(end);
        sizes.observe(document.body);
        addEventListener("scroll", look);
        return () => { sizes.disconnect(); removeEventListener("scroll", look); };
    }, []);
    return _jsxs(_Fragment, { children: [!wrap && _jsx("div", { className: "widest", "aria-hidden": "true", children: _jsx(Row, { doc: doc, line: doc.widest }) }), _jsx("div", { className: "log-edge" }), _jsx(VirtualList, { className: wrap ? "log wraps" : "log", label: "Log", items: keys, estimateSize: 20, getText: (key) => rowText(doc, Number(key)), renderItem: (key) => _jsx(Row, { doc: doc, line: Number(key) }) }), _jsx("div", { className: "log-edge" })] });
}
/** The levels a `.log` has, with how many lines each, to show one of them. */
function Levels({ content }) {
    const doc = logDoc(content.text, true);
    const [picked, setPicked] = useDraft("level", "all");
    if (!doc.leveled)
        return null;
    const filter = filterCount(doc, picked) > 0 ? picked : "all";
    return _jsx(RadioGroup, { variant: "segmented", size: "sm", "aria-label": "Show level", value: filter, onValueChange: setPicked, children: FILTERS.filter(([level]) => filterCount(doc, String(level)) > 0).map(([level, name]) => _jsxs(RadioGroupChoice, { value: String(level), children: [name, _jsx("span", { className: "count", children: /* Read as "Warn 2"; the choice's gap is what shows. */ " " + filterCount(doc, String(level)).toLocaleString("en-US") })] }, level)) });
}
const lines = ({ text, whole }) => whole ? countLines(text) : `the last ${countLines(text)}`;
/** A `.log`: each line's time, level and fields, and terminal colours. */
export const log = { id: "log", look: "Rendered", read: "end", shows: endsIn("log"), wraps: true, meta: lines, Controls: Levels, controlsBelow: true,
    Body: (props) => _jsx(Log, { ...props, structured: true }) };
/** Terminal output that something writes to: its colours, and nothing in the text read as more. */
export const output = { id: "output", look: "Rendered", read: "end", shows: endsIn("out", "ansi"), wraps: true, meta: lines,
    Body: (props) => _jsx(Log, { ...props, structured: false }) };
/** Terminal output kept in a text file: one with colours in it, found by them. */
export const terminal = { ...output, id: "terminal", read: "text", shows: () => false, meta: ({ text }) => countLines(text),
    sniff: (text, file) => text.includes("\x1b[") && /(?:^|\/)[^./]+$|\.te?xt$/i.test(file.path) };
