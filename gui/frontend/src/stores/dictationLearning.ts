/**
 * Learn from corrections (docs/notes/dictation-corrections.md): a send hands over what the user
 * changed in dictated text, the daemon decides what of it is a word dictation got wrong and puts its
 * spelling in the vocabulary, and a quiet toast with Undo says so. Everything else is silent: an
 * edit that taught nothing, a full list, a daemon that did not answer.
 */
import { createElement } from "react";
import { SpellCheck } from "lucide-react";
import { learnDictationCorrections, type LearnedTermView } from "@/api/dictation";
import type { DictationCorrection } from "@/lib/dictatedText";
import { notify } from "@/lib/notify";
import { runCommandForResult } from "./commands";
import { useSettingsStore } from "./settings";

/** The one id these toasts have: a newer one replaces the one showing. */
const TOAST_ID = "dictation-learned";
/** As long as the other Undo toast (stores/putAwayUndo.ts). */
const TOAST_MS = 5000;

export function learnCorrections(corrections: readonly DictationCorrection[] | undefined): void {
  if (!corrections || corrections.length === 0) return;
  const values = useSettingsStore.getState().snapshot?.values;
  if (values?.["dictation.enabled"] !== "true" || values["dictation.learn_corrections"] !== "true") return;
  learnDictationCorrections(corrections).then(
    (learned) => {
      if (learned.length > 0) say(learned);
    },
    () => undefined,
  );
}

function say(learned: readonly LearnedTermView[]): void {
  const words = [...new Set(learned.map((l) => `“${l.spelling}”`))];
  notify({
    level: "neutral",
    id: TOAST_ID,
    icon: createElement(SpellCheck),
    title: `Learned ${words.length > 1 ? `${words.slice(0, -1).join(", ")} and ${words.at(-1) ?? ""}` : (words[0] ?? "")}`,
    action: {
      label: "Undo",
      onClick: () => {
        void undo(learned);
      },
    },
    closable: true,
    duration: TOAST_MS,
  });
}

/** Takes back the newest first: one term may have learned two forms. */
async function undo(learned: readonly LearnedTermView[]): Promise<void> {
  for (const { spelling, before } of [...learned].reverse()) {
    if (before) await runCommandForResult("dictation.vocabulary.edit", { term: spelling, spelling: before.spelling, misheard: before.misheard.join("\n") }, { quiet: true });
    else await runCommandForResult("dictation.vocabulary.remove", { term: spelling }, { quiet: true });
  }
}
