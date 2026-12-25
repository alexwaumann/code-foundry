import { useCallback } from "react";
import { Mermaid, type MermaidDetails } from "@cf/view";
import { endsIn, type BodyProps, type Kind } from "./kind.js";

/** The diagram fitted to the tab, scrolling when it is larger; the parser's message with a way to the source. */
function Diagram({ content, onDetails, onSource }: BodyProps) {
  const details = useCallback(({ name, nodes }: MermaidDetails) => {
    onDetails([name, nodes === null ? null : `${String(nodes)} ${nodes === 1 ? "node" : "nodes"}`].filter(Boolean).join(" · "));
  }, [onDetails]);
  return <div className="diagram"><div><Mermaid text={content.text} onSource={onSource} onDetails={details} /></div></div>;
}

export const mermaid: Kind = { id: "mermaid", look: "Diagram", read: "text", shows: endsIn("mmd", "mermaid"), fills: true, Body: Diagram };
