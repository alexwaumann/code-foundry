/**
 * What the Projects pages show, worked out from the public reads (data.ts turns them into these
 * shapes): the index's rows and order, a project page's checkouts and leftovers, a workspace page's
 * threads. Pure, so that the tests need no page.
 */

export type ProjectKind = "github" | "git" | "nogit";

export interface CheckRollup {
  state?: string;
  total: number;
  passed: number;
  failed: number;
  pending: number;
  skipped: number;
}

export interface Project {
  id: string;
  name: string;
  path: string;
  /** owner/name on GitHub, "" off it. */
  repo: string;
  remotes: readonly string[];
  git: boolean;
  defaultBranch: string;
  includeIgnored: readonly string[];
  /** The default branch's checks, once a poll read them. */
  checks?: { branch: string; rollup: CheckRollup; failingUrl: string };
}

export interface Status {
  staged: number;
  modified: number;
  untracked: number;
  conflicted: number;
  /** The upstream's name, "" without one. */
  upstream: string;
  ahead: number;
  behind: number;
  /** The base the branch is compared with ("origin/main"), "" without one. */
  baseRef: string;
  baseAhead: number;
  landed: boolean;
  /** A rebase or merge in progress, "" for none. */
  operation: string;
}

export interface Worktree {
  project: string;
  path: string;
  isMain: boolean;
  /** "" while HEAD is detached. */
  branch: string;
  managed: boolean;
  /** Left out until it is read. */
  status?: Status;
  /** Why reading failed, "" when it did not. */
  error: string;
  /** When status was read, for a cached or stale one. */
  readAt: number | null;
  /** worktree.cleanup would remove it now. */
  removable: boolean;
  cleanupReason: string;
  /** A thread or terminal keeps it. */
  held: boolean;
  /** The last fetch that ended here, from the app's own operations. */
  fetchedAt: number | null;
}

export interface Thread {
  id: string;
  name: string;
  projectId: string;
  projectIds: readonly string[];
  workspaceId: string;
  worktreePath: string;
  checkouts: readonly { projectId: string; path: string }[];
  archivedAt: number | null;
  state: string;
  status: string;
  statusChangedAt: number | null;
  createdAt: number | null;
  lastActivityAt: number | null;
  branch: string;
  /** Made by another thread. */
  agent: boolean;
}

export interface Workspace {
  id: string;
  name: string;
  projectIds: readonly string[];
  rootPath: string;
  rootMissing: boolean;
  defaultPrimary: string;
  managedDir: string;
  instructions: string;
  skills: readonly string[];
}

export interface Terminal {
  cwd: string;
  worktree: string;
  running: boolean;
}

/** Where a workspace's own folder starts threads, as `defaultPrimary` says it. */
export const WORKSPACE_PRIMARY = "workspace";

const plural = (n: number, one: string, many = `${one}s`): string => `${String(n)} ${n === 1 ? one : many}`;

export function tildify(p: string): string {
  return p.replace(/^\/Users\/[^/]+(?=\/|$)/, "~");
}

/** `path` is `root` or inside it, on a path-segment boundary. */
export function isWithin(path: string, root: string): boolean {
  const trim = (p: string) => (p.length > 1 ? p.replace(/\/+$/, "") : p);
  const p = trim(path);
  const r = trim(root);
  if (!p || !r) return false;
  return p === r || p.startsWith(r === "/" ? "/" : `${r}/`);
}

export function projectKind(r: Pick<Project, "git" | "repo" | "remotes">): { kind: ProjectKind; meta: string } {
  if (!r.git) return { kind: "nogit", meta: "" };
  if (r.repo) return { kind: "github", meta: r.repo };
  const remote = r.remotes[0];
  return { kind: "git", meta: remote === undefined ? "local only · no remote" : `${remote} · not GitHub` };
}

export type NextStep = "publish" | "init" | null;

/** Publish for a repository without a remote, Initialize git for a plain folder. */
export function nextStep(r: Pick<Project, "git" | "remotes">, checkouts: number): NextStep {
  if (!r.git) return "init";
  return r.remotes.length === 0 && checkouts > 0 ? "publish" : null;
}

