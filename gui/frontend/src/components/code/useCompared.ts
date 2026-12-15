import { useEffect, useMemo, useState } from "react";
import type { FileDiffMetadata } from "@pierre/diffs";
import { compareSides, diffKey } from "@/pagelib/code/compareSides";
import { atOnce, inTurns } from "@/pagelib/code/turns";

/** One side of a diff: a file name (its extension picks the language) and its text. */
export interface CodeSide {
  name: string;
  contents: string;
}

/** How long a comparison may hold up the render that asks for it; most are done well within. */
const AT_ONCE_MS = 50;

interface Comparison {
  name: string;
  steps: ReturnType<typeof compareSides>;
  diff: FileDiffMetadata | null;
}

function begin(oldFile: CodeSide | null, newFile: CodeSide): Comparison {
  const steps = compareSides(oldFile, newFile, diffKey());
  return { name: newFile.name, steps, diff: atOnce(steps, AT_ONCE_MS)?.value ?? null };
}

/**
 * The diff of a file's two sides (null side: the file was not there). Two texts that take
 * longer to compare go on in slices: null meanwhile, or the file's diff before this one.
 */
export function useCompared(oldFile: CodeSide | null, newFile: CodeSide | null): FileDiffMetadata | null {
  const oldName = oldFile?.name;
  const oldText = oldFile?.contents;
  const name = newFile?.name;
  const text = newFile?.contents;
  const now = useMemo(() => (name === undefined || text === undefined ? null : begin(oldName === undefined || oldText === undefined ? null : { name: oldName, contents: oldText }, { name, contents: text })), [oldName, oldText, name, text]);
  // The last comparison that ended.
  const [ended, setEnded] = useState(now);
  if (now?.diff && now !== ended) setEnded(now);
  useEffect(() => {
    if (!now || now.diff) return;
    let live = true;
    void inTurns(now.steps, () => live).then((diff) => {
      if (!diff) return;
      now.diff = diff;
      // Another object: the first render's is the state already, and setting it again draws nothing.
      setEnded({ ...now });
    });
    return () => {
      live = false;
    };
  }, [now]);
  if (!now) return null;
  return now.diff ?? (ended?.name === now.name ? ended.diff : null);
}
