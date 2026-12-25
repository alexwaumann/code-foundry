/**
 * Git operations (part of the projects area, mock/areas/projects.ts): GitOpsService and
 * git.fetch, git.pull, git.push, pr.create, pr.open, worktree.open.editor, editor.list,
 * worktree.reveal and url.open, as internal/api/gitops.go, internal/store/gitops and
 * internal/command/commands_gitops.go. Ops run on the mock's op engine (mock/gitops.ts).
 */
import { statSync } from "node:fs";
import { delimiter, join } from "node:path";
import { Code, ConnectError } from "@connectrpc/connect";
import { timestampDate, type Timestamp } from "@bufbuild/protobuf/wkt";
import type { UiContext } from "../../src/gen/codefoundry/v1/command_pb";
import { GitOpKind, GitOpKindSchema, GitOpSchema, GitOpState, type GitOp, type GitOpsService } from "../../src/gen/codefoundry/v1/gitops_pb";
import { verb, type CommandEntry } from "../command";
import { wireTime } from "../pageResults";
import { publicValue } from "../publicValue";
import { CommandError } from "../errors";
import { HOME, projectFolder } from "../filesystem";
import { daemonGetenv } from "../daemonEnv";
import { EDITOR_APPS, type InvokeOut, type OpTarget, type Outcome } from "../gitops";
import { callerThread, givenArg, goQuote } from "../invoke";
import type { MockProject, MockWorktree, World } from "../world";
import type { AreaService } from "./area";
import { cleanPath, systemFolder, within } from "./projectRules";

const PR = "https://github.com/alexwaumann/code-foundry/pull/128";
const base = (p: string) => p.replace(/\/+$/, "").split("/").pop() ?? p;

/** The gitops store's lookup: the registered worktree that is path or holds it, the longest first. */
export function worktreeAt(world: World, path: string): { project: MockProject; wt: MockWorktree } | undefined {
  let best: { project: MockProject; wt: MockWorktree } | undefined;
  for (const project of world.projects.values()) {
    for (const wt of project.worktrees) {
      if (wt.path === path) return { project, wt };
      if (path.startsWith(`${wt.path}/`) && wt.path.length > (best?.wt.path.length ?? -1)) best = { project, wt };
    }
  }
  return best;
}

/** gitops.Manager.ProjectFor: the project of the context's worktree path, else of its project id. */
export function projectFor(world: World, ctx: UiContext | undefined): MockProject | undefined {
  const path = ctx?.activeWorktreePath ?? "";
  if (path) {
    const hit = worktreeAt(world, path);
    if (hit) return hit.project;
  }
  return world.projects.get(ctx?.activeProjectId ?? "");
}

/** The daemon's NotGit: the context's worktree (else project) is in a project without git. */
export function notGit(world: World, ctx: UiContext | undefined): boolean {
  return projectFor(world, ctx)?.git === false;
}

/** notGitReason, when notGit. */
export function whyNotGit(world: World, ctx: UiContext | undefined): string {
  return notGit(world, ctx) ? "project is not a git repository" : "";
}

/** gitops.IsLocalOnly: a project with worktrees and no remote. */
function isLocalOnly(p: MockProject): boolean {
  return p.worktrees.length > 0 && p.remotes.length === 0;
}

/** A path the mock's disk has as a folder: registered checkouts and what is inside them, workspace folders, the fake tree. */
function isFolder(world: World, path: string): boolean {
  if (path === HOME) return true;
  for (const p of world.projects.values()) {
    if ([p.path, ...p.worktrees.map((w) => w.path)].some((root) => within(root, path))) return true;
  }
  for (const w of world.workspaces.values()) {
    if (within(world.managedDirOf(w), path) || (w.rootPath && within(w.rootPath, path))) return true;
  }
  return Boolean(projectFolder(path)) || (world.files?.hasFolder(path) ?? false);
}

