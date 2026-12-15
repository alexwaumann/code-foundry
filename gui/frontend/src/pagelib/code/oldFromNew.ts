import { SPLIT_WITH_NEWLINES, type FileDiffMetadata } from "@pierre/diffs";

const splitLines = (s: string): string[] => (s === "" ? [] : s.split(SPLIT_WITH_NEWLINES));

/** A hunk side's first line index: a zero-length side ("-5,0") sits after line 5, i.e. at index 5. */
const sideStart = (start: number, count: number): number => (count === 0 ? start : start - 1);

/**
 * The old side of a file, rebuilt from its new side and the patch: the unchanged runs
 * between hunks come from the new file, each hunk's old lines (context and deletions)
 * from the patch. Exactly the file the diff was computed against (GitHub's merge base),
 * which the base branch's tip need not be. Null when the new file does not match the
 * patch (another commit, or a cut copy).
 */
export function oldFromNew(fd: FileDiffMetadata, newContents: string): string | null {
  const neu = splitLines(newContents);
  const old: string[] = [];
  let at = 0;
  for (const h of fd.hunks) {
    const start = sideStart(h.additionStart, h.additionCount);
    if (start < at || start + h.additionCount > neu.length) return null;
    old.push(...neu.slice(at, start));
    if (old.length !== sideStart(h.deletionStart, h.deletionCount)) return null;
    for (let i = 0; i < h.additionCount; i++) {
      if (neu[start + i] !== fd.additionLines[h.additionLineIndex + i]) return null;
    }
    old.push(...fd.deletionLines.slice(h.deletionLineIndex, h.deletionLineIndex + h.deletionCount));
    at = start + h.additionCount;
  }
  old.push(...neu.slice(at));
  return old.join("");
}
