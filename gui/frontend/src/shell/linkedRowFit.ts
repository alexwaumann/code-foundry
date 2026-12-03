/**
 * How the row under a linked tab's strip gives way as its pane narrows
 * (docs/notes/tab-closes-with-thread.md): one rule for the whole row. First the thread's name is
 * cut with an ellipsis, down to NAME_MIN_PX (or its whole width when shorter); then "Closes with
 * thread" drops its words and keeps the switch; only then is the name cut further. The kind
 * ("Pull request of"), the status dot, "· in <space>", a terminal's Reset and the switch never
 * drop. The widths are measured (components/shell/LinkedRow.tsx), not guessed.
 */

/** The width the thread's name keeps before "Closes with thread" drops its words. */
export const NAME_MIN_PX = 64;

/** The row's widths in px. */
export interface LinkedRowWidths {
  /** The row's own width. */
  avail: number;
  /** Everything that never gives way: padding, gaps, the kind, the dot, the space, Reset, the switch. */
  fixed: number;
  /** The thread's name, uncut. */
  name: number;
  /** "Closes with thread" with the space before the switch. */
  words: number;
}

/** What the row shows: the switch's words, and the width the name gets (cut when below `name`). */
export interface LinkedRowFit {
  words: boolean;
  name: number;
  cut: boolean;
}

export function linkedRowFit(w: LinkedRowWidths): LinkedRowFit {
  const room = Math.max(0, w.avail - w.fixed);
  const words = room - w.words >= Math.min(w.name, NAME_MIN_PX);
  const name = Math.min(w.name, Math.max(0, room - (words ? w.words : 0)));
  return { words, name, cut: name < w.name };
}