/** The store's resolvePath: the path checked, with the worktree it is in (if any). */
function resolvePath(world: World, raw: string): OpTarget & { project?: MockProject } {
  if (raw === "") throw new CommandError("invalid", "invalid argument: worktree path is required");
  if (!raw.startsWith("/")) throw new CommandError("invalid", `invalid argument: worktree path "${raw}" is not absolute`);
  const path = raw.length > 1 ? raw.replace(/\/+$/, "") : raw;
  if (!isFolder(world, path)) {
    // EvalSymlinks fails on the first part that does not exist; a file is not a directory.
    if ((world.files?.textOf(path) ?? null) !== null) throw new CommandError("invalid", `invalid argument: ${raw} is not a directory`);
    const parts = path.split("/").filter(Boolean);
    let missing = path;
    for (let i = 1; i <= parts.length; i++) {
      const p = `/${parts.slice(0, i).join("/")}`;
      if (!isFolder(world, p) && (world.files?.textOf(p) ?? null) === null) {
        missing = p;
        break;
      }
    }
    throw new CommandError("invalid", `invalid argument: worktree path: lstat ${missing}: no such file or directory`);
  }
  const hit = worktreeAt(world, path);
  return { path, projectId: hit?.project.id ?? "", branch: hit?.wt.branch ?? "", project: hit?.project };
}

/** resolveRemote: resolvePath, and a local-only repository refused before anything runs. */
function resolveRemote(world: World, raw: string): OpTarget & { project?: MockProject } {
  const t = resolvePath(world, raw);
  if (t.project && isLocalOnly(t.project)) throw new CommandError("unavailable", `${t.project.name}: repository has no remote`);
  return t;
}

/** target.label: the branch, else the directory's name. */
const label = (t: OpTarget) => t.branch || base(t.path);

/** Project.AfterOperation: by the time an operation has finished, the checkout shows what it did. */
function showing(world: World, t: OpTarget, change: Parameters<World["setCheckoutStatus"]>[1], out: Outcome): Outcome {
  const at = worktreeAt(world, t.path);
  if (at) world.setCheckoutStatus(at.wt.path, change);
  return out;
}

/** A failed git run, as the store's opError summary (a GitError) and output. */
function gitFailure(args: string, t: OpTarget, stderr: string): Outcome {
  return { summary: `git ${args} (in ${t.path}): exit 1: ${stderr}`, output: `$ git ${args}\n${stderr}\n` };
}

/** The store's validRefPart: a conservative git check-ref-format. */
function validRefPart(s: string): boolean {
  if (s === "" || s === "@" || s.startsWith("-") || s.startsWith("/") || s.endsWith("/") || s.endsWith(".") || s.includes("..") || s.includes("@{") || s.includes("//")) return false;
  for (const ch of s) {
    const c = ch.codePointAt(0) ?? 0;
    if (c <= 0x20 || c === 0x7f || "~^:?*[\\".includes(ch)) return false;
  }
  return s.split("/").every((part) => !part.startsWith(".") && !part.endsWith(".lock"));
}

/** fetchArgs: `git fetch --prune [-- <remote> [+refs/heads/<branch>:refs/remotes/<remote>/<branch>]]`, its refusals first. */
function fetchArgs(remote: string, branch: string): string {
  if (remote === "") {
    if (branch !== "") throw new CommandError("invalid", "invalid argument: a branch to fetch needs a remote");
    return "fetch --prune";
  }
  if (!validRefPart(remote) || remote.includes("/")) throw new CommandError("invalid", `invalid argument: invalid remote name ${goQuote(remote)}`);
  if (branch === "") return `fetch --prune -- ${remote}`;
  if (!validRefPart(branch)) throw new CommandError("invalid", `invalid argument: invalid branch name ${goQuote(branch)}`);
  return `fetch --prune -- ${remote} +refs/heads/${branch}:refs/remotes/${remote}/${branch}`;
}

