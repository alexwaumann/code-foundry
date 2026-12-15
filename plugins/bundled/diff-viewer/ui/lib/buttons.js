import { jsx as _jsx } from "react/jsx-runtime";
import { useEffect, useState } from "react";
import { Check } from "@cf/icons";
import { Button, Tip } from "@cf/ui";
import { copyText } from "@cf/view";
export function IconButton({ icon: Icon, label, pressed, onClick }) {
    return _jsx(Tip, { label: label, children: _jsx(Button, { variant: "ghost", size: "icon-xs", className: "icon", "aria-label": label, "aria-pressed": pressed, onClick: onClick, children: _jsx(Icon, {}) }) });
}
export function CopyButton({ icon, label, text }) {
    const [copied, setCopied] = useState(false);
    useEffect(() => {
        if (!copied)
            return;
        const back = setTimeout(() => setCopied(false), 1500);
        return () => clearTimeout(back);
    }, [copied]);
    return _jsx(IconButton, { icon: copied ? Check : icon, label: copied ? "Copied" : label, onClick: () => void copyText(text).then(setCopied) });
}
