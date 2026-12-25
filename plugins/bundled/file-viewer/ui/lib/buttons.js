import { jsx as _jsx } from "react/jsx-runtime";
import { useEffect, useState } from "react";
import { Check } from "@cf/icons";
import { Button, Tip } from "@cf/ui";
import { copyText } from "@cf/view";
/** With `disabled` it does nothing, and its tip can still say why: a disabled button would never show one. */
export function IconButton({ icon: Icon, label, pressed, disabled, onClick }) {
    return _jsx(Tip, { label: label, children: _jsx(Button, { variant: "ghost", size: "icon-xs", className: "icon", "aria-label": label, "aria-pressed": pressed, "aria-disabled": disabled, onClick: disabled ? undefined : onClick, children: _jsx(Icon, {}) }) });
}
/** `text` may be made when it is pressed. */
export function CopyButton({ icon, label, text }) {
    const [copied, setCopied] = useState(false);
    useEffect(() => {
        if (!copied)
            return;
        const back = setTimeout(() => setCopied(false), 1500);
        return () => clearTimeout(back);
    }, [copied]);
    return _jsx(IconButton, { icon: copied ? Check : icon, label: copied ? "Copied" : label, onClick: () => void copyText(typeof text === "string" ? text : text()).then(setCopied) });
}
