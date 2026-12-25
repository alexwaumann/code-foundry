/**
 * FilesystemService over a fake home directory, mirroring internal/fsx: "~" expansion,
 * case-insensitive prefix match, dot-directories only for a "." segment, a 200-entry
 * bound, and InvalidArgument outside home. The tree holds the mock's registered projects
 * (world.ts) plus a few unregistered folders to add. ListSkills and SearchFiles (the
 * composer's "/" and "@" completion) are at the end.
 */
import { Code, ConnectError } from "@connectrpc/connect";
import type { MessageInitShape } from "@bufbuild/protobuf";
import {
  SkillScope,
  type ListDirectoriesResponseSchema,
  type SearchFilesResponseSchema,
  type SkillSchema,
} from "../src/gen/codefoundry/v1/filesystem_pb";
import { ignoredPath, includedIgnored, includedIgnoredCapped, mergeIncludes, setMockIgnored } from "./includeIgnored";
import { MAX_WORDS, rankSources, words as fuzzyWords } from "./fuzzy";

export const HOME = "/Users/dev";
const MAX_ENTRIES = 200;

/** A directory: children by name. `git` marks a .git entry inside. */
interface Dir {
  git?: boolean;
  children?: Record<string, Dir>;
}

const project: Dir = { git: true, children: { src: {}, docs: {} } };

const tree: Dir = {
  children: {
    src: {
      children: {
        "code-foundry": project,
        "code-foundry.worktrees": { children: { "feat-sidebar": { git: true }, "fix-resize": { git: true } } },
        "ghostty-playground": { git: true },
        sketches: { git: true },
        "new-app": { git: true, children: { web: {}, api: {} } },
        Notebook: {},
        Website: { git: true },
      },
    },
    dotfiles: { git: true },
    // A folder of repos (the Add Project dialog's workspace choice): three repos and a plain folder.
    product: { children: { web: { git: true }, api: { git: true }, "docs-site": { git: true }, notes: {} } },
    // A folder of repos whose "broken" child the mock's workspace.new --root refuses.
    mixed: { children: { ok: { git: true }, broken: { git: true } } },
    Documents: { children: { Projects: { children: { "side-project": { git: true } } } } },
    Downloads: {},
    Library: {},
    many: { children: Object.fromEntries(Array.from({ length: 205 }, (_, i) => [`d${String(i).padStart(3, "0")}`, {}])) },
    ".config": { children: { nvim: { git: true } } },
    ".ssh": {},
  },
};

type ListingInit = MessageInitShape<typeof ListDirectoriesResponseSchema>;

function invalid(msg: string): ConnectError {
  return new ConnectError(`invalid argument: ${msg}`, Code.InvalidArgument);
}

/** Folders removed from the tree since the reset (a removed worktree's: mock/files.ts, set by server.ts). */
let gone: (abs: string) => boolean = () => false;

export function setGone(fn: (abs: string) => boolean): void {
  gone = fn;
}

/** Resolves an absolute path ("/Users/dev/src") to its node, or undefined. */
function lookup(abs: string): Dir | undefined {
  if (abs === HOME) return tree;
  if (!abs.startsWith(`${HOME}/`) || gone(abs)) return undefined;
  let node: Dir | undefined = tree;
  for (const seg of abs.slice(HOME.length + 1).split("/")) {
    if (seg === "") continue;
    node = node?.children?.[seg];
  }
  return node;
}

/** The names in the tree's folder at abs (its .git too), as a readdir lists them (mock/files.ts counts them for a folder's size). */
export function treeChildren(abs: string): string[] {
  const node = lookup(abs);
  if (!node) return [];
  const names = Object.keys(node.children ?? {}).filter((n) => !gone(`${abs}/${n}`));
  return node.git ? [...names, ".git"] : names;
}

/** Whether the mock's tree has a folder at abs (mock/files.ts asks, beside its fixtures). */
export function folderExists(abs: string): boolean {
  return lookup(abs) !== undefined;
}

/** Normalizes "." and ".." segments of an absolute path. */
function clean(abs: string): string {
  const out: string[] = [];
  for (const seg of abs.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") out.pop();
    else out.push(seg);
  }
  return `/${out.join("/")}`;
}

