/**
 * The changing part of what a page that draws one of the app's views shows (Snapshot.location): the
 * tab's params in the words of the page operations, and back. Which members of it a page may set is
 * each role's (pluginsdk/unstable/hostkit/view_role.go, `keeps`). Pure.
 */
import type { CompareSource } from "@/api/compare";
import { viewRoles } from "@/api/viewRoles";
import { comparedPath, isRepoPath, type CheckedPath } from "@/lib/repoPath";
import type { DiffSource } from "@/pagelib/operations";
import type { DiffCommit, DiffLocation, LocationChange, ProjectsLocation, PullRequestDiffLocation, ViewLocation } from "@/pagelib/view";
import { DEFAULT_BASE, DEFAULT_HEAD, EMPTY_TREE, sameSource, sourceOfParam, type DiffTarget } from "./diffTarget";
import type { FileTarget } from "./fileTarget";
import type { PrDiffTarget } from "./prDiffTarget";

/** A side of a Diff tab, as the location gives it. */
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

/** The sides and the file of a tab, or of what it goes back to from a commit. */
const shownOf = ({ base, head, file, oldPath }: Pick<DiffTarget, "base" | "head" | "file" | "oldPath">) => ({
  base: sideOf(base),
  head: sideOf(head),
  ...(file && { path: file }),
  ...(file && oldPath && { oldPath }),
});

export function diffLocation(t: DiffTarget): DiffLocation {
  return {
    ...shownOf(t),
    ...(t.commit && { commit: { sha: t.commit.sha, back: shownOf(t.commit) } }),
    ...(t.paths?.length && { paths: [...t.paths] }),
    ...(t.hide?.length && { hide: [...t.hide] }),
    seq: t.seq ?? 0,
    ...markOf(t),
  };
}

/** A tab's mark, as a location has it. */
const markOf = ({ file, mark }: Pick<DiffTarget, "file" | "mark">) => (file && mark ? { line: mark.line, ...(mark.endLine && { endLine: mark.endLine }), side: mark.side } : {});

/** t after what a page set. A side that is another one leaves the commit that the tab was at, unless the page names one. */
export function movedDiff(t: DiffTarget, change: LocationChange): DiffTarget {
  const side = (given: DiffSource | null | undefined, none: CompareSource, now: CompareSource) => (given === undefined ? now : given === null ? none : sourceOf(given));
  const next = { ...t, base: side(change.base, DEFAULT_BASE, t.base), head: side(change.head, DEFAULT_HEAD, t.head) };
  if (change.path !== undefined) next.file = change.path ?? "";
  if (change.oldPath !== undefined) next.oldPath = change.oldPath ?? "";
  // The mark was counted in the file and the sides it was opened at.
  if (next.file !== t.file || !sameSource(next.base, t.base) || !sameSource(next.head, t.head)) delete next.mark;
  if (change.commit) {
    const { sha, back } = change.commit;
    next.commit = { sha, base: sourceOf(back.base), head: sourceOf(back.head), file: back.path ?? "", oldPath: back.oldPath ?? "" };
  } else if (change.commit === null || !sameSource(next.base, t.base) || !sameSource(next.head, t.head)) delete next.commit;
  return next;
}

/** Two changes as one. The commit of the first is left by another side in the second, as it is when the tab has it (movedDiff). */
export function joinedChanges(first: LocationChange, then: LocationChange): LocationChange {
  const other = (["base", "head"] as const).some((side) => then[side] !== undefined && JSON.stringify(then[side]) !== JSON.stringify(first[side]));
  return { ...first, ...then, ...(first.commit && then.commit === undefined && other && { commit: null }) };
}

/** What of a tab, whichever view it is of, says if a change fits it (checkedChange). */
export function changeableNow({ path, head }: Readonly<Record<string, string>>): Pick<LocationChange, "path" | "head"> {
  return { path: path ?? null, head: sideOf(sourceOfParam(head, DEFAULT_HEAD)) };
}

