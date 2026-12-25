import { useState } from "react";
import { Button } from "@cf/ui";
import { view, type DiffSelection } from "@cf/view";
import { linesOf, staged } from "./quoteText.js";

/** The selected lines, for the message the reader is writing to the tab's thread. */
export function Quote({ selected, compared }: { selected: DiffSelection; compared: string }) {
  const [note, setNote] = useState("");
  const add = async () => {
    const result = await view.invoke("composer.stage", staged(selected, compared));
    // The thread may be behind another tab: the app keeps the lines for its composer until it is shown.
    if (!result.ok) setNote(result.error);
    else setNote(result.data?.shown ? "Added to the message" : "Added to the message; show the thread to see it");
  };
  return <div className="quote">
    <span className="text-caption">{linesOf(selected)}</span>
    <span className="said text-caption-sm" role="status">{note}</span>
    <Button size="sm" onClick={() => void add()}>Add to message</Button>
  </div>;
}
