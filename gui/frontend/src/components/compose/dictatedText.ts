import { Extension } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import { Plugin, PluginKey, type EditorState, type Transaction } from "@tiptap/pm/state";
import { LEAF_CHAR } from "@/lib/completion";
import { dictationCorrections, editDictated, landDictated, type DictatedText, type DictationCorrection } from "@/lib/dictatedText";

/**
 * What a transaction is to the dictated texts, when it is not the user's typing: a phrase that lands,
 * something neither typed nor pasted (`foreign`), or the list itself (none, when the document was replaced).
 */
type DictatedMeta = { said: string } | { foreign: true } | { set: readonly DictatedText[] };

export const dictatedTextKey = new PluginKey<readonly DictatedText[]>("dictatedText");

export const FOREIGN_TEXT: DictatedMeta = { foreign: true };
export const NOTHING_DICTATED: DictatedMeta = { set: [] };

export function saidMeta(said: string): DictatedMeta {
  return { said };
}

export function dictatedMeta(set: readonly DictatedText[]): DictatedMeta {
  return { set };
}

/** The prompt's dictated texts (lib/dictatedText.ts), mapped through every transaction: undo and redo are edits like others. */
export const DictatedTexts = Extension.create({
  name: "dictatedText",
  addProseMirrorPlugins() {
    return [new Plugin<readonly DictatedText[]>({ key: dictatedTextKey, state: { init: () => [], apply } })];
  },
});

function apply(tr: Transaction, texts: readonly DictatedText[]): readonly DictatedText[] {
  const meta = tr.getMeta(dictatedTextKey) as DictatedMeta | undefined;
  if (meta && "set" in meta) return meta.set;
  let out = texts;
  for (const map of tr.mapping.maps) {
    // The ranges of one step, each with its place in the document as the ones before it left it.
    map.forEach((from, to, newFrom, newTo) => {
      const edit = { from: newFrom, to: newFrom + (to - from), size: newTo - newFrom };
      out = meta && "said" in meta ? landDictated(out, edit, meta.said) : editDictated(out, edit, meta !== undefined);
    });
  }
  return out;
}

/** What the user corrected in the prompt so far. */
export function promptCorrections(state: EditorState): DictationCorrection[] {
  return dictationCorrections(dictatedTextKey.getState(state) ?? [], (from, to) => read(state.doc, from, to));
}

function read(doc: PMNode, from: number, to: number): string {
  return doc.textBetween(from, to, "\n", LEAF_CHAR);
}