/** git.fetch: everything, or one remote, or one branch of it (titled "Fetch <remote>/<branch>"). */
export function fetchOp(world: World, path: string, remote = "", branch = ""): Promise<GitOp> {
  const args = fetchArgs(remote, branch);
  const t = resolveRemote(world, path);
  const output =
    branch !== ""
      ? `$ git ${args}\nFrom github.com:${t.project?.githubSlug || "alexwaumann/code-foundry"}\n * branch            ${branch} -> FETCH_HEAD\n   3c3c465..8d9e0f1  ${branch} -> ${remote}/${branch}\n`
      : `$ git ${args}\nFrom github.com:alexwaumann/code-foundry\n   3c3c465..8d9e0f1  main       -> origin/main\n * [new branch]      feat/x     -> origin/feat/x\n`;
  return world.gitops.submit(
    GitOpKind.FETCH,
    branch !== "" ? `Fetch ${remote}/${branch}` : `Fetch ${label(t)}`,
    t,
    () => ({ summary: "fetched 2 updated refs", output }),
    () => gitFailure(args, t, "fatal: unable to access 'https://github.com/alexwaumann/code-foundry.git/': Could not resolve host: github.com"),
  );
}

function pullOp(world: World, path: string, rebase: boolean): Promise<GitOp> {
  const t = resolveRemote(world, path);
  return world.gitops.submit(
    GitOpKind.PULL,
    `Pull ${rebase ? "--rebase " : ""}${label(t)}`,
    t,
    () => showing(world, t, () => ({ behind: 0 }), { summary: "fast-forwarded: 3 files changed, 12 insertions(+)", output: "$ git pull --ff-only\nUpdating 3c3c465..8d9e0f1\nFast-forward\n 3 files changed, 12 insertions(+)\n" }),
    () => gitFailure("pull --ff-only", t, "fatal: Not possible to fast-forward, aborting."),
  );
}

function pushOp(world: World, path: string, force: boolean): Promise<GitOp> {
  const t = resolveRemote(world, path);
  return world.gitops.submit(
    GitOpKind.PUSH,
    `${force ? "Force-push" : "Push"} ${label(t)}`,
    t,
    () => showing(world, t, (was) => ({ ahead: 0, upstream: was.upstream || `origin/${t.branch}` }), { summary: `pushed ${t.branch} to origin`, output: `$ git push\nTo github.com:alexwaumann/code-foundry.git\n   3c3c465..8d9e0f1  ${t.branch} -> ${t.branch}\n` }),
    () => gitFailure("push", t, `! [rejected]        ${t.branch} -> ${t.branch} (fetch first)\nerror: failed to push some refs to 'github.com:alexwaumann/code-foundry.git'`),
  );
}

/** internal/workflow/pr push: why a pull request cannot be made of t's branch, before anything is pushed; "" when it can. */
function createRefusal(world: World, t: OpTarget & { project?: MockProject }, into: string): string {
  const def = t.project?.defaultBranch ?? "";
  const first = "nothing was pushed. Make a branch for your commits first (git switch -c <name>), then create the pull request";
  if (t.branch === def && (into === "" || into === def)) return `you are on ${t.branch}, the default branch: ${first}`;
  if (t.branch === into) return `you are on ${t.branch}, the base branch: ${first}`;
  if (t.branch === def && (worktreeAt(world, t.path)?.wt.status?.ahead ?? 0) > 0) return `you are on ${t.branch}, the default branch, with commits that origin does not have: ${first}`;
  return "";
}

function createPROp(world: World, path: string, into: string): Promise<GitOp> {
  const t = resolveRemote(world, path);
  const asked = `$ git ls-remote --symref origin HEAD\nref: refs/heads/${t.project?.defaultBranch ?? "main"}\tHEAD\n`;
  const refused = t.branch === "" ? "" : createRefusal(world, t, into);
  if (refused) world.gitops.failNext.add(GitOpKind.PR_CREATE);
  const pushed = `${asked}$ git push origin ${t.branch}\n * [new branch]      ${t.branch} -> ${t.branch}\n$ git config --replace-all branch.${t.branch}.remote origin\n$ git config --replace-all branch.${t.branch}.merge refs/heads/${t.branch}\n$ gh pr create --head ${t.branch} --title 'Sidebar tree' --body ''\n`;
  const refusal = "GraphQL: No commits between main and the branch (createPullRequest)";
  return world.gitops.submit(
    GitOpKind.PR_CREATE,
    `Create PR for ${label(t)}`,
    t,
    () => {
      // Coordinator.list: whoever hears that the operation is done finds it in the lists.
      world.gh.createPullRequest("alexwaumann/code-foundry", 128, "Sidebar tree", t.branch, worktreeAt(world, t.path)?.wt.head ?? "");
      return { summary: "created pull request #128", url: PR, output: `${pushed}${PR}\n` };
    },
    () => refused ? { summary: refused, output: asked } : ({
      summary: `pushed ${t.branch} to origin (new branch), but creating the pull request failed: ${refusal}`,
      output: `${pushed}pull request create failed: ${refusal}\n(exit 1)\n`,
    }),
  );
}