/**
 * A File tab's location: its line, and what the tab is for, which the app's own viewer reads from
 * the same params. A request lets a missing file be made. `threadName` is the asker's name now, and
 * `readOnly` why the tab cannot edit (useFileHold). Null for a file opened with nothing more.
 */
export function fileLocation(t: FileTarget, threadName: string, readOnly: string | null): ViewLocation | null {
  const location: ViewLocation = {
    ...(t.line && { line: t.line, ...(t.endLine && { endLine: t.endLine }) }),
    seq: (t.line && t.seq) || 0,
    ...(t.edit && { edit: true as const }),
    ...(t.ask && { create: true as const, ask: { id: t.ask.id, threadId: t.ask.thread, threadName, note: t.ask.note, ...(t.ask.saved && { saved: t.ask.saved }) } }),
    ...(readOnly && { readOnlyReason: readOnly }),
  };
  return Object.keys(location).length > 1 ? location : null;
}

export function prDiffLocation(t: PrDiffTarget): PullRequestDiffLocation {
  return { ...(t.file && { path: t.file }), seq: t.seq ?? 0, ...markOf(t) };
}

export function movedPrDiff(t: PrDiffTarget, { path }: LocationChange): PrDiffTarget {
  if (path === undefined || (path ?? "") === t.file) return t;
  const { mark: _left, ...rest } = t;
  return { ...rest, file: path ?? "" };
}

/** A Projects tab's location: the page that its params name, and on a project's page the row to
 * pick (project.open --worktree). Null on the index. */
export function projectsLocation({ project = "", workspace = "", worktree = "" }: Readonly<Record<string, string>>): ProjectsLocation | null {
  if (project) return { project, ...(worktree && { worktree }) };
  return workspace ? { workspace } : null;
}

/** A Projects tab's params after what a page set (checked by then): another page leaves the row asked for. */
export function movedProjects(params: Readonly<Record<string, string>>, { project, workspace, worktree }: LocationChange): Record<string, string> {
  let next: Record<string, string> = { ...params };
  if (project) next = { project };
  else if (project === null) delete next.project;
  if (workspace) next = { workspace };
  else if (workspace === null) delete next.workspace;
  if (worktree === null || !next.project) delete next.worktree;
  return next;
}

const bytes = (text: string) => new TextEncoder().encode(text).length;

