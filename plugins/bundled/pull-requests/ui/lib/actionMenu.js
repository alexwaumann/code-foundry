import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
import { Button, DropdownMenu, DropdownMenuTrigger, DropdownMenuContent } from "@cf/ui";
/**
 * open and onOpenChange: for a menu that an action closes once it is done, uncontrolled without.
 * onClosed: once it has closed and given the keyboard back to its button, where an item opens a
 * dialog of the page's, so that the dialog takes the keyboard and gives it back there.
 */
export function ActionMenu({ label, icon, children, open, onOpenChange, onClosed }) {
    return _jsxs(DropdownMenu, { open: open, onOpenChange: onOpenChange, children: [_jsx(DropdownMenuTrigger, { asChild: true, children: _jsx(Button, { size: "icon-xs", variant: "ghost", className: "menu-trigger", title: label, "aria-label": label, children: icon }) }), _jsx(DropdownMenuContent, { align: "end", "aria-label": label, collisionPadding: 8, className: "pr-actions", onCloseAutoFocus: onClosed, children: children })] });
}