function openPROp(world: World, path: string): Promise<GitOp> {
  const t = resolveRemote(world, path);
  return world.gitops.submit(
    GitOpKind.PR_OPEN,
    `Open PR for ${label(t)}`,
    t,
    () => ({ summary: "opened pull request #128", url: PR, output: `$ gh pr view ${t.branch} --json url,number --jq .url\n${PR}\n$ open ${PR}\n` }),
    () => ({ summary: `no pull request found for branch "${t.branch}"`, output: `$ gh pr view ${t.branch} --json url,number --jq .url\nno pull requests found for branch "${t.branch}"\n` }),
  );
}

/** resolveFile: a file made absolute against the worktree and cleaned, its real path inside home. */
function resolveFile(t: OpTarget, file: string): string {
  if (!file) return "";
  const p = file.startsWith("/") ? file : `${t.path}/${file}`;
  const clean = cleanPath(p);
  if (!within(HOME, systemFolder(clean) ?? clean)) throw new CommandError("invalid", `invalid argument: ${file} is outside your home directory`);
  return clean;
}

/** The installed editor app with the bundle id (the store's editorApp and the command's installedEditor). */
export function editorApp(bundleId: string): (typeof EDITOR_APPS)[number] {
  const app = EDITOR_APPS.find((a) => a.bundleId === bundleId);
  if (!app) throw new CommandError("invalid", `invalid argument: no installed editor has bundle id "${bundleId}" (installed: ${EDITOR_APPS.map((a) => a.bundleId).join(", ") || "none"})`);
  return app;
}

/** worktree.open.editor (and workspace.open.editor's op). */
export function openEditorOp(world: World, path: string, file: string, line: number, appId: string): Promise<GitOp> {
  const t = resolvePath(world, path);
  const f = resolveFile(t, file);
  if (appId) {
    const app = editorApp(appId);
    const p = f || t.path;
    return world.gitops.submit(
      GitOpKind.OPEN_EDITOR,
      `Open ${base(p)} in ${app.name}`,
      t,
      () => ({ summary: `opened ${base(p)} in ${app.name}`, output: `$ open -b ${app.bundleId} ${p}\n` }),
      () => ({ summary: `open -b ${app.bundleId} ${p}: exit 1: LSOpenURLsWithRole() failed with error -10810`, output: `$ open -b ${app.bundleId} ${p}\n` }),
    );
  }
  const template = editorTemplate(world);
  let what = base(t.path);
  let argv: string[];
  if (f) {
    argv = editorArgs(template, f, line);
    what = base(f);
  } else argv = withPath(template, t.path);
  const cmd = [displayName(argv[0] ?? ""), ...argv.slice(1).map(quoteArg)].join(" ");
  const name = argv.length >= 3 && base(argv[0] ?? "") === "open" && argv[1] === "-a" ? base(argv[2] ?? "").replace(/\.app$/, "") : base(argv[0] ?? "");
  // The process does not start when its program is not there: the op fails with exec's error.
  const missing = execError(argv[0] ?? "");
  if (missing) world.gitops.failNext.add(GitOpKind.OPEN_EDITOR);
  return world.gitops.submit(
    GitOpKind.OPEN_EDITOR,
    `Open ${what} in editor`,
    t,
    () => ({ summary: `opened ${what} in ${name}`, output: `$ ${cmd}\n` }),
    () => (missing ? { summary: `${displayName(argv[0] ?? "")}: ${missing}`, output: `$ ${cmd}\n${missing}\n` } : { summary: `${cmd}: exit 1`, output: `$ ${cmd}\n` }),
  );
}

