import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { VirtualList } from "@cf/view";
import { ansiLine } from "../ansi.js";
import { endsIn } from "./kind.js";
const css = ({ color, background, bold, dim, italic, underline }) => ({
    color, background, fontWeight: bold ? 600 : undefined, opacity: dim ? 0.7 : undefined,
    fontStyle: italic ? "italic" : undefined, textDecoration: underline ? "underline" : undefined,
});
/** How near the end still counts as being there, in CSS pixels. */
const NEAR = 24;
/** The last part of a file that something writes to. A reader at its end stays there. */
function Log({ content, wrap }) {
    const lines = useMemo(() => content.text.replace(/\n$/, "").split("\n"), [content.text]);
    const keys = useMemo(() => lines.map((_, i) => String(i)), [lines]);
    const atEnd = useRef(true);
    const put = useRef(0);
    const look = () => { atEnd.current = innerHeight + scrollY >= document.documentElement.scrollHeight - NEAR; };
    const end = () => {
        // Further up than it was put: the reader scrolled, and the event for it is still to come.
        if (scrollY < put.current)
            look();
        if (!atEnd.current)
            return;
        window.scrollTo(0, document.documentElement.scrollHeight);
        put.current = scrollY;
    };
    useLayoutEffect(end, [lines, wrap]);
    useEffect(() => {
        // Rows take their height once they are drawn, which moves the end.
        const sizes = new ResizeObserver(end);
        sizes.observe(document.body);
        addEventListener("scroll", look);
        return () => { sizes.disconnect(); removeEventListener("scroll", look); };
    }, []);
    return _jsx(VirtualList, { className: wrap ? "log wraps" : "log", label: "Log", items: keys, estimateSize: 20, renderItem: (_, i) => _jsxs("code", { children: [ansiLine(lines[i]).map((run, k) => run.style ? _jsx("span", { style: css(run.style), children: run.text }, k) : run.text), "\n"] }) });
}
export const log = { id: "log", look: "Log", read: "end", shows: endsIn("log", "out", "ansi"), wraps: true, Body: Log };
