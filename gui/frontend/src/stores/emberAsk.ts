import { create } from "zustand";

/**
 * The workers' questions above Ember's composer (components/ember/EmberAsk): folded to one
 * line or open, and the question something asked to bring to the front (a live line's
 * click, a Board card's Answer). One resident Ember, so one state.
 */
interface EmberAskState {
  folded: boolean;
  /** The worker whose question to show; `seq` tells a new ask for the same worker from the last. */
  front: { worker: string; seq: number } | null;
}

export const useEmberAskStore = create<EmberAskState>(() => ({ folded: false, front: null }));

/** Opens the questions at this worker's. */
export function showEmberQuestion(worker: string): void {
  useEmberAskStore.setState((s) => ({ folded: false, front: { worker, seq: (s.front?.seq ?? 0) + 1 } }));
}

export function foldEmberQuestions(folded: boolean): void {
  useEmberAskStore.setState({ folded });
}

export function useEmberQuestionsFolded(): boolean {
  return useEmberAskStore((s) => s.folded);
}

export function useEmberQuestionFront(): EmberAskState["front"] {
  return useEmberAskStore((s) => s.front);
}

/** How many places draw the questions now (EmberAsk while Ember's chat is on screen and nothing hides them). */
let places = 0;

/** EmberAsk's, while it is mounted: the questions have a place above Ember's composer. Returns the unregister. */
export function registerEmberQuestions(): () => void {
  places++;
  let done = false;
  return () => {
    if (done) return;
    done = true;
    places--;
  };
}

/** Whether a worker's question brought to the front (showEmberQuestion) shows above Ember's composer now. */
export function emberQuestionsShown(): boolean {
  return places > 0;
}
