import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
import { useEffect, useMemo, useState } from "react";
import { ArrowLeft, Check, ChevronDown } from "@cf/icons";
import { Button, Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList, Popover, PopoverContent, PopoverTrigger } from "@cf/ui";
import { view } from "@cf/view";
import { IconButton } from "./buttons.js";
import { Layout, LayoutMenu } from "./layout.js";
import { sameSide, sideKey } from "./sides.js";
/** A repository can have thousands, and typing narrows them. */
const MOST = 100;
/** The branches of the project, as they are when the list opens. */
function useRefs(projectId) {
    const [refs, setRefs] = useState([]);
    useEffect(() => {
        const stop = new AbortController();
        void (async () => {
            const names = [];
            for (let after, more = true; more; more = after !== undefined) {
                const part = await view.read("git.branch.list", { project: projectId, ...(after !== undefined && { after }) }, stop);
                if (stop.signal.aborted || !part.ok)
                    return;
                names.push(...part.data.items.map(({ name }) => name));
                after = part.data.next;
                setRefs([...names]);
            }
        })();
        return () => stop.abort();
    }, [projectId]);
    return refs;
}
function Choices({ projectId, value, mergeBase, onPick }) {
    const [query, setQuery] = useState("");
    const refs = useRefs(projectId);
    const typed = query.trim();
    const found = useMemo(() => {
        const wanted = typed.toLowerCase();
        return refs.filter((ref) => ref !== typed && ref.toLowerCase().includes(wanted)).slice(0, MOST);
    }, [refs, typed]);
    const choice = (side, name, note) => _jsxs(CommandItem, { value: sideKey(side), onSelect: () => onPick(side), children: [_jsx("span", { className: "name", children: name }), note && _jsx("span", { className: "note text-caption-sm", children: note }), sameSide(side, value) && _jsx(Check, { className: "picked", "aria-label": "Chosen" })] }, sideKey(side));
    return _jsxs(Command, { shouldFilter: false, children: [_jsx(CommandInput, { placeholder: "Branch, tag or commit", value: query, onValueChange: setQuery }), _jsxs(CommandList, { children: [_jsx(CommandEmpty, { children: "No refs match" }), typed ? choice({ kind: "ref", ref: typed }, typed, "use this") : _jsxs(CommandGroup, { children: [choice({ kind: "working-tree" }, "Working tree"), choice({ kind: "index" }, "Staged"), choice({ kind: "merge-base" }, mergeBase, "merge base"), choice({ kind: "ref", ref: "HEAD" }, "HEAD")] }), found.length > 0 && _jsx(CommandGroup, { heading: "Refs", children: found.map((ref) => choice({ kind: "ref", ref }, ref)) })] })] });
}
function SidePicker(props) {
    const [open, setOpen] = useState(false);
    return _jsxs(Popover, { open: open, onOpenChange: setOpen, children: [_jsx(PopoverTrigger, { asChild: true, children: _jsxs(Button, { variant: "outline", size: "sm", className: "side", "aria-label": `${props.label}: ${props.name}`, children: [_jsx("span", { className: "name", children: props.name }), _jsx(ChevronDown, {})] }) }), _jsx(PopoverContent, { className: "sides", collisionPadding: 8, children: _jsx(Choices, { ...props, onPick: (side) => { setOpen(false); props.onPick(side); } }) })] });
}
/** What is compared, the old side first, and how it is laid out. */
export function CompareBar({ projectId, base, head, names, wide, look, onSides, onAll }) {
    return _jsxs("div", { className: "bar row", children: [_jsx(SidePicker, { label: "Old side", projectId: projectId, value: base, name: names.base, mergeBase: names.mergeBase, onPick: (side) => onSides(side, head) }), _jsx(IconButton, { icon: ArrowLeft, label: "Swap sides", onClick: () => onSides(head, base) }), _jsx(SidePicker, { label: "New side", projectId: projectId, value: head, name: names.head, mergeBase: names.mergeBase, onPick: (side) => onSides(base, side) }), onAll && _jsx(Button, { variant: "ghost", size: "xs", className: "all", onClick: onAll, children: _jsx("span", { className: "name", children: "All changes" }) }), _jsx("span", { className: "space" }), wide ? _jsx(Layout, { look: look }) : _jsx(LayoutMenu, { look: look })] });
}
