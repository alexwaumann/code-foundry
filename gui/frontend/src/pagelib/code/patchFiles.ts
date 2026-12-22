/** A patch cut into its files. Each keeps its own part of the text, which `Diff` draws. */
import { fileOf, fileStarts, linesOf, sectionText } from "@/components/files/previews/patch";
import type { DiffFile } from "../Diff";
import { atOnce, inTurns } from "./turns";

const GIT_FILE = /^diff --git /gm;

/** The parts of a patch, one for each file. A part of a git patch is the text as it was, line ends included. */
export function sectionsOf(text: string): { text: string; git: boolean }[] {
  // A line of a hunk starts with its sign, so this one is always a file's first.
  const starts = [...text.matchAll(GIT_FILE)].map((m) => m.index);
  if (starts.length > 0) return starts.map((from, i) => ({ text: text.slice(from, starts[i + 1]), git: true }));
  const lines = linesOf(text);
  if (lines.at(-1) === "") lines.pop();
  return fileStarts(lines).map((from, i, all) => ({ text: sectionText(lines, from, all[i + 1] ?? lines.length), git: false }));
}

/** Reads a patch, a file for each `next()`; the last returns them all. */
export function* patchFiles(text: string): Generator<undefined, DiffFile[]> {
  const files: DiffFile[] = [];
  for (const section of sectionsOf(text)) {
    const file = fileOf(section.text, section.git, "");
    if (file) files.push({ path: file.path, ...(file.prevPath && { oldPath: file.prevPath }), status: file.status, ...(file.mode && { baseMode: file.mode.from, headMode: file.mode.to }), added: file.added, deleted: file.deleted, binary: file.binary, patch: section.text });
    yield;
  }
  return files;
}

/** How long reading a patch may hold up the page before the rest of it waits its turn. */
export const CUT_MS = 50;

/** A patch's files. Null once `wanted` says that they are not any more. */
export async function cutPatch(text: string, wanted: () => boolean): Promise<readonly DiffFile[] | null> {
  const steps = patchFiles(text);
  return atOnce(steps, CUT_MS)?.value ?? inTurns(steps, wanted);
}