function within(path: string): boolean {
  return path.toLowerCase() === HOME.toLowerCase() || path.toLowerCase().startsWith(`${HOME.toLowerCase()}/`);
}

function commonFoldPrefix(names: string[]): string {
  const first = names[0] ?? "";
  let n = first.length;
  for (const other of names.slice(1)) {
    let i = 0;
    while (i < n && i < other.length && first[i]?.toLowerCase() === other[i]?.toLowerCase()) i++;
    n = i;
  }
  return first.slice(0, n);
}

/** hidden leaves out folders by their absolute path (fsx.Lister.Reader). */
export function listDirectories(rawPrefix: string, registered: ReadonlySet<string>, hidden: (abs: string) => boolean = () => false): ListingInit {
  const prefix = rawPrefix === "" || rawPrefix === "~" ? "~/" : rawPrefix;
  let abs: string;
  if (prefix.startsWith("~/")) abs = HOME + prefix.slice(1);
  else if (prefix.startsWith("~")) throw invalid(`~user paths are not supported: "${prefix}"`);
  else if (!prefix.startsWith("/")) throw invalid(`want an absolute path or one starting with ~, got "${prefix}"`);
  else abs = prefix;
  const typedDir = prefix.slice(0, prefix.lastIndexOf("/") + 1);
  const base = prefix.slice(prefix.lastIndexOf("/") + 1);
  const dir = clean(abs.slice(0, abs.lastIndexOf("/") + 1));
  if (!within(dir)) throw invalid(`${prefix} is outside your home directory`);
  const node = lookup(dir);
  const empty: ListingInit = { entries: [], completion: prefix, truncated: false };
  if (!node?.children) return empty;

  const showDot = base.startsWith(".");
  const names = Object.keys(node.children)
    .filter((n) => (showDot || !n.startsWith(".")) && n.toLowerCase().startsWith(base.toLowerCase()) && [gone, hidden].every((out) => !out(dir === "/" ? `/${n}` : `${dir}/${n}`)))
    .sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()) || a.localeCompare(b));
  if (names.length === 0) return empty;
  const completion = names.length === 1 ? `${typedDir}${names[0] ?? ""}/` : typedDir + commonFoldPrefix(names);
  const shown = names.slice(0, MAX_ENTRIES);
  return {
    entries: shown.map((name) => {
      const path = dir === "/" ? `/${name}` : `${dir}/${name}`;
      return { path, name, isGit: node.children?.[name]?.git === true, registered: registered.has(path) };
    }),
    completion,
    truncated: names.length > MAX_ENTRIES,
  };
}

/**
 * The project folder ProjectService.Register adds for an absolute, clean path under home,
 * like project.Register: the nearest enclosing git repository, else the folder itself as a
 * project without git. Undefined when the folder is not on the fake disk.
 */
export function projectFolder(abs: string): { path: string; git: boolean } | undefined {
  if (!lookup(abs)) return undefined;
  for (let dir = abs; within(dir); dir = dir.slice(0, dir.lastIndexOf("/")) || "/") {
    if (lookup(dir)?.git) return { path: dir, git: true };
    if (dir === HOME) break;
  }
  return { path: abs, git: false };
}

/**
 * ProjectService.InspectFolder over the tree: whether abs is (inside) a repository, else its
 * child repositories (immediate, not hidden), sorted by name case-insensitively. Undefined
 * when abs does not exist.
 */
export function folderInfo(abs: string): { path: string; isRepo: boolean; childRepos: { path: string; name: string }[] } | undefined {
  const node = lookup(abs);
  const folder = projectFolder(abs);
  if (!node || !folder) return undefined;
  if (folder.git) return { path: abs, isRepo: true, childRepos: [] };
  const childRepos = Object.entries(node.children ?? {})
    .filter(([name, d]) => !name.startsWith(".") && d.git)
    .map(([name]) => ({ path: `${abs}/${name}`, name }))
    .sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
  return { path: abs, isRepo: false, childRepos };
}

