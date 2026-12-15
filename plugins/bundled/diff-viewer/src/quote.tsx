import { useState } from "react";
import { Button } from "@cf/ui";
import { view, type DiffSelection } from "@cf/view";
import { linesOf, quoteLines } from "./quoteText.js";

/** The selected lines, for the message the reader is writing to the tab's thread. */
export function Quote({ selected, compared }: { selected: DiffSelection; compared: string }) {
  const [note, setNote] = useState("");
  const add = async () => {
    const result = await view.invoke("composer.stage", { text: quoteLines(selected, compared) });
    // The thread may be behind another tab. The lines stay selected, to be added once it is shown.
    if (!result.ok) setNote(result.error);
    else setNote(!result.asked && result.data?.staged ? "Added to the message" : "Show the thread first, then add it again");
  };
  return <div className="quote">
    <span className="text-caption">{linesOf(selected)}</span>
    <span className="said text-caption-sm" role="status">{note}</span>
    <Button size="sm" onClick={() => void add()}>Add to message</Button>
  </div>;
}
