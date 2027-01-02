/**
 * Learn from corrections: a send hands over what the user changed in dictated text, the daemon
 * decides what of it is a word dictation got wrong and puts its spelling in the vocabulary, and a
 * quiet Undo toast names the words (stores/undos.ts). Everything else is silent: an edit that
 * taught nothing, a full list, a daemon that did not answer.
 */
import { createElement } from "react";
import { SpellCheck } from "lucide-react";
import { learnDictationCorrections, type LearnedTermView } from "@/api/dictation";
import type { DictationCorrection } from "@/lib/dictatedText";
import { topModal } from "@/lib/modalFocus";
import { useSettingsStore } from "./settings";
import { offerUndo } from "./undos";

export function learnCorrections(corrections: readonly DictationCorrection[] | undefined): void {
  if (!corrections || corrections.length === 0) return;
  const values = useSettingsStore.getState().snapshot?.values;
  if (values?.["dictation.enabled"] !== "true" || values["dictation.learn_corrections"] !== "true") return;
  // Read as the message goes: a composer in a sheet is in that dialog.
  const madeIn = topModal();
  learnDictationCorrections(corrections).then(
    ({ learned, undo }) => {
      // The undo's label has no words: the words are this answer's, drawn in this toast only.
      if (undo && learned.length > 0) offerUndo(undo, { madeIn, title: learnedTitle(learned), level: "neutral", icon: createElement(SpellCheck) });
    },
    () => undefined,
  );
}

/** Learned “Wails”, or Learned “Wails”, “Zig” and “kubectl”. */
export function learnedTitle(learned: readonly LearnedTermView[]): string {
  const words = [...new Set(learned.map((l) => `“${l.after.spelling}”`))];
  return `Learned ${words.length > 1 ? `${words.slice(0, -1).join(", ")} and ${words.at(-1) ?? ""}` : (words[0] ?? "")}`;
}
