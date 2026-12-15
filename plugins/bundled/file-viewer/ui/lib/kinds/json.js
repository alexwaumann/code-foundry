import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
import { useMemo, useState } from "react";
import { ChevronRight, FileWarning } from "@cf/icons";
import { Button } from "@cf/ui";
import { State } from "../states.js";
import { endsIn } from "./kind.js";
/** How many members of one object or list show at a time. */
const STEP = 200;
function Value({ value }) {
    return _jsx("span", { className: "json-" + (value === null ? "null" : typeof value), children: JSON.stringify(value) });
}
function Node({ name, value, open = false }) {
    const [opened, setOpened] = useState(open);
    const [count, setCount] = useState(STEP);
    const label = name && _jsxs("span", { className: "json-name", children: [name, ": "] });
    if (value === null || typeof value !== "object")
        return _jsxs("li", { children: [label, _jsx(Value, { value: value })] });
    const members = Object.entries(value);
    const size = Array.isArray(value) ? `[${members.length}]` : `{${members.length}}`;
    return _jsxs("li", { children: [_jsxs("button", { className: "json-node", "aria-expanded": opened, onClick: () => setOpened(!opened), children: [_jsx(ChevronRight, {}), label, " ", _jsx("span", { className: "json-size", children: size })] }), opened && _jsxs("ul", { children: [members.slice(0, count).map(([key, member]) => _jsx(Node, { name: key, value: member }, key)), members.length > count && _jsx("li", { children: _jsxs(Button, { size: "xs", variant: "ghost", onClick: () => setCount(count + STEP), children: ["Show more (", members.length - count, ")"] }) })] })] });
}
function Tree({ content, onSource }) {
    const parsed = useMemo(() => {
        try {
            return { value: JSON.parse(content.text) };
        }
        catch (e) {
            return { error: e instanceof Error ? e.message : String(e) };
        }
    }, [content.text]);
    if ("error" in parsed)
        return _jsx(State, { icon: FileWarning, title: content.whole ? "Not valid JSON" : "Too large to show as a tree", detail: content.whole ? parsed.error : "", children: _jsx(Button, { size: "sm", variant: "outline", onClick: onSource, children: "Show source" }) });
    return _jsx("ul", { className: "json text-code", children: _jsx(Node, { name: "", value: parsed.value, open: true }) });
}
export const json = { id: "json", look: "Tree", read: "text", shows: endsIn("json"), Body: Tree };