/** quoteArg (gitops Cmd.String): single-quoted when empty or holding a shell metacharacter. */
function quoteArg(a: string): string {
  return a !== "" && !/[ \t\n'"\\$`!*?[\]{}()<>|&;#~]/.test(a) ? a : `'${a.replaceAll("'", "'\\''")}'`;
}

/** displayName (gitops Cmd.String): a program's base name unless its path has a space. */
function displayName(name: string): string {
  const i = name.lastIndexOf("/");
  return i >= 0 && !name.includes(" ") ? name.slice(i + 1) : quoteArg(name);
}

/** Why exec cannot start the program ("" when it can): the editor CLIs below, /usr/bin/open, else the host's files and PATH. */
function execError(name: string): string {
  const runnable = (p: string) => {
    try {
      const st = statSync(p);
      return st.isFile() && (st.mode & 0o111) !== 0;
    } catch {
      return false;
    }
  };
  if (name.includes("/")) return name === "/usr/bin/open" || Object.values(EDITOR_BINS).includes(name) || runnable(name) ? "" : `fork/exec ${name}: no such file or directory`;
  if (EDITOR_BINS[name] || (process.env.PATH ?? "").split(delimiter).some((d) => runnable(join(d || ".", name)))) return "";
  return `exec: ${goQuote(name)}: executable file not found in $PATH`;
}

/** The editor CLIs on the mock daemon's PATH (fixture data): Cursor's. */
const EDITOR_BINS: Readonly<Record<string, string>> = { cursor: "/usr/local/bin/cursor" };
/** detectOrder. */
const DETECT_ORDER = ["cursor", "code", "zed", "subl", "windsurf"];
/** editorLines: how an editor's CLI takes a line (goto: -g file:line). */
const EDITOR_LINES: Readonly<Record<string, "goto" | "colon">> = { code: "goto", "code-insiders": "goto", cursor: "goto", windsurf: "goto", zed: "colon", subl: "colon" };

/** splitWords: words as a POSIX shell splits them, without expansion. */
function splitWords(s: string): string[] {
  const words: string[] = [];
  let cur = "";
  let inWord = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === " " || c === "\t" || c === "\n") {
      if (inWord) words.push(cur);
      cur = "";
      inWord = false;
    } else if (c === "'") {
      const j = s.indexOf("'", i + 1);
      if (j < 0) throw new CommandError("invalid", "invalid argument: editor command: unterminated single quote");
      cur += s.slice(i + 1, j);
      i = j;
      inWord = true;
    } else if (c === '"') {
      i++;
      for (; i < s.length && s[i] !== '"'; i++) {
        if (s[i] === "\\" && i + 1 < s.length && (s[i + 1] === '"' || s[i + 1] === "\\")) i++;
        cur += s[i] ?? "";
      }
      if (i >= s.length) throw new CommandError("invalid", "invalid argument: editor command: unterminated double quote");
      inWord = true;
    } else if (c === "\\") {
      if (i + 1 < s.length) cur += s[++i] ?? "";
      inWord = true;
    } else {
      cur += c ?? "";
      inWord = true;
    }
  }
  if (inWord) words.push(cur);
  return words;
}

/** withPath: {path} replaced in argv, or the path appended. */
function withPath(argv: readonly string[], path: string): string[] {
  const found = argv.some((a) => a.includes("{path}"));
  const out = argv.map((a) => a.replaceAll("{path}", path));
  return found ? out : [...out, path];
}

/** editorArgs: the file, at the line where the editor's CLI takes one. */
function editorArgs(template: readonly string[], file: string, line: number): string[] {
  const syntax = template.length > 0 && line > 0 ? EDITOR_LINES[base(template[0] ?? "")] : undefined;
  if (!syntax) return withPath(template, file);
  const target = `${file}:${String(line)}`;
  const argv = withPath(template, target);
  const i = argv.indexOf(target);
  if (syntax === "goto" && i > 0) argv.splice(i, 0, "-g");
  return argv;
}

/** guiEditors: the $VISUAL and $EDITOR values worth using from a daemon with no terminal. */
const GUI_EDITORS = ["code", "code-insiders", "cursor", "zed", "subl", "mate", "windsurf", "idea", "goland", "fleet", "nova", "bbedit", "open"];

