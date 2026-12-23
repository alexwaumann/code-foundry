import { useCallback, useLayoutEffect, useRef, type RefObject } from "react";
import { dictationCorrections, editBetween, editDictated, keepDictated, keptDictated, landDictated, type DictatedText, type DictationCorrection } from "@/lib/dictatedText";
import { phraseAtCaret, phraseOnOneLine } from "@/lib/dictation";

export interface DictatedField {
  /** A phrase at the caret, or at the end of the text; the caret goes after it. */
  insert: (phrase: string) => void;
  /** The user's edit: the field's new text, from its onChange. */
  edit: (next: string) => void;
  /** What the user corrected in the dictated text. Told once: the send took the text. */
  takeCorrections: () => DictationCorrection[];
}

/**
 * Dictation into a plain field (an input or a textarea whose owner holds its text): where a phrase
 * lands, and which parts of the text were dictated (lib/dictatedText.ts). A text that comes from
 * neither `insert` nor `edit` is the owner's, and nothing in it was dictated. `draft` names the text,
 * for a field that closes and comes back with it.
 *
 * `oneLine`: the search field. A spoken line break is a space there, and it is the only field with a
 * caret to go by when the keyboard is elsewhere: it had the keyboard since it opened.
 */
export function useDictatedField(
  field: RefObject<HTMLInputElement | HTMLTextAreaElement | null>,
  { draft, text, setText, oneLine = false }: { draft: string; text: string; setText: (text: string) => void; oneLine?: boolean },
): DictatedField {
  // Ahead of the render: a phrase, and Send's wait for it, do not wait for one.
  const now = useRef({ text, dictated: [] as readonly DictatedText[] });
  const owner = useRef(setText);
  const caretAfter = useRef<number | null>(null);

  useLayoutEffect(() => {
    owner.current = setText;
    if (text !== now.current.text) now.current = { text, dictated: [] };
  });

  useLayoutEffect(() => {
    const dictated = keptDictated(draft, now.current.text);
    if (dictated.length > 0) now.current = { ...now.current, dictated };
    return () => {
      keepDictated(draft, now.current.text, now.current.dictated);
    };
  }, [draft]);

  useLayoutEffect(() => {
    const at = caretAfter.current;
    caretAfter.current = null;
    const el = field.current;
    if (at !== null && el && (oneLine || document.activeElement === el)) el.setSelectionRange(at, at);
  }, [text, field, oneLine]);

  const insert = (phrase: string) => {
    const el = field.current;
    const { text: value, dictated } = now.current;
    const caret = el && (oneLine || document.activeElement === el) ? el : null;
    const from = caret?.selectionStart ?? value.length;
    const to = caret?.selectionEnd ?? from;
    const lineStart = value.lastIndexOf("\n", from - 1) + 1;
    const nl = value.indexOf("\n", to);
    const said = phraseAtCaret(oneLine ? phraseOnOneLine(phrase) : phrase, value.slice(lineStart, from), value.slice(to, nl === -1 ? undefined : nl));
    if (said === "") return;
    const next = value.slice(0, from) + said + value.slice(to);
    now.current = { text: next, dictated: landDictated(dictated, { from, to, size: said.length }, said) };
    caretAfter.current = from + said.length;
    owner.current(next);
  };

  const edit = useCallback((next: string) => {
    now.current = { text: next, dictated: editDictated(now.current.dictated, editBetween(now.current.text, next)) };
    owner.current(next);
  }, []);

  const takeCorrections = useCallback(() => {
    const { text: value, dictated } = now.current;
    now.current = { text: value, dictated: [] };
    return dictationCorrections(dictated, (from, to) => value.slice(from, to));
  }, []);

  return { insert, edit, takeCorrections };
}
