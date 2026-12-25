import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
import { useState } from "react";
import { Button } from "@cf/ui";
import { view } from "@cf/view";
import { linesOf, staged } from "./quoteText.js";
/** The selected lines, for the message the reader is writing to the tab's thread. */
export function Quote({ selected, compared }) {
    const [note, setNote] = useState("");
    const add = async () => {
        const result = await view.invoke("composer.stage", staged(selected, compared));
        // The thread may be behind another tab: the app keeps the lines for its composer until it is shown.
        if (!result.ok)
            setNote(result.error);
        else
            setNote(result.data?.shown ? "Added to the message" : "Added to the message; show the thread to see it");
    };
    return _jsxs("div", { className: "quote", children: [_jsx("span", { className: "text-caption", children: linesOf(selected) }), _jsx("span", { className: "said text-caption-sm", role: "status", children: note }), _jsx(Button, { size: "sm", onClick: () => void add(), children: "Add to message" })] });
}