/** The editor's lookPath: the CLIs below by name, else the program as exec finds it; undefined when it does not. */
function lookPath(name: string): string | undefined {
  if (!name.includes("/") && EDITOR_BINS[name]) return EDITOR_BINS[name];
  if (execError(name)) return undefined;
  return name.includes("/") ? name : ((process.env.PATH ?? "").split(delimiter).map((d) => join(d || ".", name)).find((p) => !execError(p)) ?? name);
}

/**
 * resolveEditor's template, its path left for withPath: the editor command setting (a bare
 * name looked up on PATH), else $VISUAL or $EDITOR when it names a GUI editor exec finds
 * (the daemon's environment: mock/daemonEnv.ts), else the first editor CLI on PATH, else
 * the first installed editor app (open -a).
 */
function editorTemplate(world: World): string[] {
  const configured = world.settings.value("gitops.editor_command");
  if (configured.trim() !== "") {
    const argv = splitWords(configured);
    const bin = argv[0] ?? "";
    if (!bin.includes("/") && EDITOR_BINS[bin]) argv[0] = EDITOR_BINS[bin];
    return argv;
  }
  for (const v of ["VISUAL", "EDITOR"]) {
    let argv: string[];
    try {
      argv = splitWords(daemonGetenv(v));
    } catch {
      continue;
    }
    if (argv.length === 0 || !GUI_EDITORS.includes(base(argv[0] ?? ""))) continue;
    const p = lookPath(argv[0] ?? "");
    if (p !== undefined) return [p, ...argv.slice(1)];
  }
  for (const name of DETECT_ORDER) {
    const p = EDITOR_BINS[name];
    if (p) return [p];
  }
  const app = EDITOR_APPS[0];
  return app ? ["/usr/bin/open", "-a", app.path] : [];
}

export function revealOp(world: World, path: string, file: string): Promise<GitOp> {
  const t = resolvePath(world, path);
  const p = resolveFile(t, file) || t.path;
  return world.gitops.submit(
    GitOpKind.REVEAL,
    `Open ${base(p)} in Finder`,
    t,
    () => ({ summary: `opened ${p} in Finder`, output: `$ open -R ${p}\n` }),
    () => ({ summary: `open -R ${p}: exit 1: The file ${p} does not exist.`, output: `$ open -R ${p}\n` }),
  );
}

/** OpenURL: only an absolute http(s) URL. */
export function openUrlOp(world: World, raw: string): Promise<GitOp> {
  const s = raw.trim();
  let u: URL | undefined;
  try {
    u = new URL(s);
  } catch {
    u = undefined;
  }
  if (!u || (u.protocol !== "http:" && u.protocol !== "https:") || !u.host) throw new CommandError("invalid", `invalid argument: "${raw}" is not an http(s) URL`);
  return world.gitops.submit(
    GitOpKind.OPEN_URL,
    `Open ${s}`,
    { path: "", projectId: "", branch: "" },
    () => ({ summary: `opened ${s}`, url: s, output: `$ open ${s}\n` }),
    () => ({ summary: `open ${s}: exit 1`, url: s, output: `$ open ${s}\n` }),
  );
}

/** GitOperation (commands_gitops_json.go): what ran, once it is done, as the verbs that ran it print it. */
export function gitOperationJson(op: GitOp): Record<string, unknown> {
  const at = (t: Timestamp | undefined) => (t ? wireTime(timestampDate(t).toISOString()) : undefined);
  const [startedAt, endedAt] = [at(op.startedAt), at(op.finishedAt)];
  return {
    id: op.id, kind: publicValue(GitOpKindSchema, op.kind), title: op.title, ...(op.worktreePath ? { worktree: op.worktreePath } : {}),
    ...(op.projectId ? { projectId: op.projectId } : {}), ...(op.branch ? { branch: op.branch } : {}), ...(startedAt ? { startedAt } : {}), ...(endedAt ? { endedAt } : {}),
    summary: op.summary, output: op.output, ...(op.url ? { url: op.url } : {}),
  };
}

