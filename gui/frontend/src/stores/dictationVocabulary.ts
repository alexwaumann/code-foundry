/**
 * The user's dictation vocabulary (docs/notes/dictation-vocabulary.md) while Settings › Dictation
 * shows it: the list from DictationService.WatchVocabulary, held by the rows on screen, and whether
 * the add form is asked for. It is changed by the dictation.vocabulary.* commands.
 */
import { useEffect } from "react";
import { create } from "zustand";
import { watchDictationVocabulary, type DictationTermView } from "@/api/dictation";
import { invalidateOnTransportError } from "@/api/endpoint";
import { runStream } from "@/api/stream";

interface VocabularySlice {
  /** The newest first; null before the daemon's first word. */
  terms: DictationTermView[] | null;
  /** The add form is open, or opens with the page (dictation.vocabulary.add without a term). */
  adding: boolean;
}

export const useDictationVocabularyStore = create<VocabularySlice>()(() => ({ terms: null, adding: false }));

export function setAddingTerm(adding: boolean): void {
  useDictationVocabularyStore.setState({ adding });
}

let holders = 0;
let stopWatch: (() => void) | null = null;

/** Holds the list while mounted. Once nothing shows it, it is forgotten and the form is closed. */
export function useHoldDictationVocabulary(): void {
  useEffect(() => {
    holders++;
    stopWatch ??= runStream<DictationTermView[]>({
      open: (signal) => watchDictationVocabulary(signal),
      onEvent: (terms) => {
        useDictationVocabularyStore.setState({ terms });
      },
      onError: invalidateOnTransportError,
    });
    return () => {
      holders--;
      // After StrictMode's second mount, which would otherwise close a form just asked for.
      queueMicrotask(() => {
        if (holders > 0) return;
        stopWatch?.();
        stopWatch = null;
        useDictationVocabularyStore.setState({ terms: null, adding: false });
      });
    };
  }, []);
}
