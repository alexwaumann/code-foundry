import { jsx as _jsx, jsxs as _jsxs, Fragment as _Fragment } from "react/jsx-runtime";
import { createContext, useContext, useRef, useState } from "react";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuSub, ContextMenuSubContent, ContextMenuSubTrigger, ContextMenuTrigger, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger, Tip, cn, } from "@cf/ui";
import { ChevronRight, Ellipsis, Folder, SquareArrowOutUpRight } from "@cf/icons";
import { FINDER } from "./actions.js";
import { useApps } from "./data.js";
const PARTS = {
    context: { Item: ContextMenuItem, Separator: ContextMenuSeparator, Sub: ContextMenuSub, SubTrigger: ContextMenuSubTrigger, SubContent: ContextMenuSubContent },
    dropdown: { Item: DropdownMenuItem, Separator: DropdownMenuSeparator, Sub: DropdownMenuSub, SubTrigger: DropdownMenuSubTrigger, SubContent: DropdownMenuSubContent },
};
const PickContext = createContext({ kind: "context", pick: (run) => run(), close: (run) => run() });
/** The menu's item, of the kind of menu it is in: for a part drawn in a sub menu. */
export function MenuItem({ children, onSelect, className }) {
    const { kind, pick } = useContext(PickContext);
    const { Item } = PARTS[kind];
    return _jsx(Item, { className: className, onSelect: () => pick(onSelect), children: children });
}
/** The menu's parts (a context menu's or a dropdown's) and its pick: for a part drawn in a sub menu. */
export function useMenuParts() {
    const { kind, pick } = useContext(PickContext);
    return { ...PARTS[kind], pick };
}
function Entries({ entries }) {
    const { kind, pick } = useContext(PickContext);
    const { Item, Separator, Sub, SubTrigger, SubContent } = PARTS[kind];
    return entries.map((e, i) => {
        if (e === "separator")
            return _jsx(Separator, {}, i);
        if (!("kind" in e)) {
            return (_jsxs(Item, { variant: e.destructive ? "destructive" : "default", disabled: e.disabled, onSelect: () => pick(e.onSelect), children: [e.label, e.badge !== undefined && _jsx("span", { className: "ml-auto pl-4 text-caption tabular-nums", children: e.badge })] }, i));
        }
        if (e.kind === "open-in")
            return _jsx(OpenInSplitItem, { target: e.target }, i);
        return (_jsxs(Sub, { children: [_jsx(SubTrigger, { children: e.label }), _jsx(SubContent, { className: "menu-sub", children: e.children })] }, i));
    });
}
function usePick(kind) {
    const picked = useRef(null);
    const [value] = useState(() => ({
        kind,
        pick: (run) => { picked.current = run; },
        close: (run, from) => {
            picked.current = run;
            from.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
        },
    }));
    const flush = () => {
        const run = picked.current;
        picked.current = null;
        run?.();
    };
    return [value, flush];
}
/** Gives the keyboard back to the page's list when nothing else took it. */
function backToList(from, also) {
    const active = document.activeElement;
    if (!active || active === document.body || active === also)
        from?.closest("[data-focus-root]")?.focus({ preventScroll: true });
}
/** A row's right-click menu; opening it puts the cursor on the row. `entries` is read as it opens. */
export function RowMenu({ entries, onOpen, children, className }) {
    const trigger = useRef(null);
    const [pick, flush] = usePick("context");
    const [open, setOpen] = useState(false);
    return (_jsxs(ContextMenu, { modal: false, onOpenChange: (o) => { setOpen(o); if (o)
            onOpen(); }, children: [_jsx(ContextMenuTrigger, { asChild: true, children: _jsx("div", { ref: trigger, "data-row-menu": "", className: className, children: children }) }), _jsx(ContextMenuContent, { className: "menu", onKeyDown: (e) => e.stopPropagation(), onClick: (e) => e.stopPropagation(), onDoubleClick: (e) => e.stopPropagation(), onCloseAutoFocus: (e) => {
                    e.preventDefault();
                    backToList(trigger.current);
                    flush();
                }, children: _jsx(PickContext.Provider, { value: pick, children: open && _jsx(Entries, { entries: entries() }) }) })] }));
}
/** A ⋯ button and its dropdown: "md" for a page's title block, "sm" for a row. */
export function Overflow({ label, entries, size = "sm", className }) {
    const trigger = useRef(null);
    const [pick, flush] = usePick("dropdown");
    return (_jsxs(DropdownMenu, { modal: false, children: [_jsx(Tip, { label: label, children: _jsx(DropdownMenuTrigger, { asChild: true, children: _jsx("button", { ref: trigger, type: "button", tabIndex: -1, "aria-label": label, className: cn("overflow-trigger flex shrink-0 items-center justify-center rounded-md text-cf-text-muted", size === "md" ? "size-7 md" : "size-6", className), onClick: (e) => e.stopPropagation(), onDoubleClick: (e) => e.stopPropagation(), children: _jsx(Ellipsis, {}) }) }) }), _jsx(DropdownMenuContent, { align: "end", className: "menu", onKeyDown: (e) => e.stopPropagation(), onClick: (e) => e.stopPropagation(), onDoubleClick: (e) => e.stopPropagation(), onCloseAutoFocus: (e) => {
                    e.preventDefault();
                    backToList(trigger.current, trigger.current);
                    flush();
                }, children: _jsx(PickContext.Provider, { value: pick, children: _jsx(Entries, { entries: entries }) }) })] }));
}
/** An installed app's icon, or `Fallback` when it has none. */
function AppIcon({ app, fallback: Fallback }) {
    if (!app?.icon)
        return _jsx(Fallback, { "aria-hidden": true });
    return (_jsx("svg", { viewBox: "0 0 64 64", width: 16, height: 16, "aria-hidden": true, className: "shrink-0", children: _jsx("image", { href: app.icon, width: 64, height: 64 }) }));
}
export function FinderIcon() {
    const finder = useApps().find((a) => a.bundleId === FINDER);
    return _jsx(AppIcon, { app: finder, fallback: Folder });
}
/** Finder, the installed editors with their icons, then Terminal. */
function OpenInList({ target }) {
    const apps = useApps();
    const terminal = target.terminal;
    return (_jsxs(_Fragment, { children: [_jsxs(MenuItem, { onSelect: target.reveal, children: [_jsx(FinderIcon, {}), "Finder"] }), apps.filter((a) => a.bundleId !== FINDER).map((a) => (_jsxs(MenuItem, { onSelect: () => target.openWith(a.bundleId), children: [_jsx(AppIcon, { app: a, fallback: SquareArrowOutUpRight }), a.name] }, a.bundleId))), terminal && (_jsxs(_Fragment, { children: [_jsx(Separator, {}), _jsx(MenuItem, { onSelect: terminal, children: "Terminal" })] }))] }));
}
function Separator() {
    const { Separator } = PARTS[useContext(PickContext).kind];
    return _jsx(Separator, {});
}
const onMore = (t) => t instanceof Element && t.closest("[data-open-in-more]") !== null;
/**
 * "Open in Finder" as a split item: a click (or Enter, Space) reveals the folder and closes the
 * menu; its › block at the right opens the Open in list (hover there, a click, or ArrowRight).
 */