/** gitOpResult: a succeeded op is its summary (and URL) and the op as JSON; a failed one an Unknown error carrying the op. */
export function gitOpResult(op: GitOp): InvokeOut {
  if (op.state === GitOpState.SUCCEEDED) {
    const message = op.url && !op.summary.includes(op.url) ? `${op.summary}: ${op.url}` : op.summary;
    return { message, resultJson: JSON.stringify(gitOperationJson(op)) };
  }
  let msg = `${op.title} failed: ${op.summary}`;
  const out = tailLines(op.output, 20);
  if (out) msg += `\n\n${out}`;
  throw new ConnectError(msg, Code.Unknown, undefined, [{ desc: GitOpSchema, value: op }]);
}

function tailLines(s: string, n: number): string {
  let ls = s.replace(/\n+$/, "").split("\n");
  if (ls.length > n) ls = ["…", ...ls.slice(ls.length - n)];
  return ls.join("\n").trim();
}

/** editor.list's table (formatEditorApps): tab-aligned columns two spaces apart. */
function editorTable(apps: readonly { name: string; bundleId: string; path: string }[]): string {
  if (apps.length === 0) return "no known editor app found in /Applications or ~/Applications";
  const rows = [["NAME", "BUNDLE ID", "PATH"], ...apps.map((a) => [a.name, a.bundleId, a.path])];
  const width = [0, 1].map((i) => Math.max(...rows.map((r) => (r[i] ?? "").length)) + 2);
  return rows.map((r) => r.map((c, i) => (i < 2 ? c.padEnd(width[i] ?? 0) : c)).join("")).join("\n");
}

/** The CLI sent a directory no registered worktree holds: Run refuses it (outsideErr). */
function outside(world: World, ctx: UiContext | undefined): boolean {
  const path = ctx?.activeWorktreePath ?? "";
  return path !== "" && !worktreeAt(world, path);
}

/** What the git and GitHub commands of a worktree need of it (commands_gitops.go). */
function remoteRules(world: World) {
  const hasWorktree = (ctx: UiContext | undefined) => (ctx?.activeWorktreePath ?? "") !== "";
  const localOnly = (ctx: UiContext | undefined) => {
    const p = projectFor(world, ctx);
    return p !== undefined && isLocalOnly(p);
  };
  const slug = (ctx: UiContext | undefined) => projectFor(world, ctx)?.githubSlug ?? "";
  const hasRemote = (ctx: UiContext | undefined) => outside(world, ctx) || (hasWorktree(ctx) && !notGit(world, ctx) && !localOnly(ctx));
  const hasGitHub = (ctx: UiContext | undefined) => outside(world, ctx) || (hasRemote(ctx) && slug(ctx) !== "");
  const whyNoRemote = (ctx: UiContext | undefined) => {
    if (!hasWorktree(ctx)) return "";
    if (notGit(world, ctx)) return "project is not a git repository";
    if (localOnly(ctx)) return "repository has no remote";
    return "";
  };
  const whyNoGitHub = (ctx: UiContext | undefined) => whyNoRemote(ctx) || (hasWorktree(ctx) && slug(ctx) === "" ? "repository is not on GitHub" : "");
  return { hasWorktree, hasRemote, hasGitHub, whyNoRemote, whyNoGitHub };
}

/**
 * GitOpsDeps.GitHubCheck: why the worktree's branch has no pull request to open on GitHub, as
 * the error pr.open --browser gives; null when it has one to look for. The browser row is there
 * only then.
 */
export function gitHubRefusal(world: World, ctx: UiContext | undefined): CommandError | null {
  const at = ctx?.activeWorktreePath ?? "";
  if (!at) return new CommandError("invalid", "needs a worktree whose branch's pull request to open, or the pull request's number");
  if (outside(world, ctx)) return new CommandError("invalid", `${at} is not inside a registered project: run it inside a project's worktree, or pass --worktree`);
  const { hasGitHub, whyNoGitHub } = remoteRules(world);
  return hasGitHub(ctx) ? null : new CommandError("unavailable", `pr.open: not available in this context: ${whyNoGitHub(ctx)}`);
}

