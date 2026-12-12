import { parsePatchFiles } from "@pierre/diffs";
import { binaryPaths } from "@/lib/patchBinary";

export type PatchBlock =
  | { type: "context"; lines: string[] }
  | { type: "change"; before: string[]; after: string[] };
export interface PatchHunk {
  heading: string;
  /** Zero-based offsets into the original and updated files. */
  oldStart: number;
  newStart: number;
  /** Lines keep their original line endings. */
  blocks: PatchBlock[];
}
export interface PatchFile {
  path: string;
  previousPath: string;
  status: "added" | "deleted" | "modified" | "renamed";
  binary: boolean;
  added: number;
  deleted: number;
  hunks: PatchHunk[];
}

const status = { new: "added", deleted: "deleted", change: "modified", "rename-pure": "renamed", "rename-changed": "renamed" } as const;

/** Use the host parser but keep mutable renderer state and dependencies out of the SDK types. */
export function parse(text: string): PatchFile[] {
  const binary = binaryPaths(text);
  return parsePatchFiles(text).flatMap(p => p.files.map(file => {
    let added = 0;
    let deleted = 0;
    const hunks = file.hunks.map(h => {
      added += h.additionLines;
      deleted += h.deletionLines;
      return {
        heading: h.hunkSpecs?.trimEnd() ?? "",
        oldStart: h.deletionStart - (h.deletionCount ? 1 : 0),
        newStart: h.additionStart - (h.additionCount ? 1 : 0),
        blocks: h.hunkContent.map((block): PatchBlock => {
          const a = block.additionLineIndex;
          const d = block.deletionLineIndex;
          if (block.type === "context") return { type: "context", lines: file.additionLines.slice(a, a + block.lines) };
          return { type: "change", before: file.deletionLines.slice(d, d + block.deletions), after: file.additionLines.slice(a, a + block.additions) };
        }),
      };
    });
    return { path: file.name, previousPath: file.prevName ?? "", binary: binary.has(file.name), status: status[file.type], added, deleted, hunks };
  }));
}