// ---- composer completion and the file finder: ListSkills and SearchFiles ---------------
//
// Every project has the same small file list unless a test sets its own
// (POST /__mock/files?project=repo-cf&path=a.ts&path=src/b.ts, or several projects at once:
// ?project=repo-cf&path=a.ts&project=repo-gh&path=b.zig; no path: an empty project), and
// the project skills `review` and `deploy`; the user has `commit`. Ranked as the daemon ranks
// (internal/fuzzy, ported in mock/fuzzy.ts), several sources in one list, a query's leading or
// trailing words matching a project's name.

/** A project the completion RPCs can see: its id, name and main worktree (world.ts MockProject). */
export interface CompletionProject {
  id: string;
  name: string;
  path: string;
  /** false: no git, so no ignored files (absent means git). */
  git?: boolean;
  /** The project's own include patterns (mock/includeIgnored.ts). */
  includeIgnored?: string[];
  /** Its registered worktrees, each a checkout that exists (world.ts MockProject). */
  worktrees?: readonly { path: string }[];
}

export const DEFAULT_FILES: readonly string[] = [
  "README.md",
  "package.json",
  "src/index.ts",
  "src/components/Composer.tsx",
  "src/components/ThreadRow.tsx",
  "docs/notes/x.md",
  ".claude/skills/review/SKILL.md",
  ".claude/skills/deploy/SKILL.md",
];

const PROJECT_SKILLS = [
  { name: "deploy", description: "Ship the current branch to staging.", file: ".claude/skills/deploy/SKILL.md" },
  { name: "review", description: "Review the diff against the base branch.", file: ".claude/skills/review/SKILL.md" },
];
const USER_SKILLS = [{ name: "commit", description: "Write a commit message and commit.", path: `${HOME}/.claude/skills/commit/SKILL.md` }];

const DEFAULT_FILE_LIMIT = 50;
const MAX_FILE_LIMIT = 200;

/** Files set by POST /__mock/files, by project id. */
const filesByProject = new Map<string, string[]>();
/** "skills <project,project|-> <user>" and "search <project> <query>", for specs that assert calls. */
export const completionCalls: string[] = [];

/** A project's files; it then has no ignored entries until POST /__mock/ignored gives it some. */
export function setMockFiles(projectId: string, files: string[]): void {
  filesByProject.set(projectId, files);
  setMockIgnored(projectId, []);
}

/** How long ListSkills waits before it answers (POST /__mock/skills/delay; reset: 0). */
let skillsDelayMs = 0;

export function setSkillsDelay(ms: number): void {
  skillsDelayMs = ms;
}

/** ListSkills' wait: a slow disk scan, so the "/" card's waiting shows. */
export function skillsDelay(): Promise<void> {
  return skillsDelayMs > 0 ? new Promise((resolve) => setTimeout(resolve, skillsDelayMs)) : Promise.resolve();
}

export function resetCompletion(): void {
  filesByProject.clear();
  completionCalls.length = 0;
  skillsDelayMs = 0;
}

type SkillInit = MessageInitShape<typeof SkillSchema>;
type SearchInit = MessageInitShape<typeof SearchFilesResponseSchema>;

/**
 * The checkout a request names, as the daemon's Filesystem.resolve: path (absolute, under
 * home, an existing directory) or the project's main worktree. Its refusals carry no
 * "invalid argument: " prefix. The mock's disk is its tree and every registered checkout.
 */
function completionCheckout(projects: ReadonlyMap<string, CompletionProject>, projectId: string, path: string): CompletionProject {
  if (projectId === "") throw new ConnectError("project_id is required", Code.InvalidArgument);
  const project = projects.get(projectId);
  if (!project) throw new ConnectError(`project ${projectId} not found`, Code.NotFound);
  const dir = path || project.path;
  if (!dir.startsWith("/")) throw new ConnectError(`path ${JSON.stringify(dir)} must be absolute`, Code.InvalidArgument);
  const abs = clean(dir);
  if (!within(abs)) throw new ConnectError(`${dir} is outside your home directory`, Code.InvalidArgument);
  const registered = [...projects.values()].some((p) => p.path === abs || (p.worktrees ?? []).some((w) => w.path === abs));
  if (!registered && !lookup(abs)) {
    if (fileAt(abs)) throw new ConnectError(`${dir} is not a directory`, Code.InvalidArgument);
    throw new ConnectError(`checkout ${dir} does not exist`, Code.NotFound);
  }
  return project;
}