/** pr.open --browser with no number: the branch's pull request of the worktree, on GitHub. */
export async function openBranchPullRequest(world: World, worktree: string): Promise<InvokeOut> {
  return gitOpResult(await openPROp(world, worktree));
}

/**
 * The git and GitHub commands of a worktree. fetchProject is git.fetch --project, and git.fetch
 * where there is nothing to fetch: the project store's (areas/projects.ts).
 */
export function gitOpsCommands(world: World, fetchProject: (id: string) => Promise<InvokeOut>): CommandEntry[] {
  const { hasWorktree, hasRemote, hasGitHub, whyNoRemote, whyNoGitHub } = remoteRules(world);
  const hasProject = (ctx: UiContext | undefined) => (ctx?.activeProjectId ?? "") !== "";
  // guard: a git.* or pr.* command's worktree must be in a project.
  const guarded =
    (run: (ctx: UiContext | undefined, args: Record<string, string>) => Promise<InvokeOut>) =>
    (ctx: UiContext | undefined, args: Record<string, string>): Promise<InvokeOut> => {
      if (outside(world, ctx)) {
        throw new CommandError("invalid", `${ctx?.activeWorktreePath ?? ""} is not inside a registered project: run it inside a project's worktree, or pass --worktree`);
      }
      return run(ctx, args);
    };
  return [
    verb("git.fetch", {
      // A worktree without a remote has nothing to fetch: its project is read again.
      when: (ctx) => hasRemote(ctx) || hasProject(ctx),
      whyUnavailable: whyNoRemote,
      run: (ctx, a) => {
        if (givenArg(ctx, "project") || !hasRemote(ctx)) return fetchProject(a.project ?? "");
        return guarded(async (_ctx, a) => gitOpResult(await fetchOp(world, a.worktree ?? "")))(ctx, a);
      },
    }),
    verb("git.pull", { when: hasRemote, whyUnavailable: whyNoRemote, run: guarded(async (_ctx, a) => gitOpResult(await pullOp(world, a.worktree ?? "", a.rebase === "true"))) }),
    verb("git.push", { when: hasRemote, whyUnavailable: whyNoRemote, run: guarded(async (_ctx, a) => gitOpResult(await pushOp(world, a.worktree ?? "", a["force-with-lease"] === "true"))) }),
    verb("pr.create", {
      when: hasGitHub,
      whyUnavailable: whyNoGitHub,
      // linkCallerPR: the pull request goes to the calling thread (Context.CallerThreadID), as thread.pr.link.
      run: guarded(async (ctx, a) => {
        const op = await createPROp(world, a.worktree ?? "", a.base ?? "");
        const out = gitOpResult(op);
        const thread = callerThread(ctx);
        if (!thread || !op.url) return out;
        const linked = world.linkCallerPR(thread, op.url);
        const json = { ...(JSON.parse(out.resultJson) as Record<string, unknown>), threadLink: linked.link };
        return { message: `${out.message}\n${linked.line}`, resultJson: JSON.stringify(json) };
      }),
    }),
    verb("worktree.open.editor", {
      when: hasWorktree,
      run: async (_ctx, a) => {
        const line = Number(a.line ?? "0");
        if (line < 0) throw new CommandError("invalid", `line ${String(line)} is negative`);
        return gitOpResult(await openEditorOp(world, a.worktree ?? "", a.file ?? "", line, (a.app ?? "").trim()));
      },
    }),
    verb("editor.list", {
      run: async () => ({ message: editorTable(EDITOR_APPS), resultJson: JSON.stringify(await world.operationResult("editor.list")) }),
    }),
    verb("worktree.reveal", { when: hasWorktree, run: async (_ctx, a) => gitOpResult(await revealOp(world, a.worktree ?? "", a.file ?? "")) }),
    verb("url.open", { run: async (_ctx, a) => ({ message: gitOpResult(await openUrlOp(world, a.url ?? "")).message, resultJson: "" }) }),
  ];
}

export const gitOpsService: AreaService<typeof GitOpsService> = () => ({
  listEditorApps: () => ({ apps: EDITOR_APPS }),
});
