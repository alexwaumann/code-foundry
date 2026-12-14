import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
import { Button, DropdownMenu, DropdownMenuTrigger, DropdownMenuContent } from "@cf/ui";
export function ActionMenu({ label, icon, children }) {
    return _jsxs(DropdownMenu, { children: [_jsx(DropdownMenuTrigger, { asChild: true, children: _jsx(Button, { size: "icon-xs", variant: "ghost", className: "menu-trigger", title: label, "aria-label": label, children: icon }) }), _jsx(DropdownMenuContent, { align: "end", "aria-label": label, collisionPadding: 8, className: "pr-actions", children: children })] });
}
