import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
import { DropdownMenuItem, DropdownMenuItemContent as Content, DropdownMenuLabel, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger } from "@cf/ui";
import { LoaderCircle } from "@cf/icons";
import { useRef, useState } from "react";
import { useResource, view } from "@cf/view";
import { ended } from "./feedback.js";
import { linksPullRequest, spaceThreads } from "./threads.js";
const tabs = { select: ["currentSpaceId", "spaces.id", "spaces.root"] };
const rows = { select: ["items.id", "items.name", "items.linkedPullRequests"] };
/** The threads' width, and the least gap to the page's edge. */
const WIDTH = 280, EDGE = 8;
/**
 * How far the threads lie over the ⋯ menu, so that they are WIDTH wide (or the page's width) in a
 * page too narrow for both side by side, as a Mac's own submenu does at the screen's edge: 0 where
 * a side has room. The submenu then fits on the side with more room, which the menu picks.
 */
function overlap(trigger) {
    const menu = trigger?.closest("[role=menu]")?.getBoundingClientRect();
    if (!menu)
        return 0;
    const room = Math.max(menu.left, innerWidth - menu.right) - EDGE;
    return Math.max(0, Math.min(WIDTH, innerWidth - 2 * EDGE) - room);
}
/**
 * This pull request → Link to thread, as the app's own menu had it: the threads with a tab in the
 * space on screen, each by name, a muted "Linked" on those that link the pull request already.
 * Picking another links it (thread.pr.link with the thread), its row spinning while the menu
 * stays, until the app answers, which it does once the thread shows the link: the menu then
 * closes. A linked one is inert, as there is no unlink. With no thread tab in the space the item
 * says so and opens nothing. Read only while the ⋯ menu is open, which is when this is drawn.
 * (The palette's Link #142 to a Thread lists every thread instead, the space's first.)
 */
export function LinkToThread({ target, onLinked, onFailed }) {
    const layout = useResource("layout.get", {}, tabs);
    const ids = spaceThreads(layout.data);
    const threads = useResource("thread.list", ids.length ? { thread: ids } : null, rows);
    const [linking, setLinking] = useState("");
    const trigger = useRef(null);
    const [over, setOver] = useState(0);
    async function link(thread) {
        if (linking)
            return;
        setLinking(thread);
        const result = await view.invoke("thread.pr.link", { ...target, thread });
        setLinking("");
        if (result.ok)
            onLinked();
        else if (!ended(result))
            onFailed(result.error);
    }
    return _jsxs(DropdownMenuSub, { onOpenChange: open => { if (open)
            setOver(overlap(trigger.current)); }, children: [_jsx(DropdownMenuSubTrigger, { ref: trigger, disabled: !ids.length, children: _jsx(Content, { title: "Link to thread", hint: layout.data && !ids.length ? "No threads open in this space" : undefined }) }), _jsxs(DropdownMenuSubContent, { className: "link-threads", sideOffset: -over, children: [_jsx(DropdownMenuLabel, { children: "Threads in this space" }), ids.map(id => {
                        const thread = threads.data?.items.find(t => t.id === id);
                        const linked = linksPullRequest(thread?.linkedPullRequests, target);
                        return _jsxs(DropdownMenuItem, { "data-thread": id, "data-linked": linked || undefined, "aria-disabled": linked || !!linking || undefined, "aria-busy": linking === id || undefined, onSelect: e => { e.preventDefault(); if (!linked)
                                void link(id); }, children: [_jsx("span", { className: "thread-name", children: thread?.name || id }), linking === id ? _jsx(LoaderCircle, { className: "spin", "aria-hidden": true }) : linked && _jsx("span", { className: "linked", children: "Linked" })] }, id);
                    })] })] });
}