/** A thread's badge as the app's rows show it. */
export function badge(t: Pick<Thread, "state" | "status">): "busy" | "idle" | "attention" | "error" {
  if (t.status === "attention" || t.status === "error") return t.status;
  if (t.state === "starting") return "busy";
  if (t.state === "closing" || t.state === "disconnected") return "idle";
  return t.status === "busy" ? "busy" : "idle";
}

export const BADGE_WORD = { busy: "working", idle: "idle", attention: "needs you", error: "error" } as const;

export function isWorking(t: Thread): boolean {
  return t.archivedAt === null && badge(t) === "busy";
}

/** A thread's last sign of life: its latest status change, activity or creation. */
export function threadActivity(t: Pick<Thread, "statusChangedAt" | "createdAt" | "lastActivityAt">): number | null {
  const ms = [t.statusChangedAt, t.lastActivityAt, t.createdAt].filter((x): x is number => x !== null);
  return ms.length === 0 ? null : Math.max(...ms);
}

export const inProject = (t: Thread, projectId: string): boolean => t.projectId === projectId || t.projectIds.includes(projectId);

export interface Activity {
  working: number;
  /** Of every thread, archived ones too. */
  last: number | null;
}

function activityOf(threads: readonly Thread[], match: (t: Thread) => boolean): Activity {
  let working = 0;
  let last: number | null = null;
  for (const t of threads) {
    if (!match(t)) continue;
    if (isWorking(t)) working++;
    const at = threadActivity(t);
    if (at !== null && (last === null || at > last)) last = at;
  }
  return { working, last };
}

export const projectActivity = (threads: readonly Thread[], id: string): Activity => activityOf(threads, (t) => inProject(t, id));
export const workspaceActivity = (threads: readonly Thread[], id: string): Activity => activityOf(threads, (t) => t.workspaceId === id);

/** The branches the workspace's working threads are on, distinct, in thread order. */
export function workspaceWorkingBranches(threads: readonly Thread[], id: string): string[] {
  const out: string[] = [];
  for (const t of threads) if (t.workspaceId === id && isWorking(t) && t.branch && !out.includes(t.branch)) out.push(t.branch);
  return out;
}

/** Name order: case-insensitive, then id. */
export function compareByName(aName: string, aId: string, bName: string, bId: string): number {
  return aName.localeCompare(bName, undefined, { sensitivity: "base" }) || (aId < bId ? -1 : aId > bId ? 1 : 0);
}

/** By last activity, most recent first; those with none last, by name. */
export function sortByActivity(ids: readonly string[], last: (id: string) => number | null, name: (id: string) => string): string[] {
  return [...ids].sort((a, b) => {
    const la = last(a);
    const lb = last(b);
    if (la !== null && lb !== null && la !== lb) return lb - la;
    if (la !== null && lb === null) return -1;
    if (la === null && lb !== null) return 1;
    return compareByName(name(a), a, name(b), b);
  });
}

/** "4 threads working · 6 checkouts", "idle · main only"; a folder without git counts no checkouts. */
export function projectSentence(a: { working: number; checkouts: number; git: boolean }): string {
  const head = a.working > 0 ? `${plural(a.working, "thread")} working` : "idle";
  if (!a.git) return head;
  return `${head} · ${a.checkouts <= 1 ? "main only" : plural(a.checkouts, "checkout")}`;
}

/** "1 thread working on cf/platform", "2 threads working", "idle". */
export function workspaceSentence(working: number, branches: readonly string[]): string {
  if (working === 0) return "idle";
  const head = `${plural(working, "thread")} working`;
  return branches.length === 1 ? `${head} on ${branches[0] ?? ""}` : head;
}

/** "no instructions · 2 skills", "CLAUDE.md · no skills". */
export function workspaceContents(ws: Pick<Workspace, "instructions" | "skills">): string {
  const file = ws.instructions ? (ws.instructions.split("/").pop() ?? ws.instructions) : "no instructions";
  const n = ws.skills.length;
  return `${file} · ${n === 0 ? "no skills" : plural(n, "skill")}`;
}

