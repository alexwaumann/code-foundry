import { Reply } from "lucide-react";
import { plainText } from "@/components/thread/cite/citeDom";
import { Button } from "@/components/ui/button";
import { Tip } from "@/components/ui/tooltip";
import { messageQuote, workQuote } from "@/ember/lib/emberReply";
import { replyWith } from "./replyWith";

/** A message's rendered words (the quote a selection of all of it would make); the item's own text when it is not on screen. */
function renderedText(from: Element, itemId: string, fallback: string): string {
  const root = from.closest(".cf-ember-entry")?.querySelector(`[data-cite-item="${CSS.escape(itemId)}"]`);
  return root ? plainText(root).text : fallback;
}

/** Reply on a message: beside its Copy, shown on hover and keyboard focus (ember-journal.css). */
export function ReplyToMessage({ threadId, itemId, text }: { threadId: string; itemId: string; text: string }) {
  return (
    <Tip label="Reply">
      <button type="button" className="ib" aria-label="Reply" data-testid="ember-reply"
        onClick={(e) => { replyWith(threadId, messageQuote(threadId, itemId, renderedText(e.currentTarget, itemId, text))); }}>
        <Reply aria-hidden />
      </button>
    </Tip>
  );
}

/** Reply on a result card or a request: its title and id, quoted from the reply it sits under. */
export function ReplyToWork({ threadId, itemId, kind, id, name, onReply }: {
  threadId: string;
  itemId: string;
  kind: "task" | "request";
  id: string;
  /** Its title. */
  name: string;
  /** Before the quote goes in: a dialog closes. */
  onReply?: () => void;
}) {
  return (
    <Button type="button" variant="ghost" size="xs" data-testid="ember-reply-work" aria-label={"Reply to " + name}
      onClick={() => {
        onReply?.();
        replyWith(threadId, workQuote(threadId, itemId, { kind, id, title: name }));
      }}><Reply aria-hidden />Reply</Button>
  );
}
