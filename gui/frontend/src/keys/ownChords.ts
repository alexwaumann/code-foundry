/**
 * The chords that a part of the shell takes with a listener of its own, not a command or a view
 * action: ⌘L opens the floating composer. A chord from a page runs one as the keymap's would
 * (keys/frameKeys.ts frameChordRuns), and the keymap knows nothing of it. Each part says which
 * chord it takes while its listener is on.
 */
import { normalizeChord } from "./chord";

const taken = new Map<string, number>();

/** `chord` is taken by a listener of the caller's own until the function returned is called. */
export function takeOwnChord(chord: string): () => void {
  const key = normalizeChord(chord) ?? chord;
  taken.set(key, (taken.get(key) ?? 0) + 1);
  let given = false;
  return () => {
    if (given) return;
    given = true;
    const n = (taken.get(key) ?? 1) - 1;
    if (n > 0) taken.set(key, n);
    else taken.delete(key);
  };
}

/** Whether a listener of the shell's own takes `chord` now. */
export function ownChordTaken(chord: string): boolean {
  return taken.has(normalizeChord(chord) ?? chord);
}
