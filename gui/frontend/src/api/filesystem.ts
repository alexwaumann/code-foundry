import type { CheckoutSkill, DirectoryMatches, FileMatches, IgnoredFiles } from "@/pagelib/operations";
import { daemon, type DaemonConnection } from "./endpoint";
import { pageFailure } from "./pageFailure";
import { read } from "./reads";

/** One directory a typed path can complete to (file.directories). */
export interface DirectoryEntryView {
  /** Absolute path, "~" expanded. */
  path: string;
  name: string;
  /** The directory has a .git entry (a repository or a worktree). */
  isGit: boolean;
  /** Already a project (or one of its worktrees). */
  registered: boolean;
}

export interface DirectoryListingView {
  entries: DirectoryEntryView[];
  /** The longest extension of the prefix every entry shares, in the prefix's spelling. */
  completion: string;
  /** More directories matched than were returned. */
  truncated: boolean;
}

export function toDirectoryListingView(res: DirectoryMatches): DirectoryListingView {
  return {
    entries: res.items.map((e) => ({ path: e.path, name: e.name, isGit: e.git, registered: e.registered })),
    completion: res.completion,
    truncated: res.more,
  };
}

/** A prefix the daemon refuses (outside home, relative, ~user): the message is for the user. */
export class PathRejectedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PathRejectedError";
  }
}

/**
 * Completes a typed path prefix to directories under home. A refused prefix fails with
 * PathRejectedError.
 */
export async function listDirectories(prefix: string, conn: DaemonConnection = daemon, signal?: AbortSignal): Promise<DirectoryListingView> {
  try {
    return toDirectoryListingView(await read("file.directories", { prefix }, { conn, signal }));
  } catch (err) {
    const f = pageFailure(err);
    if (f.code === "invalid") throw new PathRejectedError(f.error.replace(/^(invalid argument: )+/, ""));
    throw err;
  }
}

// ---- composer completion ------------------------------------------------------------------

/** One skill or slash command the composer offers after "/" (skill.list's folders). */
export interface SkillView {
  /** What follows "/". */
  name: string;
  /** May be empty. */
  description: string;
  /** "user": ~/.claude; "project": a checkout's .claude; "app": the app's own or an enabled plugin's, in every thread. */
  scope: "user" | "project" | "app";
  /** The project, for project scope; else "". */
  projectId: string;
  /** Absolute path of the SKILL.md or command file. */
  path: string;
}

/** A checkout to read skills and files from: the project's main worktree unless path is set. */
export interface SkillSourceView {
  projectId: string;
  /** Absolute path of a worktree of the project. */
  path?: string;
}

/** One file or directory the composer offers after "@" (file.match). */
export interface FileMatchView {
  /** Relative to the checkout, "/"-separated, no trailing "/". */
  path: string;
  isDir: boolean;
  /** Git ignores it; an include pattern (the setting's or the project's) lists it anyway. Absent: false. */
  ignored?: boolean;
}

export interface FileSearchView {
  /** Best match first. */
  matches: FileMatchView[];
  /** More entries matched than were returned. */
  truncated: boolean;
}

export function toSkillView(s: CheckoutSkill): SkillView {
  return {
    name: s.name,
    description: s.description ?? "",
    scope: s.app ? "app" : s.projectId ? "project" : "user",
    projectId: s.projectId ?? "",
    path: s.path ?? "",
  };
}

export function toFileSearchView(res: FileMatches): FileSearchView {
  return { matches: res.items.map((m) => ({ path: m.path, isDir: m.dir, ignored: m.ignored })), truncated: res.more };
}

/** How many checkouts skill.list takes in one call (pageop checkCheckouts). */
export const SKILL_CHECKOUTS = 16;

/**
 * Lists the skills of each checkout (in order; one that is gone is passed over), then the
 * user's when includeUser, then the ones every thread has from the app and the enabled plugins.
 * A draft of more projects than one call takes asks in batches, all of them: the user's and the
 * app's come with the last, and an app skill by the name of one in an earlier batch is left out,
 * as a slash runs that one.
 */
export async function listSkills(checkouts: readonly string[], includeUser: boolean, conn: DaemonConnection = daemon, signal?: AbortSignal): Promise<SkillView[]> {
  const batches: string[][] = [];
  for (let i = 0; i < checkouts.length; i += SKILL_CHECKOUTS) batches.push(checkouts.slice(i, i + SKILL_CHECKOUTS));
  const last = batches.pop() ?? [];
  const [own, ...earlier] = await Promise.all([
    read("skill.list", { worktree: last, user: includeUser, app: "include" }, { conn, signal }),
    ...batches.map((worktree) => read("skill.list", { worktree }, { conn, signal })),
  ]);
  const before = earlier.flatMap((res) => res.folders);
  const names = new Set(before.map((s) => s.name));
  const lastOwn = own.folders.filter((s) => !s.app || !names.has(s.name));
  return [...before, ...lastOwn].map(toSkillView);
}