export const prCountLabel = (n: number): string => plural(n, "PR");
export const tidyLabel = (n: number): string => `${plural(n, "worktree")} to tidy`;

/** A member's caption: the GitHub slug, "<remote> · not GitHub", "local only", or "<path> · no git". */
export function memberCaption(r: Pick<Project, "git" | "repo" | "remotes" | "path">): string {
  if (!r.git) return `${tildify(r.path)} · no git`;
  if (r.repo) return r.repo;
  const remote = r.remotes[0];
  return remote === undefined ? "local only" : `${remote} · not GitHub`;
}

/**
 * The hint after a project's name when another has the same one: the shortest run of trailing path
 * segments, parent and folder at least, that no other project of that name ends with.
 */
export function nameHint(projects: readonly Pick<Project, "id" | "name" | "path">[], id: string): string {
  const me = projects.find((p) => p.id === id);
  if (!me?.path) return "";
  const segments = (path: string) => path.split("/").filter((s) => s !== "");
  const name = me.name.toLowerCase();
  const others = projects.filter((p) => p.id !== id && p.name.toLowerCase() === name).map((p) => segments(p.path));
  if (others.length === 0) return "";
  const mine = segments(me.path);
  const tail = (segs: readonly string[], n: number) => segs.slice(-n).join("/");
  for (let n = Math.min(2, mine.length); n <= mine.length; n++) {
    const hint = tail(mine, n);
    if (!others.some((o) => o.length >= n && tail(o, n) === hint)) return hint;
  }
  return mine.join("/");
}

/**
 * The filter: a project by its name or slug, else by a worktree's branch or path; a workspace by its
 * name or a member's name. Case-insensitive substrings; an empty query keeps everything.
 */
export function filterIndex(
  query: string,
  projects: readonly Project[],
  worktrees: readonly Worktree[],
  workspaces: readonly Workspace[],
): { projects: Set<string>; workspaces: Set<string> } {
  const q = query.trim().toLowerCase();
  const hit = (s: string | undefined) => s !== undefined && s.toLowerCase().includes(q);
  const byId = new Map(projects.map((p) => [p.id, p]));
  const shown = new Set<string>();
  for (const p of projects) if (!q || hit(p.name) || hit(p.repo)) shown.add(p.id);
  if (q) for (const w of worktrees) if (byId.has(w.project) && (hit(w.branch) || hit(tildify(w.path)))) shown.add(w.project);
  const ws = new Set(workspaces.filter((w) => !q || hit(w.name) || w.projectIds.some((p) => hit(byId.get(p)?.name))).map((w) => w.id));
  return { projects: shown, workspaces: ws };
}

/** The index's optional columns, by the content's width. */
export function indexColumns(width: number): { activity: boolean; updated: boolean; branch: boolean } {
  return { activity: width >= 840, updated: width >= 700, branch: width >= 600 };
}

/** The Checkouts table's optional columns, by its own width. */
export function checkoutColumns(width: number, p: { remote: boolean; github: boolean }): { threads: boolean; changes: boolean; sync: boolean; pr: boolean } {
  return { threads: width >= 720, changes: width >= 560, sync: p.remote && width >= 900, pr: p.github };
}

/** Below this content width a page's title drops the slug and Open in Finder shows its icon only. */
export const COMPACT_BELOW = 720;

/** The thread is on the checkout: its own folder, or one of its set's checkouts. */
export const onCheckout = (t: Thread, path: string): boolean => t.worktreePath === path || t.checkouts.some((c) => c.path === path);

/** A thread that is not archived is on the worktree or inside it: it is no leftover then. */
export function threadHolds(threads: readonly Thread[], path: string): boolean {
  return threads.some((t) => t.archivedAt === null && (isWithin(t.worktreePath, path) || t.checkouts.some((c) => isWithin(c.path, path))));
}

export const isLeftover = (w: Pick<Worktree, "path" | "isMain">, threads: readonly Thread[]): boolean => !w.isMain && !threadHolds(threads, w.path);

