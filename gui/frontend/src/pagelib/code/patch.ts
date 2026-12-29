/**
 * A patch's files: a `.patch` / `.diff` text split into one section per file (patchFiles.ts), and
 * what each section holds. Our own parsing is only the splitting; each file's diff is the
 * library's (@pierre/diffs `processFile`), as the Diff part uses it. Pure.
 */
import { processFile, type FileDiffMetadata } from "@pierre/diffs";
import { diffKey } from "./compareSides";

export type PatchFileStatus = "added" | "deleted" | "renamed" | "copied" | "modified";

export interface PatchFile {
  /** The library's metadata; null when nothing in the section parses as a diff. */
  fileDiff: FileDiffMetadata | null;
  path: string;
  /** A rename's or copy's source; "" otherwise. */
  prevPath: string;
  status: PatchFileStatus;
  added: number;
  deleted: number;
  binary: boolean;
  /** A file mode change (`old mode` / `new mode`), with or without content changes. */
  mode: { from: string; to: string } | null;
  /** What shows instead of a diff, when there is none to show ("Binary file"). */
  note: string | null;
  /** What did not parse (a hunk cut short): the section shows what did. */
  problem: string | null;
  /** Rows of the diff when unified. */
  lines: number;
}

const HUNK = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/;

/** The text's lines without their line ends. */
export function linesOf(text: string): string[] {
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i] ?? "";
    if (l.endsWith("\r")) lines[i] = l.slice(0, -1);
  }
  return lines;
}

/**
 * Indexes of the lines that start a file's section. With any `diff --git` line, those; else a
 * `---` line followed by a `+++` line outside a hunk (plain `diff -u`), moved up one line onto a
 * `diff …` command line just above it (`diff -ru`). Hunk bodies are skipped by their counts, so
 * a removed line that reads `-- x` does not start a file.
 */
export function fileStarts(lines: readonly string[], from = 0, to = lines.length): number[] {
  const git: number[] = [];
  for (let i = from; i < to; i++) if ((lines[i] ?? "").startsWith("diff --git ")) git.push(i);
  if (git.length > 0) return git;
  const out: number[] = [];
  let open = false;
  let old = 0;
  let neu = 0;
  for (let i = from; i < to; i++) {
    const l = lines[i] ?? "";
    if (old > 0 || neu > 0) {
      const c = l[0];
      if (c === "\\") continue;
      // An empty line is a context line whose space an editor stripped.
      if (c === " " || l === "") {
        old--;
        neu--;
        continue;
      }
      if (c === "-") {
        old--;
        continue;
      }
      if (c === "+") {
        neu--;
        continue;
      }
      // The hunk was cut short: this line is something else.
      old = 0;
      neu = 0;
    }
    if (l.startsWith("--- ") && (lines[i + 1] ?? "").startsWith("+++ ")) {
      out.push(i > from && (lines[i - 1] ?? "").startsWith("diff ") ? i - 1 : i);
      open = true;
      i++;
      continue;
    }
    if (open && l.startsWith("@@ ")) {
      const m = HUNK.exec(l);
      if (m) {
        old = m[1] === undefined ? 1 : Number(m[1]);
        neu = m[2] === undefined ? 1 : Number(m[2]);
      }
    }
  }
  return out;
}

const STATUS: Record<FileDiffMetadata["type"], PatchFileStatus> = {
  new: "added",
  deleted: "deleted",
  change: "modified",
  "rename-pure": "renamed",
  "rename-changed": "renamed",
};

/** The library's error without its function name: "parsePatchContent: hunk line count mismatch" → "hunk line count mismatch". */
function problemOf(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  return msg.replace(/^[A-Za-z]+:\s*/, "");
}

/**
 * A section with each empty line inside a hunk read as the context line whose space an editor
 * stripped, as git apply and sectionText take it. Every other character stays as it was, line
 * ends too: a git patch's part is kept whole (patchFiles.ts sectionsOf).
 */
export function blankContext(section: string): string {
  // Most sections have no empty line, and a large diff's would be split for nothing.
  if (!section.includes("\n\n") && !section.includes("\n\r\n")) return section;
  const lines = section.split("\n");
  // The line end of the section's last line, after which nothing is a line.
  const end = section.endsWith("\n") ? lines.length - 1 : lines.length;
  let old = 0;
  let neu = 0;
  let mended = false;
  for (let i = 0; i < end; i++) {
    const l = lines[i] ?? "";
    if (old > 0 || neu > 0) {
      const c = l[0];
      if (c === "\\") continue;
      if (c === " " || l === "" || l === "\r") {
        old--;
        neu--;
        if (c !== " ") {
          lines[i] = " " + l;
          mended = true;
        }
        continue;
      }
      if (c === "-" || c === "+") {
        if (c === "-") old--;
        else neu--;
        continue;
      }
      old = 0;
      neu = 0;
    }
    const m = l.startsWith("@@ ") ? HUNK.exec(l) : null;
    if (m) {
      old = m[1] === undefined ? 1 : Number(m[1]);
      neu = m[2] === undefined ? 1 : Number(m[2]);
    }
  }
  return mended ? lines.join("\n") : section;
}

