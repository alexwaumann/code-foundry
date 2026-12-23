/**
 * Which parts of a composer's text dictation wrote, followed through the edits made since, so a
 * send can say what the user corrected (docs/notes/dictation-corrections.md). Positions are the
 * composer's own: ProseMirror's in a prompt (compose/dictatedText.ts), offsets in a plain field
 * (compose/useDictatedField.ts).
 *
 * What the user types or pastes in a dictated text, or right at one of its ends, belongs to it: a
 * word at its end is corrected by deleting it and typing there. What replaces it together with
 * something beside it does not.
 */

interface Range {
  from: number;
  to: number;
}

/** A text dictation wrote: what it wrote, and where what became of it stands. */
export interface DictatedText extends Range {
  said: string;
  /** The parts of it that were neither dictated with it nor typed: a path, a slash command, another phrase. */
  foreign: readonly Range[];
}

/** `from`..`to` was replaced with `size` characters. */
export interface TextEdit extends Range {
  size: number;
}

/** A dictated text as it was written and as the user left it. */
export interface DictationCorrection {
  written: string;
  edited: string;
}

/** Phrases that follow each other are one text up to this length: the words of a sentence are said in several. */
const MAX_SAID = 2_000;

/** Stands for a foreign part in an edited text, as a tag does (lib/completion LEAF_CHAR): nothing is learned from it. */
const FOREIGN = "\uFFFC";

/** r after e, without anything e put in. Null when e replaced all of it and more. */
function shift(r: Range, e: TextEdit): Range | null {
  const by = e.size - (e.to - e.from);
  if (e.to <= r.from) return { from: r.from + by, to: r.to + by };
  if (e.from >= r.to) return r;
  if (e.from >= r.from && e.to <= r.to) return { from: r.from, to: r.to + by };
  if (e.from < r.from && e.to > r.to) return null;
  return e.from < r.from ? { from: e.from + e.size, to: r.to + by } : { from: r.from, to: e.from };
}

function shiftForeign(foreign: readonly Range[], e: TextEdit): Range[] {
  return foreign.flatMap((f) => {
    const typedOver = e.to > e.from && e.from <= f.from && e.to >= f.to;
    const at = typedOver ? null : shift(f, e);
    return at && at.to > at.from ? [at] : [];
  });
}

const within = (e: TextEdit, r: Range) => e.from >= r.from && e.to <= r.to;

/** The dictated texts after an edit. `foreign`: neither typed nor pasted. */
export function editDictated(texts: readonly DictatedText[], e: TextEdit, foreign = false): readonly DictatedText[] {
  if (texts.length === 0) return texts;
  return texts.flatMap((t) => {
    const by = e.size - (e.to - e.from);
    const rest = shiftForeign(t.foreign, e);
    if (!within(e, t)) {
      const at = shift(t, e);
      return at ? [{ ...t, ...at, foreign: rest }] : [];
    }
    if (foreign && e.size > 0) rest.push({ from: e.from, to: e.from + e.size });
    return [{ ...t, to: t.to + by, foreign: rest }];
  });
}

/** The dictated texts after a phrase landed as e. Said right after another it continues it; said into one it is foreign there. */
export function landDictated(texts: readonly DictatedText[], e: TextEdit, said: string): readonly DictatedText[] {
  const inserts = e.from === e.to;
  /** Whether the phrase goes into t, or on from it. */
  const joins = (t: DictatedText) =>
    within(e, t) &&
    !(e.from === t.from && (inserts || e.to === t.to)) &&
    !(inserts && e.from === t.to && t.said.length + said.length > MAX_SAID);
  const out = texts.flatMap((t) => {
    if (!within(e, t)) return editDictated([t], e);
    if (joins(t)) return inserts && e.from === t.to ? [{ ...t, to: t.to + e.size, said: t.said + said }] : editDictated([t], e, true);
    if (inserts && e.from === t.to && t.to > t.from) return [t];
    // Before it, or in the place of all of it: that one is gone.
    return inserts && t.to > t.from ? [{ ...t, from: t.from + e.size, to: t.to + e.size, foreign: shiftForeign(t.foreign, e) }] : [];
  });
  return texts.some(joins) ? out : [...out, { from: e.from, to: e.from + e.size, said, foreign: [] }];
}

/** The texts that no longer read as they were written. `read` gives the composer's text between two positions. */
export function dictationCorrections(texts: readonly DictatedText[], read: (from: number, to: number) => string): DictationCorrection[] {
  return texts.flatMap((t) => {
    let edited = "";
    let at = t.from;
    for (const f of [...t.foreign].sort((a, b) => a.from - b.from)) {
      if (f.to <= at) continue;
      edited += read(at, Math.max(at, f.from)) + FOREIGN;
      at = f.to;
    }
    edited += read(at, t.to);
    return edited === t.said || edited.trim() === "" ? [] : [{ written: t.said, edited }];
  });
}

/** The one edit that makes `next` of `text`, in a field that only tells its new text. */
export function editBetween(text: string, next: string): TextEdit {
  const least = Math.min(text.length, next.length);
  let from = 0;
  while (from < least && text[from] === next[from]) from++;
  let end = 0;
  while (end < least - from && text[text.length - 1 - end] === next[next.length - 1 - end]) end++;
  return { from, to: text.length - end, size: next.length - end - from };
}

/** The dictated texts of composers that are not on screen, by draft. */
const kept = new Map<string, { text: string; dictated: readonly DictatedText[] }>();
const MAX_KEPT = 50;

/** Keeps a composer's dictated texts while it is unmounted. */
export function keepDictated(draft: string, text: string, dictated: readonly DictatedText[]): void {
  kept.delete(draft);
  if (dictated.length === 0) return;
  kept.set(draft, { text, dictated });
  const [oldest] = kept.keys();
  if (kept.size > MAX_KEPT && oldest !== undefined) kept.delete(oldest);
}

/** What keepDictated kept, once, unless the draft's text changed meanwhile. */
export function keptDictated(draft: string, text: string): readonly DictatedText[] {
  const k = kept.get(draft);
  kept.delete(draft);
  return k?.text === text ? k.dictated : [];
}
