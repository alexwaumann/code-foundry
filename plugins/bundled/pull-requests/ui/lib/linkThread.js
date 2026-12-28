import { jsx as _jsx, Fragment as _Fragment, jsxs as _jsxs } from "react/jsx-runtime";
import { DropdownMenuItem, DropdownMenuItemContent as Content, DropdownMenuLabel, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger } from "@cf/ui";
import { Check, LoaderCircle } from "@cf/icons";
import { useState } from "react";
import { useResource, view } from "@cf/view";
import { ended } from "./feedback.js";
import { linksPullRequest, spaceThreads } from "./threads.js";
const tabs = { select: ["currentSpaceId", "spaces.id", "spaces.root"] };
const rows = { select: ["items.id", "items.name", "items.linkedPullRequests"] };
/**
 * This pull request → Link to thread, as the app's own menu had it: the threads with a tab in the
 * space on screen, each by name, ticked when it links the pull request already. Picking an
 * unticked one links it (thread.pr.link with the thread), its row spinning while the menu stays,
 * until the app answers, which it does once the thread shows the link: the menu then closes. A
 * ticked one is inert, as there is no unlink. With no thread tab in the space the item says so and
 * opens nothing. Read only while the ⋯ menu is open, which is when this is drawn.
 */
export function LinkToThread({ target, onLinked, onFailed }) {
    const layout = useResource("layout.get", {}, tabs);
    const ids = spaceThreads(layout.data);
    const threads = useResource("thread.list", ids.length ? { thread: ids } : null, rows);
    const [linking, setLinking] = useState("");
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
    return _jsxs(DropdownMenuSub, { children: [_jsx(DropdownMenuSubTrigger, { disabled: !ids.length, children: _jsx(Content, { title: "Link to thread", hint: layout.data && !ids.length ? "No threads open in this space" : undefined }) }), _jsxs(DropdownMenuSubContent, { className: "link-threads", children: [_jsx(DropdownMenuLabel, { children: "Threads open in this space" }), ids.map(id => {
                        const thread = threads.data?.items.find(t => t.id === id);
                        const linked = linksPullRequest(thread?.linkedPullRequests, target);
                        return _jsxs(DropdownMenuItem, { "data-thread": id, "aria-disabled": linked || !!linking || undefined, "aria-busy": linking === id || undefined, onSelect: e => { e.preventDefault(); if (!linked)
                                void link(id); }, children: [_jsx("span", { className: "thread-name", children: thread?.name || id }), linking === id ? _jsx(LoaderCircle, { className: "spin", "aria-hidden": true }) :
                                    linked && _jsxs(_Fragment, { children: [_jsx(Check, { className: "linked", "aria-hidden": true }), _jsx("span", { className: "sr-only", children: "Linked" })] })] }, id);
                    })] })] });
}
