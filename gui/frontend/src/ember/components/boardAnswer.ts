import type { CardAsk } from "@/ember/lib/ember";
import { emberQuestionsShown, showEmberQuestion } from "@/ember/stores/emberAsk";
import { openNeedsPopup } from "@/stores/needs";
import { openThread } from "@/stores/openThread";

/**
 * Answer on a Board card that needs the user. While Ember's chat is on screen with its
 * questions above the composer (EmberAsk), the asking worker's question comes to the front
 * there. Otherwise its request opens in the Needs you popup, else the thread opens (the
 * worker, or the lead whose unlisted team member asks: no request is known for it). The one
 * place that says where Answer goes.
 */
export function answerAsk(ask: CardAsk, requestId: string | null): void {
  if (ask.worker && emberQuestionsShown()) showEmberQuestion(ask.worker);
  else if (requestId) openNeedsPopup(ask.worker, null, requestId);
  else openThread(ask.worker || ask.thread);
}
