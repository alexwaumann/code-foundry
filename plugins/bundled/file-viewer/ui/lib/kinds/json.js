import { jsxs as _jsxs, jsx as _jsx } from "react/jsx-runtime";
import { useMemo, useRef, useState } from "react";
import { ChevronRight, FileWarning } from "@cf/icons";
import { Button } from "@cf/ui";
import { useFind } from "@cf/view";
import { allNodes, hasComments, parseJson, pathTo, shown } from "../json.js";
import { State } from "../states.js";
import { endsIn } from "./kind.js";
/** How many members of one object or list show at a time. */
const STEP = 200;
/** The members that show with the one at `at` among them. */
const around = (at) => [at - at % STEP, at - at % STEP + STEP];
function Node({ name, value, path = [], open = false, goal }) {
    const wanted = goal?.path[path.length];
    const [opened, setOpened] = useState(open || wanted !== undefined);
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
    const label = name && _jsxs("span", { className: "json-name", children: [name, ": "] });
    const at = path.join(".");
    if ("text" in value)
        return _jsxs("li", { "data-at": at, children: [label, _jsx("span", { className: "json-" + value.kind, children: shown(value) })] });
    const { members } = value;
    return _jsxs("li", { children: [_jsxs("button", { className: "json-node", "data-at": at, "aria-expanded": opened, onClick: () => setOpened(!opened), children: [_jsx(ChevronRight, {}), label, _jsx("span", { className: "json-size", children: shown(value) })] }), opened && _jsxs("ul", { children: [from > 0 && _jsx("li", { children: _jsxs(Button, { size: "xs", variant: "ghost", onClick: () => setRange([Math.max(0, from - STEP), to]), children: ["Show earlier (", from, ")"] }) }), members.slice(from, to).map((member, k) => {
                        // By place: an object can have a key twice.
                        const i = from + k;
                        const [name, value] = Array.isArray(member) ? member : [String(i), member];
                        return _jsx(Node, { name: name, value: value, path: [...path, i], goal: wanted === i ? goal : undefined }, i);
                    }), members.length > to && _jsx("li", { children: _jsxs(Button, { size: "xs", variant: "ghost", onClick: () => setRange([from, to + STEP]), children: ["Show more (", members.length - to, ")"] }) })] })] });
}
/** The tree draws what is open. ⌘F finds in all of it, and opens the way to what it found. */
function Values({ value }) {
    const list = useRef(null);
    const nodes = useRef(undefined);
    const [goal, setGoal] = useState();
    const all = () => {
        if (nodes.current?.of !== value)
            nodes.current = { of: value, all: allNodes(value) };
        return nodes.current.all;
    };
    useFind(list, {
        texts: () => all().map(({ name, value }) => (name && name + ": ") + shown(value)),
        element: (index) => list.current?.querySelector(`[data-at="${pathTo(all(), index).join(".")}"]`),
        reveal: (index) => setGoal({ path: pathTo(all(), index) }),
    });
    return _jsx("ul", { ref: list, className: "json text-code", children: _jsx(Node, { name: "", value: value, open: true, goal: goal }) });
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
    return _jsx(Values, { value: parsed.value });
}
export const json = { id: "json", look: "Tree", read: "text", shows: endsIn("json"), Body: Tree };