export interface CheckoutThreads {
  working: number;
  idle: number;
  last: number | null;
  /** The workspace a thread on it references, "" for none. */
  workspaceId: string;
}

export function checkoutThreads(threads: readonly Thread[], path: string): CheckoutThreads {
  const out: CheckoutThreads = { working: 0, idle: 0, last: null, workspaceId: "" };
  for (const t of threads) {
    if (t.archivedAt !== null || !onCheckout(t, path)) continue;
    if (isWorking(t)) out.working++;
    else out.idle++;
    if (!out.workspaceId && t.workspaceId) out.workspaceId = t.workspaceId;
    const at = threadActivity(t);
    if (at !== null && (out.last === null || at > out.last)) out.last = at;
  }
  return out;
}

/** Working checkouts first (most recent first), then main, then the rest by activity, then branch. */
export function sortCheckouts<T extends { path: string; isMain: boolean; branch: string; working: number; last: number | null }>(rows: readonly T[]): T[] {
  const rank = (r: T) => (r.working > 0 ? 0 : r.isMain ? 1 : 2);
  return [...rows].sort((a, b) => {
    const d = rank(a) - rank(b);
    if (d !== 0) return d;
    if (a.last !== b.last) {
      if (a.last === null) return 1;
      if (b.last === null) return -1;
      return b.last - a.last;
    }
    return a.branch.localeCompare(b.branch) || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  });
}

/** The Checkouts table's rows (main and the worktrees a thread is on), in order, and the leftovers in the project's order. */
export function checkoutOrder(worktrees: readonly Worktree[], threads: readonly Thread[]): { checkouts: string[]; leftovers: string[] } {
  const rows = worktrees.filter((w) => !isLeftover(w, threads)).map((w) => {
    const t = checkoutThreads(threads, w.path);
    return { path: w.path, isMain: w.isMain, branch: w.branch, working: t.working, last: t.last };
  });
  return { checkouts: sortCheckouts(rows).map((r) => r.path), leftovers: worktrees.filter((w) => isLeftover(w, threads)).map((w) => w.path) };
}

export function threadsCell(working: number, idle: number): string {
  if (working === 0 && idle === 0) return "none";
  if (idle === 0) return `${String(working)} working`;
  if (working === 0) return `${String(idle)} idle`;
  return `${String(working)} working · ${String(idle)} idle`;
}

export const uncommitted = (st: Pick<Status, "staged" | "modified" | "untracked" | "conflicted">): number => st.staged + st.modified + st.untracked + st.conflicted;

export function changesCell(st: Status): string {
  const n = uncommitted(st);
  return n === 0 ? "clean" : plural(n, "file");
}

export type SyncKind = "none" | "even" | "ahead" | "behind" | "diverged";

export function syncState(st: Pick<Status, "upstream" | "ahead" | "behind">): { kind: SyncKind; text: string } {
  if (!st.upstream) return { kind: "none", text: "not pushed" };
  if (st.ahead > 0 && st.behind > 0) return { kind: "diverged", text: `diverged ↑${String(st.ahead)} ↓${String(st.behind)}` };
  const parts: string[] = [];
  if (st.ahead > 0) parts.push(`${String(st.ahead)} to push`);
  if (st.behind > 0) parts.push(`${String(st.behind)} behind`);
  return { kind: st.ahead > 0 ? "ahead" : st.behind > 0 ? "behind" : "even", text: parts.length === 0 ? "up to date" : parts.join(" · ") };
}

/** Uncommitted files, or commits ahead of its base. */
export const hasChanges = (st: Status): boolean => uncommitted(st) > 0 || st.baseAhead > 0;

export function checkoutsHint(working: number): string {
  return working > 0 ? `${plural(working, "thread")} working` : "";
}

/** Uncommitted entries, or commits not known to be in the default branch. */
export const holdsWork = (w: Worktree): boolean => !w.status || uncommitted(w.status) > 0 || !w.status.landed;

