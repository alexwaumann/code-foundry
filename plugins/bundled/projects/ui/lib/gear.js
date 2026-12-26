import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
import { useRef } from "react";
import { Settings } from "@cf/icons";
import { useMenuParts } from "./menus.js";
function onGearTarget(t) {
    return t instanceof Element && t.closest("[data-action-gear]") !== null;
}
/**
 * A Run action item with a second target, a gear at its right end that opens the action's editor.
 * It hovers as two blocks with a 2px seam (style.css .gear-item, .gear-button); the gear shows on
 * the highlighted item only. Radix fires the item's select for a click on the gear too, so the
 * item notes where the click came from and picks between onRun and onGear.
 */
export function GearItem({ icon, label, onRun, onGear }) {
    const { Item, pick } = useMenuParts();
    const fromGear = useRef(false);
    return (_jsxs(Item, { className: "gear-item", onClick: (e) => {
            fromGear.current = onGearTarget(e.target);
        }, onSelect: () => {
            const gear = fromGear.current;
            fromGear.current = false;
            pick(gear ? onGear : onRun);
        }, onKeyDown: (e) => {
            if (e.target !== e.currentTarget || e.key !== "ArrowRight" || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey)
                return;
            e.preventDefault();
            e.currentTarget.querySelector("[data-action-gear]")?.focus();
        }, children: [icon, _jsx("span", { className: "min-w-0 truncate", children: label }), _jsx("button", { type: "button", tabIndex: -1, "aria-label": `Edit ${label}`, "data-action-gear": "", className: "gear-button", onKeyDown: (e) => {
                    if (e.metaKey || e.ctrlKey || e.altKey)
                        return;
                    const item = e.currentTarget.closest("[role=menuitem]");
                    if (e.key === "Enter" || e.key === " ") {
                        // Not the content's typeahead (Space), not the button's own activation (a second click).
                        e.preventDefault();
                        e.stopPropagation();
                        e.currentTarget.click();
                    }
                    else if (e.key === "ArrowLeft") {
                        e.preventDefault();
                        e.stopPropagation();
                        item?.focus();
                    }
                    else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
                        // As from the item: focus it, then let Radix's roving focus take the key there.
                        e.preventDefault();
                        e.stopPropagation();
                        item?.focus();
                        item?.dispatchEvent(new globalThis.KeyboardEvent("keydown", { key: e.key, bubbles: true, cancelable: true }));
                    }
                }, onKeyUp: (e) => {
                    // A button clicks itself on Space's keyup; the keydown already did.
                    if (e.key === " ")
                        e.preventDefault();
                }, children: _jsx(Settings, { "aria-hidden": true, className: "size-3.5 text-current" }) })] }));
}
/** The separator of the menu the part is in. */
export function SubSeparator() {
    const { Separator } = useMenuParts();
    return _jsx(Separator, {});
}
