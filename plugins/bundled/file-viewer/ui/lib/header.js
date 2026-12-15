import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
import { Check, ClipboardCopy, Copy, FolderOpen, Pencil, RefreshCw, SquareArrowOutUpRight, WrapText } from "@cf/icons";
import { useEffect, useState } from "react";
import { Button, RadioGroup, RadioGroupChoice, Tip } from "@cf/ui";
import { copyText } from "@cf/view";
export function IconButton({ icon: Icon, label, pressed, onClick }) {
    return _jsx(Tip, { label: label, children: _jsx(Button, { variant: "ghost", size: "icon-xs", className: "icon", "aria-label": label, "aria-pressed": pressed, onClick: onClick, children: _jsx(Icon, {}) }) });
}
function CopyButton({ icon, label, text }) {
    const [copied, setCopied] = useState(false);
    useEffect(() => {
        if (!copied)
            return;
        const back = setTimeout(() => setCopied(false), 1500);
        return () => clearTimeout(back);
    }, [copied]);
    return _jsx(IconButton, { icon: copied ? Check : icon, label: copied ? "Copied" : label, onClick: () => void copyText(text).then(setCopied) });
}
export function Header({ icon: Icon, name, folder, path, text, look, source, onSource, wrap, onWrap, onRefresh, onEdit, onEditor, onFinder, children }) {
    return _jsxs("header", { children: [_jsxs("div", { className: "row", children: [_jsx(Icon, { className: "file-icon" }), _jsx(Tip, { label: path, align: "start", children: _jsxs("span", { className: "path", children: [_jsx("strong", { className: "text-body", children: name }), _jsx("span", { className: "text-caption-sm", children: folder })] }) }), _jsx(CopyButton, { icon: Copy, label: "Copy path", text: path }), text !== null && _jsx(CopyButton, { icon: ClipboardCopy, label: "Copy contents", text: text }), onEdit && _jsx(IconButton, { icon: Pencil, label: "Edit", onClick: onEdit }), _jsx(IconButton, { icon: SquareArrowOutUpRight, label: "Open in editor", onClick: onEditor }), _jsx(IconButton, { icon: FolderOpen, label: "Show in Finder", onClick: onFinder }), _jsx(IconButton, { icon: RefreshCw, label: "Refresh", onClick: onRefresh })] }), _jsxs("div", { className: "row", children: [look && _jsxs(RadioGroup, { variant: "segmented", size: "sm", "aria-label": "Show as", value: source ? "source" : "look", onValueChange: (v) => onSource(v === "source"), children: [_jsx(RadioGroupChoice, { value: "look", children: look }), _jsx(RadioGroupChoice, { value: "source", children: "Source" })] }), _jsx("span", { className: "details text-caption-sm", children: children }), wrap !== null && _jsx(IconButton, { icon: WrapText, label: "Wrap lines", pressed: wrap, onClick: () => onWrap(!wrap) })] })] });
}