/** The most recently archived thread on the worktree or inside it. */
export function lastArchivedOn(threads: readonly Thread[], path: string): Thread | null {
  let best: Thread | null = null;
  for (const t of threads) {
    if (t.archivedAt === null) continue;
    if (!isWithin(t.worktreePath, path) && !t.checkouts.some((c) => isWithin(c.path, path))) continue;
    if (best === null || t.archivedAt > (best.archivedAt ?? 0)) best = t;
  }
  return best;
}

/**
 * Why a leftover stayed, in plain words: made outside Code Foundry, what work it holds, the daemon's
 * reason where it is stuck or still kept, a terminal in it, the last thread archived on it.
 */
export function leftoverReason(w: Worktree, o: { defaultBranch: string; archivedAt: number | null; terminal: boolean; now: number }): string {
  const st = w.status;
  const parts: string[] = [];
  if (!w.managed) parts.push("made outside Code Foundry");
  const baseRef = st?.baseRef ?? "";
  const ahead = st?.baseAhead ?? 0;
  const operation = st?.operation ?? "";
  const detached = w.branch === "";
  const stuck = w.error !== "" || operation !== "" || detached;
  if (stuck) parts.push(w.managed && w.cleanupReason ? w.cleanupReason : w.error ? "git status failed" : operation ? `${operation} in progress` : "detached HEAD");
  else if (!baseRef) parts.push("no remote default branch to compare with");
  const n = st ? uncommitted(st) : 0;
  const landed = st?.landed === true;
  const unlanded = !stuck && baseRef !== "" && !landed && ahead > 0;
  if (unlanded) parts.push(`${plural(ahead, "commit")} not on ${o.defaultBranch || baseRef.replace(/^[^/]+\//, "")}`);
  // Clean and landed, yet the daemon keeps it (a fresh one): its reason says why.
  const held = w.managed && !w.removable && !stuck && baseRef !== "" && n === 0 && !unlanded && landed && !!w.cleanupReason;
  if (held) parts.push(w.cleanupReason);
  else if (n > 0) parts.push(plural(n, "uncommitted file"));
  else if (!unlanded) parts.push("clean");
  if (landed && !held) parts.push(n > 0 ? "merged otherwise" : "merged");
  if (o.terminal) parts.push("a terminal is open in it");
  if (o.archivedAt !== null) parts.push(`last thread archived ${formatAge(o.archivedAt, o.now, true)}`);
  return parts.join(" · ");
}

/** Merged and clean, not main, held by no thread or terminal: what worktree.cleanup removes. */
export const cleanable = (worktrees: readonly Worktree[], project: string): number =>
  worktrees.filter((w) => w.project === project && !w.isMain && w.removable && !w.held).length;

/**
 * Whether worktree.cleanable's answer says that nothing would go: only an answer with no rows.
 * A read that failed says nothing either way, and the cleanup's own answer then speaks.
 */
export const nothingToClean = (read: { ok: true; data: { items: readonly unknown[] } | null } | { ok: false }): boolean =>
  read.ok && read.data !== null && read.data.items.length === 0;

/** A terminal that runs belongs to the worktree or runs inside it. */
export const terminalHolds = (terminals: readonly Terminal[], path: string): boolean =>
  terminals.some((t) => t.running && (t.worktree === path || isWithin(t.cwd, path)));

export function remoteDetail(r: Pick<Project, "repo" | "remotes">): string {
  const remote = r.remotes[0];
  if (remote === undefined) return "";
  return r.repo ? `${remote} · github.com/${r.repo}` : `${remote} · pull requests need GitHub`;
}

/** "6 · 3 made by Code Foundry, in ~/.code-foundry/worktrees", "2 in ~/x.worktrees", "2". */
export function worktreesDetail(paths: readonly string[], managed = 0): string {
  const n = paths.length;
  if (n === 0) return "";
  const made = managed <= 0 ? "" : managed >= n ? (n === 1 ? " · made by Code Foundry" : " · all made by Code Foundry") : ` · ${String(managed)} made by Code Foundry`;
  const parents = paths.map((p) => p.slice(0, Math.max(0, p.lastIndexOf("/"))));
  let common = parents[0] ?? "";
  for (const p of parents) {
    while (common && p !== common && !p.startsWith(`${common}/`)) common = common.slice(0, Math.max(0, common.lastIndexOf("/")));
  }
  const folder = common && common !== "/" ? tildify(common) : "";
  const where = folder && folder !== "~" ? `${made ? "," : ""} in ${folder}` : "";
  return `${String(n)}${made}${where}`;
}

