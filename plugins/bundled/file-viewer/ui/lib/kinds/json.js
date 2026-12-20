import { jsxs as _jsxs, jsx as _jsx } from "react/jsx-runtime";
import { useMemo, useState } from "react";
import { ChevronRight, FileWarning } from "@cf/icons";
import { Button } from "@cf/ui";
import { hasComments, parseJson } from "../json.js";
import { State } from "../states.js";
import { endsIn } from "./kind.js";
/** How many members of one object or list show at a time. */
const STEP = 200;
function Node({ name, value, open = false }) {
    const [opened, setOpened] = useState(open);
    const [count, setCount] = useState(STEP);
    const label = name && _jsxs("span", { className: "json-name", children: [name, ": "] });
    if ("text" in value)
        return _jsxs("li", { children: [label, _jsx("span", { className: "json-" + value.kind, children: value.kind === "string" ? JSON.stringify(JSON.parse(value.text)) : value.text })] });
    const { members } = value;
    const size = value.kind === "list" ? `[${members.length}]` : `{${members.length}}`;
    return _jsxs("li", { children: [_jsxs("button", { className: "json-node", "aria-expanded": opened, onClick: () => setOpened(!opened), children: [_jsx(ChevronRight, {}), label, _jsx("span", { className: "json-size", children: size })] }), opened && _jsxs("ul", { children: [members.slice(0, count).map((member, i) => Array.isArray(member) ? _jsx(Node, { name: member[0], value: member[1] }, i) : _jsx(Node, { name: String(i), value: member }, i)), members.length > count && _jsx("li", { children: _jsxs(Button, { size: "xs", variant: "ghost", onClick: () => setCount(count + STEP), children: ["Show more (", members.length - count, ")"] }) })] })] });
}
function Tree({ file, content, onSource }) {
    const parsed = useMemo(() => {
        try {
            return { value: parseJson(content.text, hasComments(file.path)) };
        }
        catch (e) {
            return { error: e instanceof Error ? e.message : String(e) };
        }
    }, [content.text, file.path]);
    if ("error" in parsed)
        return _jsx(State, { icon: FileWarning, title: content.whole ? "Not valid JSON" : "Too large to show as a tree", detail: content.whole ? parsed.error : "", children: _jsx(Button, { size: "sm", variant: "outline", onClick: onSource, children: "Show source" }) });
    return _jsx("ul", { className: "json text-code", children: _jsx(Node, { name: "", value: parsed.value, open: true }) });
}
export const json = { id: "json", look: "Tree", read: "text", shows: endsIn("json"), Body: Tree };