/** The files on the mock's disk under a checkout (its fixtures and every file written since the reset), relative to it (mock/files.ts, set by server.ts). */
let writtenUnder: (checkout: string) => string[] = () => [];

export function setWrittenUnder(fn: (checkout: string) => string[]): void {
  writtenUnder = fn;
}

/** Whether a file (not a folder) is at abs on the mock's disk (mock/files.ts, set by server.ts). */
let fileAt: (abs: string) => boolean = () => false;

export function setFileAt(fn: (abs: string) => boolean): void {
  fileAt = fn;
}

/** Filesystem.resolve's project and checkout, for the RPCs that name one (SuggestIncludeIgnored). */
export function resolveCheckout(projects: ReadonlyMap<string, CompletionProject>, projectId: string, path: string): CompletionProject {
  return completionCheckout(projects, projectId, path);
}

export function listSkills(
  projects: ReadonlyMap<string, CompletionProject>,
  sources: readonly { projectId: string; path: string }[],
  includeUser: boolean,
  /** include_app: the app's own and the enabled plugins' skills (WithAppSkills), by name. */
  app: readonly { name: string; description: string }[] = [],
): SkillInit[] {
  completionCalls.push(`skills ${sources.map((s) => s.projectId).join(",") || "-"} ${String(includeUser)}`);
  const out: SkillInit[] = [];
  for (const src of sources) {
    // Like the daemon: a malformed source (InvalidArgument) fails; a gone project or checkout is skipped.
    let project: CompletionProject;
    try {
      project = completionCheckout(projects, src.projectId, src.path);
    } catch (err) {
      if (err instanceof ConnectError && err.code === Code.InvalidArgument) throw err;
      continue;
    }
    const dir = src.path || project.path;
    for (const s of PROJECT_SKILLS) {
      out.push({ name: s.name, description: s.description, scope: SkillScope.PROJECT, projectId: project.id, path: `${dir}/${s.file}` });
    }
  }
  if (includeUser) {
    for (const s of USER_SKILLS) out.push({ name: s.name, description: s.description, scope: SkillScope.USER, projectId: "", path: s.path });
  }
  for (const s of app) {
    // "/name" is the project's or the user's skill when they share it.
    if (out.some((o) => o.name === s.name)) continue;
    out.push({ ...s, scope: SkillScope.APP, projectId: "", path: `${HOME}/.code-foundry/claude/.claude/skills/${s.name}/SKILL.md` });
  }
  return out;
}

/**
 * fsx.WithIncluded: the files and their directories, then the included ignored files and the
 * directories only they imply, marked ignored.
 */
function withIncluded(files: readonly string[], ignored: readonly string[]): { path: string; isDir: boolean; ignored: boolean }[] {
  const base = withParentDirs(files).map((e) => ({ ...e, ignored: false }));
  const have = new Set(base.map((e) => e.path));
  return [...base, ...withParentDirs(ignored).filter((e) => !have.has(e.path)).map((e) => ({ ...e, ignored: true }))];
}

/** Files plus every directory they imply, directories first (internal/fsx WithParentDirs). */
function withParentDirs(files: readonly string[]): { path: string; isDir: boolean }[] {
  const dirs: string[] = [];
  const seen = new Set<string>();
  for (const f of files) {
    for (let i = f.indexOf("/"); i >= 0; i = f.indexOf("/", i + 1)) {
      const d = f.slice(0, i);
      if (!seen.has(d)) {
        seen.add(d);
        dirs.push(d);
      }
    }
  }
  return [...dirs.map((path) => ({ path, isDir: true })), ...files.map((path) => ({ path, isDir: false }))];
}

/** A search's checkout: its project and the path as named (or the main worktree). */
export interface ResolvedSource {
  project: CompletionProject;
  checkout: string;
}

/** A search's sources resolved, a checkout named twice kept once (SearchFiles, SearchText). */
export function resolveSources(projects: ReadonlyMap<string, CompletionProject>, named: readonly SearchSource[]): ResolvedSource[] {
  const sources: ResolvedSource[] = [];
  for (const n of named) {
    const project = completionCheckout(projects, n.projectId, n.path);
    const checkout = n.path === "" ? project.path : clean(n.path);
    if (!sources.some((s) => s.checkout === checkout)) sources.push({ project, checkout });
  }
  return sources;
}