/** One file's section: the library parses it; we add what it leaves out (binary, status of a plain diff, copies). */
export function fileOf(given: string, git: boolean): PatchFile | null {
  const section = blankContext(given);
  const cacheKey = diffKey();
  let problem: string | null = null;
  let fd: FileDiffMetadata | undefined;
  try {
    fd = processFile(section, { cacheKey, isGitDiff: git, throwOnError: true });
  } catch (err) {
    problem = problemOf(err);
    try {
      // Best effort: the library repairs what it can (it logs what it could not).
      fd = processFile(section, { cacheKey, isGitDiff: git, throwOnError: false });
    } catch {
      fd = undefined;
    }
  }
  // The header lines, up to the first hunk.
  const hunkAt = section.indexOf("\n@@ ");
  const head = hunkAt < 0 ? section : section.slice(0, hunkAt);
  const binary = /^(?:Binary files .* differ|GIT binary patch)$/m.test(head);
  if (!fd) {
    const name = /^(?:\+\+\+|---) (?:[ab]\/)?([^\t\n]+)/m.exec(head)?.[1] ?? /^diff --git a\/(\S+)/m.exec(head)?.[1] ?? "";
    return { fileDiff: null, path: name, prevPath: "", status: "modified", added: 0, deleted: 0, binary, mode: null, note: binary ? "Binary file" : "Nothing here parses as a diff", problem: problem ?? "no diff", lines: 0 };
  }
  if (!git) {
    // A plain diff names both sides and says nothing of renames: different names are the
    // same file (`foo.c.orig` and `foo.c`), and /dev/null is the side that is not there.
    const added = /^--- \/dev\/null/m.test(head);
    const deleted = /^\+\+\+ \/dev\/null/m.test(head);
    fd.type = added ? "new" : deleted ? "deleted" : "change";
    fd.prevName = undefined;
  }
  let status = STATUS[fd.type];
  if (status === "renamed" && /^copy from /m.test(head)) status = "copied";
  let added = 0;
  let deleted = 0;
  let lines = 0;
  for (const h of fd.hunks) {
    added += h.additionLines;
    deleted += h.deletionLines;
    lines += h.unifiedLineCount;
  }
  const mode = fd.prevMode && fd.mode && fd.prevMode !== fd.mode ? { from: fd.prevMode, to: fd.mode } : null;
  let note: string | null = null;
  if (binary) note = "Binary file";
  else if (fd.hunks.length === 0) {
    if (mode) note = `Mode ${mode.from} → ${mode.to}`;
    else if (status === "renamed" || status === "copied") note = "Contents unchanged";
    else if (status === "added") note = "Empty file";
    else if (status === "deleted") note = "Was empty";
    else {
      note = "Nothing here parses as a diff";
      problem ??= "no hunks";
    }
  }
  return {
    fileDiff: fd,
    path: fd.name,
    prevPath: fd.prevName ?? "",
    status,
    added,
    deleted,
    binary,
    mode,
    note,
    problem,
    lines,
  };
}

/**
 * A file's section as the library reads it, forgiving what git apply and GNU patch forgive: an
 * empty line inside a hunk is a context line whose space an editor stripped, and after the
 * last hunk ends (by its counts) what follows is not the file's (format-patch's `-- ` and
 * git version, `Only in …` from diff -r) and is left out.
 */
export function sectionText(lines: readonly string[], from: number, to: number): string {
  const out: string[] = [];
  let old = 0;
  let neu = 0;
  let hunks = 0;
  for (let i = from; i < to; i++) {
    const l = lines[i] ?? "";
    if (old > 0 || neu > 0) {
      const c = l[0];
      if (c === "\\") {
        out.push(l);
        continue;
      }
      if (c === " " || l === "") {
        old--;
        neu--;
        out.push(l === "" ? " " : l);
        continue;
      }
      if (c === "-" || c === "+") {
        if (c === "-") old--;
        else neu--;
        out.push(l);
        continue;
      }
      old = 0;
      neu = 0;
    }
    if (l.startsWith("@@ ")) {
      const m = HUNK.exec(l);
      if (m) {
        hunks++;
        old = m[1] === undefined ? 1 : Number(m[1]);
        neu = m[2] === undefined ? 1 : Number(m[2]);
      }
      out.push(l);
      continue;
    }
    if (hunks > 0) {
      // Past a hunk's end: more hunk lines are the library's to flag (a wrong count); a
      // signature or anything else is not this file's.
      if (l === "-- " || l === "--" || !(l[0] === " " || l[0] === "+" || l[0] === "-")) break;
    }
    out.push(l);
  }
  return out.join("\n") + "\n";
}