/** Why a side is not one of a Diff tab, as the daemon says it (internal/store/project/compare.go checkRef). */
function sideProblem(value: unknown): string {
  if (typeof value !== "object" || value === null) return "is not a side of a diff";
  const { kind, ref, ...rest } = value as Record<string, unknown>;
  if (!["merge-base", "working-tree", "index", "ref", "empty"].includes(kind as string) || Object.keys(rest).length > 0) return "is not a side of a diff";
  if (kind !== "ref") return ref === undefined ? "" : 'has a ref only with the kind "ref"';
  if (typeof ref !== "string" || ref === "") return 'of the kind "ref" needs a ref';
  if (bytes(ref) > 256 || /^[-^]|\.\.|[:?*[\\\s\p{Cc}]/u.test(ref)) return "has a ref that names no one commit";
  return "";
}

type Role = keyof typeof viewRoles;

/** The kind of a target, its scope: "pr" of "pr:owner/name#42", and "global" for a view of none. */
const kindOf = (target: string) => (target ? target.slice(0, Math.max(0, target.indexOf(":"))) : "global");

/** A project's or a workspace's id, as "project.list" and "workspace.list" give them. */
const PLACE_ID = /^[A-Za-z0-9._-]{1,64}$/;

/** A file as the view's read "diff.file" takes it, in a checkout or of a pull request. */
function fileOf(kind: string, value: unknown): CheckedPath {
  if (typeof value !== "string") return { refused: "expected a path" };
  if (kind === "pr") return isRepoPath(value) ? { path: value } : { refused: "expected a repository-relative file path" };
  // The tab shows only one of its images (GalleryView), so this is all there is to check.
  if (kind === "gallery") return value.startsWith("/") && value.length <= 1024 ? { path: value } : { refused: "expected the absolute path of one of the tab's images" };
  return comparedPath(value);
}

const FULL_SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

/** A commit that a page sets, or the text of why not. `head` is the side that the tab has by then. */
function commitOf(value: unknown, head: DiffSource | null | undefined): DiffCommit | string {
  const { sha, back, ...rest } = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
  if (typeof sha !== "string" || !FULL_SHA.test(sha) || typeof back !== "object" || back === null || Object.keys(rest).length > 0) return "commit needs its full sha and the way back, and nothing else";
  if (head?.kind !== "ref" || head.ref !== sha) return "commit goes with a head that is this commit";
  const shown = checkedMembers("worktree", back as Record<string, unknown>, ["base", "head", "path", "oldPath"]);
  if (typeof shown === "string") return `commit.back: ${shown}`;
  const { base, head: backHead, path, oldPath } = shown;
  if (!base || !backHead) return "commit.back needs a base and a head";
  if (oldPath && !path) return "commit.back: oldPath goes with a path";
  return { sha, back: { base, head: backHead, ...(path && { path }), ...(oldPath && { oldPath }) } };
}

/** The sides and the files of a change, each by itself. */
function checkedMembers(kind: string, change: Readonly<Record<string, unknown>>, keeps: readonly string[]): LocationChange | string {
  const out: LocationChange = {};
  for (const [name, value] of Object.entries(change)) {
    if (!keeps.includes(name)) return `${name.slice(0, 40)} is not for the page to set`;
    if (name === "path" || name === "oldPath") {
      const { path = null, refused } = value === null ? { path: null } : fileOf(kind, value);
      if (refused !== undefined) return `${name}: ${refused}`;
      out[name] = path;
    } else if (name === "base" || name === "head") {
      const problem = value === null ? "" : sideProblem(value);
      if (problem) return `${name} ${problem}`;
      out[name] = value as DiffSource | null;
    } else if (name === "ask") {
      // The page ends the request when the user dismisses it; a thread makes one, never a page.
      if (value !== null) return "ask can only be set to null, when the user dismissed the request";
      out.ask = null;
    } else if (name === "project" || name === "workspace") {
      if (value !== null && (typeof value !== "string" || !PLACE_ID.test(value))) return `${name} expected the id of a ${name}, or null`;
      out[name] = value;
    } else if (name === "worktree") {
      // A thread or the CLI names the row (project.open); the page says only that its cursor is there.
      if (value !== null) return "worktree can only be set to null, once the cursor is on its row";
      out.worktree = null;
    }
  }
  return out;
}

/**
 * What a page asks for of its location, with the members that the role `view` lets a page set for
 * the kind of its target, or the text of why not. It comes from the page's document, so nothing of
 * it is trusted. `now` is what the tab shows by then.
 */
export function checkedChange(view: Role, target: string | undefined, change: unknown, now: Pick<LocationChange, "path" | "head"> = {}): LocationChange | string {
  const kind = kindOf(target ?? "");
  const keeps: readonly string[] = (viewRoles[view].keeps as Partial<Record<string, readonly string[]>>)[kind] ?? [];
  if (keeps.length === 0) return "a page cannot set the location of this view";
  if (typeof change !== "object" || change === null || Array.isArray(change)) return "expected an object with the members to change";
  const out = checkedMembers(kind, change as Record<string, unknown>, keeps);
  if (typeof out === "string") return out;
  const { commit } = change as { commit?: unknown };
  if (commit !== undefined) {
    const checked = commit === null ? null : commitOf(commit, out.head === undefined ? now.head : out.head);
    if (typeof checked === "string") return checked;
    out.commit = checked;
  }
  if (out.oldPath && !(out.path === undefined ? now.path : out.path)) return "oldPath goes with a path, and the tab is at no file";
  if (out.project && out.workspace) return "give a project or a workspace, not both: one page shows";
  if (keeps.includes("oldPath") && "path" in out && !("oldPath" in out)) out.oldPath = null;
  return out;
}
