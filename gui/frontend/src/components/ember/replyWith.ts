import { instantCitation } from "@/components/thread/cite/regions";
import type { CitationBody } from "@/lib/citation";
import { focusCiteTarget, visibleThreadDraftKey } from "@/stores/cite";

/**
 * Reply: the message, card or request as a quote chip in the composer on screen, the same
 * chip a selection makes, and the keyboard there. No mode: the quote goes with the next
 * message as any quote does, and the user may remove it.
 */
export function replyWith(threadId: string, body: CitationBody | null): void {
  if (!body) return;
  const key = visibleThreadDraftKey(threadId);
  instantCitation(key, body);
  focusCiteTarget(key);
}