/**
 * A source's files and directories as file search lists them: the project's files, then the
 * ignored files its effective patterns include (settingIncludes, then its own), marked.
 */
export function sourceEntries(src: ResolvedSource, settingIncludes: readonly string[]): { path: string; isDir: boolean; ignored: boolean }[] {
  const listed = filesByProject.get(src.project.id) ?? DEFAULT_FILES;
  const have = new Set(listed);
  // The rest of the disk under the checkout, as git ls-files --others --exclude-standard adds it: never an ignored file.
  const git = src.project.git !== false;
  return withIncluded(
    [...listed, ...writtenUnder(src.checkout).filter((f) => !have.has(f) && !(git && ignoredPath(src.project.id, f)))],
    src.project.git === false ? [] : includedIgnored(src.project.id, mergeIncludes(settingIncludes, src.project.includeIgnored ?? [])),
  );
}

/** Some source's included ignored files were cut at the cap (SearchFilesResponse.included_capped). */
export function sourcesIncludeCapped(sources: readonly ResolvedSource[], settingIncludes: readonly string[]): boolean {
  return sources.some((src) => src.project.git !== false && includedIgnoredCapped(src.project.id, mergeIncludes(settingIncludes, src.project.includeIgnored ?? [])));
}

/** One checkout of a SearchFiles request. */
export interface SearchSource {
  projectId: string;
  path: string;
}

/** The SearchFiles request fields the mock reads (SearchFilesRequest). */
export interface SearchRequest {
  projectId: string;
  path: string;
  query: string;
  limit: number;
  sources: readonly SearchSource[];
  filesOnly: boolean;
}

const MAX_SOURCES = 16;
/**
 * settingIncludes is files.include_ignored's patterns; each git project adds its own and the
 * ignored files they include are listed too, marked (mock/includeIgnored.ts). hidden leaves out
 * files by their absolute path (fsx.Source.Hidden).
 */
export function searchFiles(projects: ReadonlyMap<string, CompletionProject>, req: SearchRequest, settingIncludes: readonly string[] = [], hidden: (abs: string) => boolean = () => false): SearchInit {
  const { query, limit } = req;
  // The daemon's own refusals here carry no "invalid argument: " prefix (internal/api SearchFiles).
  const refuse = (msg: string) => new ConnectError(msg, Code.InvalidArgument);
  if (limit < 0) throw refuse(`limit ${String(limit)} is negative`);
  let named: readonly SearchSource[] = req.sources;
  if (named.length === 0) named = [{ projectId: req.projectId, path: req.path }];
  else if (req.projectId !== "" || req.path !== "") throw refuse("set sources or project_id and path, not both");
  else if (named.length > MAX_SOURCES) throw refuse(`${String(named.length)} sources, at most ${String(MAX_SOURCES)}`);
  const n = fuzzyWords(query).length;
  if (n > MAX_WORDS) throw refuse(`query has ${String(n)} words, at most ${String(MAX_WORDS)}`);
  const sources = resolveSources(projects, named);
  completionCalls.push(`search ${sources.map((s) => s.project.id).join(",")} ${query}`);
  const lists = sources.map((src) => sourceEntries(src, settingIncludes).filter((e) => (!req.filesOnly || !e.isDir) && !hidden(`${src.checkout}/${e.path}`)));
  const { hits, truncated } = rankSources(
    sources.map((src, i) => ({ name: src.project.name, paths: (lists[i] ?? []).map((e) => e.path) })),
    query,
    Math.min(limit === 0 ? DEFAULT_FILE_LIMIT : limit, MAX_FILE_LIMIT),
  );
  return {
    matches: hits.map((h) => {
      const src = sources[h.source];
      const e = lists[h.source]?.[h.index];
      return { path: e?.path ?? "", isDir: e?.isDir ?? false, projectId: src?.project.id ?? "", checkout: src?.checkout ?? "", pathPositions: h.pathPositions, projectPositions: h.namePositions, ignored: e?.ignored ?? false };
    }),
    truncated,
    includedCapped: sourcesIncludeCapped(sources, settingIncludes),
  };
}
