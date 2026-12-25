import { jsx as _jsx } from "react/jsx-runtime";
import { useCallback } from "react";
import { Mermaid } from "@cf/view";
import { endsIn } from "./kind.js";
/** The diagram fitted to the tab, scrolling when it is larger; the parser's message with a way to the source. */
function Diagram({ content, onDetails, onSource }) {
    const details = useCallback(({ name, nodes }) => {
        onDetails([name, nodes === null ? null : `${String(nodes)} ${nodes === 1 ? "node" : "nodes"}`].filter(Boolean).join(" · "));
    }, [onDetails]);
    return _jsx("div", { className: "diagram", children: _jsx("div", { children: _jsx(Mermaid, { text: content.text, onSource: onSource, onDetails: details }) }) });
}
export const mermaid = { id: "mermaid", look: "Diagram", read: "text", shows: endsIn("mmd", "mermaid"), fills: true, Body: Diagram };
