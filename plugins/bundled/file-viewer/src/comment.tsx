import { useState, type FormEvent } from "react";
import { Button, Input } from "@cf/ui";
import { useDraft, view, type LineRange } from "@cf/view";
import { quoteLines } from "./quote.js";

/** A comment on the selected lines, for the message the reader is writing to the tab's thread. */
export function Comment({ path, text, lines }: { path: string; text: string; lines: LineRange }) {
  const [words, setWords] = useDraft("comment", "");
  const [note, setNote] = useState("");
  const add = async (e: FormEvent) => {
    e.preventDefault();
    const result = await view.invoke("composer.stage", { text: quoteLines(path, text, lines, words) });
    // The thread may be behind another tab. The words stay, to be added once it is shown.
    if (result.ok && !result.asked && result.data?.staged) { setWords(""); setNote("Added to the message"); }
    else setNote(result.ok ? "Show the thread first, then add it again" : result.error);
  };
  const where = lines.start === lines.end ? `line ${lines.start}` : `lines ${lines.start}–${lines.end}`;
  return <form className="comment" onSubmit={(e) => void add(e)}>
    <Input aria-label={`Comment on ${where}`} placeholder={`Comment on ${where}`} value={words} maxLength={4000}
      onChange={(e) => { setWords(e.target.value); setNote(""); }} />
    {note && <span role="status" className="text-caption-sm">{note}</span>}
    <Button type="submit" size="sm">Add to message</Button>
  </form>;
}