function OpenInSplitItem({ target }) {
    const ctx = useContext(PickContext);
    const { Sub, SubTrigger, SubContent } = PARTS[ctx.kind];
    const [open, setOpen] = useState(false);
    const reveal = (from) => {
        if (!open)
            return ctx.close(target.reveal, from);
        // A submenu still open would take the Escape that closes the menu: close it first.
        setOpen(false);
        requestAnimationFrame(() => ctx.close(target.reveal, from));
    };
    return (_jsxs(Sub, { open: open, onOpenChange: setOpen, children: [_jsxs(SubTrigger, { chevron: false, className: "open-in-item", onPointerMove: (e) => {
                    if (e.pointerType !== "mouse" || onMore(e.target))
                        return;
                    e.preventDefault();
                    if (open)
                        setOpen(false);
                    if (document.activeElement !== e.currentTarget)
                        e.currentTarget.focus({ preventScroll: true });
                }, onClick: (e) => {
                    if (onMore(e.target))
                        return;
                    e.preventDefault();
                    reveal(e.currentTarget);
                }, onKeyDown: (e) => {
                    if (e.target !== e.currentTarget || (e.key !== "Enter" && e.key !== " "))
                        return;
                    e.preventDefault();
                    reveal(e.currentTarget);
                }, children: ["Open in Finder", _jsx("span", { "data-open-in-more": "", className: "open-in-more ml-auto flex shrink-0 items-center justify-center text-cf-text-muted", "aria-hidden": true, children: _jsx(ChevronRight, { className: "size-4" }) })] }), _jsx(SubContent, { className: "menu-open-in", children: _jsx(OpenInList, { target: target }) })] }));
}
/**
 * A Details row's Open in Finder: "Open in Finder" reveals the folder (`compact`: the icon alone,
 * named by its tooltip), its ⋯ opens the Open in list.
 */
export function OpenInSplit({ target, compact }) {
    const more = useRef(null);
    const [pick, flush] = usePick("dropdown");
    return (_jsxs("span", { className: "split inline-flex min-w-0 items-center", children: [_jsx(Tip, { label: compact ? "Open in Finder" : null, children: _jsxs("button", { type: "button", tabIndex: -1, className: "split-main inline-flex min-w-0 items-center gap-1.5 text-body-sm text-cf-text-secondary", "aria-label": "Open in Finder", onClick: target.reveal, children: [_jsx(FinderIcon, {}), !compact && _jsx("span", { className: "truncate", children: "Open in Finder" })] }) }), _jsxs(DropdownMenu, { modal: false, children: [_jsx(Tip, { label: "Open in\u2026", children: _jsx(DropdownMenuTrigger, { asChild: true, children: _jsx("button", { ref: more, type: "button", tabIndex: -1, className: "split-more flex shrink-0 items-center justify-center text-cf-text-muted", "aria-label": "Open in options", children: _jsx(Ellipsis, { "aria-hidden": true }) }) }) }), _jsx(DropdownMenuContent, { align: "end", className: "menu-open-in", onKeyDown: (e) => e.stopPropagation(), onCloseAutoFocus: (e) => {
                            e.preventDefault();
                            backToList(more.current, more.current);
                            flush();
                        }, children: _jsx(PickContext.Provider, { value: pick, children: _jsx(OpenInList, { target: target }) }) })] })] }));
}
