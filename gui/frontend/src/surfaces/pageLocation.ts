/**
 * The changing part of what a page that draws one of the app's views shows (Snapshot.location): the
 * tab's params in the words of the page operations, and back. Which members of it a page may set is
 * each role's (pluginsdk/view_role.go, `keeps`). Pure.
 */
import type { CompareSource } from "@/api/compare";
import { viewRoles } from "@/api/viewRoles";
import { comparedPath, isRepoPath, type CheckedPath } from "@/lib/repoPath";
import type { DiffSource } from "@/pagelib/operations";
import type { DiffLocation, LocationChange, PullRequestDiffLocation } from "@/pagelib/view";
import { DEFAULT_BASE, DEFAULT_HEAD, EMPTY_TREE, sameSource, type DiffTarget } from "./diffTarget";
import type { PrDiffTarget } from "./prDiffTarget";

/** A side of a Diff tab as git.compare takes it. */
function sideOf(s: CompareSource): DiffSource {
  if (s.kind === "ref") return s.ref === EMPTY_TREE ? { kind: "empty" } : { kind: "ref", ref: s.ref };
  return { kind: s.kind === "working" ? "working-tree" : s.kind === "staged" ? "index" : "merge-base" };
}

function sourceOf({ kind, ref = "" }: DiffSource): CompareSource {
  if (kind === "ref" || kind === "empty") return { kind: "ref", ref: kind === "empty" ? EMPTY_TREE : ref };
  return { kind: kind === "working-tree" ? "working" : kind === "index" ? "staged" : "merge-base" };
}

/**
 * What a page's surface is of, for a Diff tab: the checkout. A tab that a thread framed has in it
 * what makes it another tab than the checkout's own, so that it is another instance too.
 */
export function diffViewTarget({ worktree, thread = "", heading = "" }: DiffTarget): string {
  return `worktree:${thread || heading ? `${encodeURIComponent(`${thread}:${heading}`)}:` : ""}${worktree}`;
}

export function diffLocation(t: DiffTarget): DiffLocation {
  return {
    base: sideOf(t.base),
    head: sideOf(t.head),
    ...(t.file && { path: t.file }),
    ...(t.file && t.oldPath && { oldPath: t.oldPath }),
    ...(t.paths?.length && { paths: [...t.paths] }),
    ...(t.hide?.length && { hide: [...t.hide] }),
    seq: t.seq ?? 0,
  };
}

/** t after what a page set. A side that is another one leaves the commit that the tab was at. */
export function movedDiff(t: DiffTarget, change: LocationChange): DiffTarget {
  const side = (given: DiffSource | null | undefined, none: CompareSource, now: CompareSource) => (given === undefined ? now : given === null ? none : sourceOf(given));
  const next = { ...t, base: side(change.base, DEFAULT_BASE, t.base), head: side(change.head, DEFAULT_HEAD, t.head) };
  if (change.path !== undefined) next.file = change.path ?? "";
  if (change.oldPath !== undefined) next.oldPath = change.oldPath ?? "";
  if (!sameSource(next.base, t.base) || !sameSource(next.head, t.head)) delete next.commit;
  return next;
}

export function prDiffLocation(t: PrDiffTarget): PullRequestDiffLocation {
  return { ...(t.file && { path: t.file }), seq: t.seq ?? 0 };
}

export function movedPrDiff(t: PrDiffTarget, { path }: LocationChange): PrDiffTarget {
  return path === undefined ? t : { ...t, file: path ?? "" };
}

const bytes = (text: string) => new TextEncoder().encode(text).length;

/** Why git.compare would not take a side, as the daemon says it (internal/store/project/compare.go checkRef). */
function sideProblem(value: unknown): string {
  if (typeof value !== "object" || value === null) return "is not a side of git.compare";
  const { kind, ref, ...rest } = value as Record<string, unknown>;
  if (!["merge-base", "working-tree", "index", "ref", "empty"].includes(kind as string) || Object.keys(rest).length > 0) return "is not a side of git.compare";
  if (kind !== "ref") return ref === undefined ? "" : 'has a ref only with the kind "ref"';
  if (typeof ref !== "string" || ref === "") return 'of the kind "ref" needs a ref';
  if (bytes(ref) > 256 || /^[-^]|\.\.|[:?*[\\\s\p{Cc}]/u.test(ref)) return "has a ref that names no one commit";
  return "";
}

type Role = keyof typeof viewRoles;

/** A file as the view's reads take it: "git.file" in a checkout, "pr.file" of a pull request. */
function fileOf(view: Role, value: unknown): CheckedPath {
  if (typeof value !== "string") return { refused: "expected a path" };
  if (view === "pull-request-diff") return isRepoPath(value) ? { path: value } : { refused: "expected a repository-relative file path" };
  return comparedPath(value);
}

/**
 * What a page asks for of its location, with the members that the role `view` lets a page set, or
 * the text of why not. It comes from the page's document, so nothing of it is trusted. `file` is
 * the one that the tab shows by then. A path without an oldPath has none.
 */
export function checkedChange(view: Role, change: unknown, file = ""): LocationChange | string {
  const keeps: readonly string[] = viewRoles[view].keeps;
  if (keeps.length === 0) return "a page cannot set the location of this view";
  if (typeof change !== "object" || change === null || Array.isArray(change)) return "expected an object with the members to change";
  const out: LocationChange = {};
  for (const [name, value] of Object.entries(change)) {
    if (!keeps.includes(name)) return `${name.slice(0, 40)} is not for the page to set`;
    if (name === "path" || name === "oldPath") {
      const { path = null, refused } = value === null ? { path: null } : fileOf(view, value);
      if (refused !== undefined) return `${name}: ${refused}`;
      out[name] = path;
    } else {
      const problem = value === null ? "" : sideProblem(value);
      if (problem) return `${name} ${problem}`;
      out[name as "base" | "head"] = value as DiffSource | null;
    }
  }
  if (out.oldPath && !(out.path === undefined ? file : out.path)) return "oldPath goes with a path, and the tab is at no file";
  if (keeps.includes("oldPath") && "path" in out && !("oldPath" in out)) out.oldPath = null;
  return out;
}