/** What to search: a checkout of a project, and the typed query. */
export interface FileSearchRequest {
  projectId: string;
  /** Absolute path of the checkout. */
  path: string;
  query: string;
  /** Default 50, at most 200. */
  limit?: number;
}

/**
 * Fuzzy-matches a query against a checkout's files and directories.
 */
export async function searchFiles(req: FileSearchRequest, conn: DaemonConnection = daemon, signal?: AbortSignal): Promise<FileSearchView> {
  return toFileSearchView(await read("file.match", { checkouts: [req.path], query: req.query, ...(req.limit ? { limit: req.limit } : {}) }, { conn, signal }));
}

// ---- file finder ----------------------------------------------------------------------------

/** A checkout the file finder searches: a project's worktree, by absolute path. */
export interface FinderSourceView {
  projectId: string;
  path: string;
}

/** One file the finder offers (file.match of several checkouts). */
export interface FinderMatchView {
  projectId: string;
  /** The checkout `path` is relative to (the source's path as sent). */
  checkout: string;
  /** Relative to the checkout, "/"-separated. */
  path: string;
  /** Code-point indices (Array.from) of `path` the query matched, ascending. */
  pathPositions: number[];
  /** Code-point indices of the project's name that project words matched; empty when none did. */
  projectPositions: number[];
  /** Git ignores it; an include pattern lists it anyway. Absent: false. */
  ignored?: boolean;
}

/** What a finder search found. */
export interface FinderFoundView {
  /** Best match first. */
  matches: FinderMatchView[];
  /** Some checkout's included ignored files were cut at 20,000: the rest were not searched. */
  includedCapped: boolean;
}

/**
 * Searches several checkouts for files (file.match with filesOnly): one list ranked across
 * them, best first. The daemon refuses a query of more than 8 words (lib/fileFinder
 * MAX_WORDS): callers do not send one.
 */
export async function findFiles(
  req: { sources: readonly FinderSourceView[]; query: string; limit?: number },
  conn: DaemonConnection = daemon,
  signal?: AbortSignal,
): Promise<FinderFoundView> {
  const res = await read("file.match", { checkouts: req.sources.map((s) => s.path), query: req.query, filesOnly: true, ...(req.limit ? { limit: req.limit } : {}) }, { conn, signal });
  return {
    matches: res.items.map((m) => ({ projectId: m.projectId, checkout: m.checkout, path: m.path, pathPositions: m.pathPositions, projectPositions: m.projectPositions, ignored: m.ignored })),
    includedCapped: res.includedCapped,
  };
}

// ---- include patterns -----------------------------------------------------------------------

/** One git-ignored entry of a project the include field suggests (file.ignored's items). */
export interface IgnoredSuggestionView {
  /** Relative to the main worktree, "/"-separated, no trailing "/". */
  path: string;
  /** A folder git ignores whole. */
  isDir: boolean;
  /** The folder's files (0 for a file); with fileCountCapped, at least this many. */
  fileCount: number;
  fileCountCapped: boolean;
  /** The effective patterns already include all of it. */
  included: boolean;
  /** Code-point indices of path the typed text matched. */
  pathPositions: number[];
}

export interface IncludeSuggestionsView {
  /** Best first. */
  suggestions: IgnoredSuggestionView[];
  /** How many files the typed text includes as a pattern on its own (0 when empty or invalid); capped: at least. */
  textFiles: number;
  textFilesCapped: boolean;
  /** Why the typed text is not a valid pattern; "" when it is (or is empty). */
  textError: string;
}

export function toIncludeSuggestionsView(res: IgnoredFiles): IncludeSuggestionsView {
  return {
    suggestions: res.items.map((s) => ({ path: s.path, isDir: s.dir, fileCount: s.fileCount, fileCountCapped: s.fileCountCapped, included: s.included, pathPositions: s.pathPositions })),
    textFiles: res.textFiles,
    textFilesCapped: res.textFilesCapped,
    textError: res.textError ?? "",
  };
}

/**
 * The include field's suggestions for a project (file.ignored): its ignored entries ranked by
 * the typed text, and the text's own file count or error. Not-found for a project without git.
 */
export async function suggestIncludeIgnored(req: { projectId: string; text: string; limit?: number }, conn: DaemonConnection = daemon, signal?: AbortSignal): Promise<IncludeSuggestionsView> {
  return toIncludeSuggestionsView(await read("file.ignored", { project: req.projectId, text: req.text, ...(req.limit ? { limit: req.limit } : {}) }, { conn, signal }));
}