export const actionsDetail = (names: readonly string[]): string => (names.length === 0 ? "none" : names.join(" · "));

/**
 * How old the main checkout's git state is, for a project page's title. A status read that failed
 * reads "Refresh failed · 14m ago" (in red, its error in a tooltip); a cached or stale one
 * "refreshed 14m ago"; a current one "fetched 3m ago" after the last fetch the user asked for, and
 * nothing when there was none: worktree.list does not carry when a current status was read, as that
 * would change with every poll.
 */
export function freshness(w: Pick<Worktree, "error" | "readAt" | "fetchedAt">, now: number): { text: string; failed: boolean } {
  if (w.error) return { text: w.readAt === null ? "Refresh failed" : `Refresh failed · ${formatAge(w.readAt, now, true)}`, failed: true };
  if (w.readAt !== null) return { text: `refreshed ${formatAge(w.readAt, now, true)}`, failed: false };
  if (w.fetchedAt !== null) return { text: `fetched ${formatAge(w.fetchedAt, now, true)}`, failed: false };
  return { text: "", failed: false };
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const AGE: readonly (readonly [number, string, number])[] = [
  [365 * DAY, "y", 1],
  [30 * DAY, "mo", 2],
  [7 * DAY, "w", 2],
  [DAY, "d", 1],
  [HOUR, "h", 1],
  [MINUTE, "m", 1],
];

/** "5m ago", "3h ago", "2w ago" (`ago`), or a table cell's "now", "5m", "4mo". */
export function formatAge(at: number, now: number, ago: boolean): string {
  const d = Math.max(0, now - at);
  for (const [i, [size, abbr, from]] of AGE.entries()) {
    const n = Math.floor(d / size);
    if (n >= (i < AGE.length - 1 ? from : 1)) return ago ? `${String(n)}${abbr} ago` : `${String(n)}${abbr}`;
  }
  return ago ? "just now" : "now";
}

/** "no checks", "2/16 failing", "3/16 pending", "16/16 passed", in their tone. */
export function checksSummary(c: CheckRollup): { tone: "success" | "failure" | "pending" | "none"; label: string } {
  if (c.total === 0) return { tone: "none", label: "no checks" };
  if (c.failed > 0) return { tone: "failure", label: `${String(c.failed)}/${String(c.total)} failing` };
  if (c.state === "failure" || c.state === "error") return { tone: "failure", label: "failing" };
  if (c.pending > 0 || c.state === "pending" || c.state === "expected") return { tone: "pending", label: `${String(c.pending)}/${String(c.total)} pending` };
  return { tone: "success", label: `${String(c.passed + c.skipped)}/${String(c.total)} passed` };
}

/** A project name as the daemon takes it ("" when fine): one line, no / or ,, unique by name and id. */
export function projectNameError(name: string, others: readonly Pick<Project, "id" | "name">[]): string {
  const n = name.trim().normalize("NFC");
  if (!n) return "Name it.";
  if (new TextEncoder().encode(n).length > 100) return "At most 100 bytes.";
  // oxlint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(n)) return "One line.";
  if (/[/,]/.test(n) || n === "~") return "No / or , in a project name.";
  if (n.toLowerCase() === WORKSPACE_PRIMARY) return "“workspace” is reserved.";
  const lower = n.toLowerCase();
  for (const o of others) {
    if (o.id.toLowerCase() === lower) return `“${n}” is another project’s id.`;
    if (o.name.normalize("NFC").toLowerCase() === lower) return `A project named “${o.name}” exists.`;
  }
  return "";
}

/** A workspace name as the daemon takes it: at most 100 bytes, not "workspace". */
export function workspaceNameError(name: string, others: readonly string[]): string {
  const n = name.trim();
  if (!n) return "Name it.";
  if (new TextEncoder().encode(n).length > 100) return "That name is too long.";
  if (n.toLowerCase() === WORKSPACE_PRIMARY) return "“workspace” is reserved.";
  if (others.some((o) => o.toLowerCase() === n.toLowerCase())) return `A workspace named “${n}” exists.`;
  return "";
}

/** A workspace's non-archived threads, working first then by activity, and the caption's counts. */
export function workspaceThreads(threads: readonly Thread[], id: string): { ids: string[]; caption: string } {
  const rows: { id: string; working: boolean; last: number }[] = [];
  let archived = 0;
  for (const t of threads) {
    if (t.workspaceId !== id) continue;
    if (t.archivedAt !== null) {
      archived++;
      continue;
    }
    rows.push({ id: t.id, working: isWorking(t), last: threadActivity(t) ?? 0 });
  }
  rows.sort((a, b) => Number(b.working) - Number(a.working) || b.last - a.last || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const working = rows.filter((r) => r.working).length;
  const idle = rows.length - working;
  const parts: string[] = [];
  if (working > 0) parts.push(`${String(working)} working`);
  if (idle > 0) parts.push(`${String(idle)} idle`);
  if (archived > 0) parts.push(`${String(archived)} archived`);
  return { ids: rows.map((r) => r.id), caption: parts.length === 0 ? "none yet" : parts.join(" · ") };
}

/** The member's checkout the thread records, else its own folder for its primary; "" for none. */
export function memberCheckoutPath(t: Thread, projectId: string): string {
  const recorded = t.checkouts.find((c) => c.projectId === projectId)?.path ?? "";
  if (recorded) return recorded;
  return t.projectId === projectId ? t.worktreePath : "";
}

export type ThreadPlace = { kind: "checkout"; projectId: string; path: string } | { kind: "folder"; workspaceId: string };

/** Where a workspace's thread runs: its primary's checkout, or the workspace's own folder. */
export function threadPlace(t: Thread): ThreadPlace | null {
  if (t.projectId) return t.worktreePath ? { kind: "checkout", projectId: t.projectId, path: t.worktreePath } : null;
  return t.workspaceId ? { kind: "folder", workspaceId: t.workspaceId } : null;
}

/** "3 files · 2 commits" over a thread's checkouts; "clean"; "" with no status to read. */
export function threadChangesCell(statuses: readonly Status[]): string {
  if (statuses.length === 0) return "";
  let files = 0;
  let commits = 0;
  for (const st of statuses) {
    files += uncommitted(st);
    commits += st.baseAhead;
  }
  const parts: string[] = [];
  if (files > 0) parts.push(plural(files, "file"));
  if (commits > 0) parts.push(plural(commits, "commit"));
  return parts.length === 0 ? "clean" : parts.join(" · ");
}

export const workspaceFolder = (ws: Pick<Workspace, "rootPath" | "managedDir">): string => ws.rootPath || ws.managedDir;

export const instructionsName = (file: string): string => (file ? (file.split("/").pop() ?? file) : "");

export function samePath(a: string, b: string): boolean {
  if (!a || !b) return false;
  const norm = (p: string) => p.replace(/\/+$/, "").replace(/^\/private(?=\/(tmp|var)\/)/, "");
  return norm(a) === norm(b);
}

/** The user's most recent thread in the workspace's folder that is not archived: Edit instructions steers it. */
export function instructionsThread(threads: readonly Thread[], ws: Workspace): Thread | null {
  const dir = workspaceFolder(ws);
  let best: { t: Thread; at: number } | null = null;
  for (const t of threads) {
    if (t.workspaceId !== ws.id || t.archivedAt !== null || t.agent || !samePath(t.worktreePath, dir)) continue;
    const at = t.lastActivityAt ?? t.createdAt ?? 0;
    if (!best || at > best.at) best = { t, at };
  }
  return best?.t ?? null;
}

/** The first message of an Edit instructions thread, or the steer sent to one. */
export function instructionsPrompt(ws: Workspace): string {
  const dir = workspaceFolder(ws);
  const file = ws.instructions || (dir ? `${dir.replace(/\/+$/, "")}/CLAUDE.md` : "CLAUDE.md");
  const skills = `${dir.replace(/\/+$/, "")}/.claude/skills`;
  const what = ws.instructions
    ? `Workspace ${ws.name}'s instructions are in ${file}. Read it, then ask me what to change.`
    : `Workspace ${ws.name} has no instructions yet; they go in ${file}. Ask me what they should say, then write it.`;
  return `${what} They reach every thread in the workspace, so keep them to what spans its projects. Its skills go in ${skills}/<name>/SKILL.md.`;
}

/** A workspace's folder can hold a terminal while a member is registered. */
export const workspaceHasTerminal = (ws: Workspace, projects: ReadonlyMap<string, Project>): boolean =>
  workspaceFolder(ws) !== "" && ws.projectIds.some((p) => projects.has(p));

/** The include patterns: the setting's first ("all projects"), then the project's own. */
export function effectivePatterns(setting: readonly string[], own: readonly string[]): { pattern: string; scope: "all" | "project" }[] {
  const out: { pattern: string; scope: "all" | "project" }[] = setting.map((pattern) => ({ pattern, scope: "all" }));
  for (const pattern of own) if (!setting.includes(pattern)) out.push({ pattern, scope: "project" });
  return out;
}

/**
 * files.include_ignored as read: list is undefined while it has not answered, when the read failed
 * (even with an older value kept), and for a value that is no list. A write made from a list that
 * is not known would replace the user's patterns with the one being added.
 */
export interface IncludeSetting { list?: readonly string[]; error?: string }

export function includeSettingOf(value: unknown, answered: boolean, error: string | undefined): IncludeSetting {
  if (error) return { error };
  if (!answered) return {};
  const list = Array.isArray(value) ? value : typeof value === "string" ? parseList(value) : value === undefined || value === null ? [] : null;
  if (list === null || !list.every((x) => typeof x === "string")) return { error: "files.include_ignored is not a list of patterns" };
  return { list: [...new Set(list as string[])] };
}

function parseList(v: string): unknown[] | null {
  try {
    const items: unknown = JSON.parse(v);
    return Array.isArray(items) ? items : null;
  } catch {
    return v.split(",").map((x) => x.trim()).filter(Boolean);
  }
}

/**
 * What a press on the include list writes for scope: the new list, "nothing" when there is nothing
 * to change, or "unknown" when a list it depends on has not been read. Adding for the project
 * depends on the setting too, since a pattern every project has is not added again.
 */
export function includeChange(
  op: "add" | "remove", pattern: string, scope: "all" | "project",
  setting: readonly string[] | undefined, own: readonly string[] | undefined,
): { next: readonly string[] } | "nothing" | "unknown" {
  if (setting === undefined || own === undefined) return "unknown";
  const list = scope === "all" ? setting : own;
  if (op === "remove") return list.includes(pattern) ? { next: list.filter((x) => x !== pattern) } : "nothing";
  if (list.includes(pattern) || (scope === "project" && setting.includes(pattern))) return "nothing";
  return { next: [...list, pattern] };
}

/** The typed text as one pattern; a comma is refused, as the daemon would. */
export function typedPattern(text: string): { pattern: string; error: string } {
  const pattern = text.trim();
  if (pattern.includes(",")) return { pattern, error: `pattern ${JSON.stringify(pattern)} has a comma, which separates patterns` };
  return { pattern, error: "" };
}

export function fileCount(n: number, capped = false): string {
  return `${n.toLocaleString("en-US")}${capped ? "+" : ""} ${n === 1 && !capped ? "file" : "files"}`;
}

/**
 * A refusal as the app's window says it: without the command's name before it and a closing
 * bracket that names a `code-foundry …` command, which are the CLI's (the app's commandRefusal).
 */
export function refusal(error: string): string {
  const bare = error.replace(/^[a-z][a-z-]*(\.[a-z][a-z-]*)+: /, "").replace(/\s*\([^()]*\bcode-foundry [^()]*\)\s*$/, "");
  if (bare === error || bare === "") return error;
  return bare.charAt(0).toUpperCase() + bare.slice(1);
}
