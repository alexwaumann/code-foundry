import type { CardAsk } from "@/lib/ember";
import { openNeedsPopup } from "@/stores/needs";
import { openThread } from "@/stores/openThread";

/**
 * Answer on a Board card that needs the user: the asking thread's request in the Needs you popup,
 * else the thread (the worker, or the lead whose unlisted team member asks), as EmberDecision's
 * Review does. The one place that says where Answer goes.
 */
export function answerAsk(ask: CardAsk, requestId: string | null): void {
  if (requestId) openNeedsPopup(ask.worker, null, requestId);
  else openThread(ask.worker || ask.thread);
}
