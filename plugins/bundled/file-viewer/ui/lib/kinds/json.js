import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
import { useMemo, useRef, useState } from "react";
import { ChevronRight, FileWarning } from "@cf/icons";
import { Button } from "@cf/ui";
import { useFind } from "@cf/view";
import { allNodes, hasComments, opening, parseJson, pathTo, rowText, shown } from "../json.js";
import { State } from "../states.js";
import { plural } from "../table.js";
import { endsIn } from "./kind.js";
/** How many members of one object or list show at a time. */
const STEP = 200;
/** The members that show with the one at `at` among them. */
const around = (at) => [at - at % STEP, at - at % STEP + STEP];
/** A value and what is in it. `bare`: only what is in it, for the top of a tree, which the app's tree draws so too. */
export function Node({ name, value, path = [], index = false, bare = false, opens, goal }) {
    const wanted = goal?.path[path.length];
    const [opened, setOpened] = useState(bare || !!opens?.has(value) || wanted !== undefined);
    const [[from, to], setRange] = useState(() => around(wanted ?? 0));
    const [followed, setFollowed] = useState(goal);
    if (goal !== followed) {
        setFollowed(goal);
        if (wanted !== undefined) {
            setOpened(true);
            if (wanted < from || wanted >= to)
                setRange(around(wanted));
        }
    }
    // A list's places are muted, an object's keys in a colour of their own.
    const label = name && _jsx("span", { className: index ? "json-index" : "json-name", children: name });
    const at = path.join(".");
    if ("text" in value)
        return _jsxs("li", { className: "json-leaf", "data-at": at, children: [label, label && _jsx("span", { className: "json-colon", children: " : " }), _jsx("span", { className: "json-" + value.kind, children: shown(value) })] });
    const { members } = value;
    const inside = _jsxs("ul", { children: [from > 0 && _jsx("li", { children: _jsxs(Button, { size: "xs", variant: "ghost", onClick: () => setRange([Math.max(0, from - STEP), to]), children: ["Show earlier (", from, ")"] }) }), members.slice(from, to).map((member, k) => {
                // By place: an object can have a key twice.
                const i = from + k;
                const [name, value] = Array.isArray(member) ? member : [String(i), member];
                return _jsx(Node, { name: name, value: value, path: [...path, i], index: !Array.isArray(member), opens: opens, goal: wanted === i ? goal : undefined }, i);
            }), members.length > to && _jsx("li", { children: _jsxs(Button, { size: "xs", variant: "ghost", onClick: () => setRange([from, to + STEP]), children: ["Show more (", members.length - to, ")"] }) })] });
    if (bare)
        return _jsx("li", { className: "json-top", "data-at": at, children: inside });
    return _jsxs("li", { children: [_jsxs("button", { className: "json-node", "data-at": at, "aria-expanded": opened, onClick: () => setOpened(!opened), children: [_jsx(ChevronRight, {}), label, label && " ", _jsx("span", { className: "json-size", children: shown(value) })] }), opened && inside] });
}
/** The tree draws what is open. ⌘F finds in all of it, and opens the way to what it found. */
function Values({ value }) {
    const list = useRef(null);
    const nodes = useRef(undefined);
    const [goal, setGoal] = useState();
    // The top level open, as the app's Tree opens a file.
    const opens = useMemo(() => opening(value, 0, 400), [value]);
    const all = () => {
        if (nodes.current?.of !== value)
            nodes.current = { of: value, all: allNodes(value) };
        return nodes.current.all;
    };
    useFind(list, {
        texts: () => all().map(rowText),
        element: (index) => list.current?.querySelector(`[data-at="${pathTo(all(), index).join(".")}"]`),
        reveal: (index) => setGoal({ path: pathTo(all(), index) }),
    });
    return _jsx("ul", { ref: list, className: "json", children: _jsx(Node, { name: "", value: value, bare: true, opens: opens, goal: goal }) });
}
let last;
/** The file's value, read once for the body and the header. */
function parsedOf(text, path) {
    if (last?.text === text && last.path === path)
        return last.parsed;
    let parsed;
    try {
        parsed = { value: parseJson(text, hasComments(path)) };
    }
    catch (e) {
        parsed = { error: e instanceof Error ? e.message : String(e) };
    }
    last = { text, path, parsed };
    return parsed;
}
function Tree({ file, content, onSource }) {
    const parsed = parsedOf(content.text, file.path);
    if ("error" in parsed)
        return _jsx(State, { icon: FileWarning, title: content.whole ? "Not valid JSON" : "Too large to show as a tree", detail: content.whole ? parsed.error : "", children: _jsx(Button, { size: "sm", variant: "outline", onClick: onSource, children: "Show source" }) });
    return _jsx(Values, { value: parsed.value });
}
export const json = {
    id: "json", look: "Tree", read: "text", shows: endsIn("json"), Body: Tree,
    meta: ({ text, whole }, file) => {
        const parsed = whole ? parsedOf(text, file.path) : null;
        if (!parsed || "error" in parsed)
            return parsed ? "Invalid" : "";
        const { value } = parsed;
        return value.kind === "object" ? plural(value.members.length, "key") : value.kind === "list" ? plural(value.members.length, "item") : value.kind;
    },
};
