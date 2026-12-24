/**
 * The project and workspace stores' rules and words, as internal/store/project
 * (notfound.go, nogit.go, branch names) and internal/store/workspace (resolve.go,
 * store.go) have them: pure functions over what World holds, so World's methods, the
 * area's commands and its RPCs say the same thing.
 */
import { CommandError } from "../errors";
import { HOME, projectFolder } from "../filesystem";
import { goQuote } from "../invoke";

/** What a rule needs of a project: World's MockProject has it. */
export interface ProjectLike {
  id: string;
  name: string;
  path: string;
  worktrees: readonly { path: string }[];
}

/** What a rule needs of a workspace: World's MockWorkspace has it. */
export interface WorkspaceLike {
  id: string;
  name: string;
  members: string[];
  rootPath: string;
  defaultPrimary: string;
}

/** workspace.PrimaryWorkspace: the keyword naming a workspace's own folder as a primary. */
export const PRIMARY_WORKSPACE = "workspace";

/** fsx.Within: path is root or inside it, in any case (APFS). */
export function within(root: string, path: string): boolean {
  if (root === "/") return path.startsWith("/");
  if (path.length < root.length || path.slice(0, root.length).toLowerCase() !== root.toLowerCase()) return false;
  return path.length === root.length || path[root.length] === "/";
}

// ---- the project store's errors ----------------------------------------------------

/** errNoProject: an unknown project id. */
export function noProject(id: string): CommandError {
  return new CommandError("notfound", `not found: no project ${goQuote(id)}`);
}

/** errNoWorktree: a worktree path the project does not have, named by the project's name. */
export function noWorktree(path: string, project: string): CommandError {
  return new CommandError("notfound", `not found: no worktree ${goQuote(path)} in project ${project}`);
}

/** requireGit: a project without git refuses what needs git. */
export function notGitRepository(name: string): CommandError {
  return new CommandError("unavailable", `failed precondition: ${name} is not a git repository`);
}

/**
 * `git check-ref-format --branch` for a new branch name: what git refuses, so the
 * store's InvalidArgument `invalid branch name "x"` comes where the daemon's does.
 */
export function validBranchName(b: string): boolean {
  if (b === "" || b.startsWith("-") || b === "@" || b.endsWith("/") || b.endsWith(".") || b.startsWith("/")) return false;
  if (b.includes("..") || b.includes("@{") || b.includes("//")) return false;
  // eslint-disable-next-line no-control-regex
  if (/[\x00-\x20\x7f~^:?*[\\]/.test(b)) return false;
  return b.split("/").every((c) => c !== "" && !c.startsWith(".") && !c.endsWith(".lock"));
}

// ---- workspace.ResolveProject and friends --------------------------------------------

/**
 * workspace.ResolveProject: a registered project by id, by name when exactly one has it,
 * or by an absolute path inside its folder or any of its worktrees (the deepest).
 */
export function resolveProject<P extends ProjectLike>(projects: Iterable<P>, raw: string): P {
  const ref = raw.trim();
  if (ref === "") throw new CommandError("invalid", "invalid argument: a project is required");
  const all = [...projects];
  const byId = all.find((r) => r.id === ref);
  if (byId) return byId;
  const named = all.filter((r) => r.name === ref);
  if (named.length === 1 && named[0]) return named[0];
  if (named.length > 1) {
    throw new CommandError("invalid", `invalid argument: more than one project is named ${goQuote(ref)}; use its id: ${named.map((r) => `${r.id} (${r.path})`).join(", ")}`);
  }
  if (ref.startsWith("/")) {
    let best: P | undefined;
    let depth = -1;
    for (const r of all) {
      for (const root of [r.path, ...r.worktrees.map((w) => w.path)]) {
        if (within(root, ref) && root.length > depth) {
          best = r;
          depth = root.length;
        }
      }
    }
    if (best) return best;
  }
  throw new CommandError("notfound", `not found: project ${goQuote(ref)} is not registered (add it with \`code-foundry project add <folder>\`)`);
}

/** workspace.IsKeyword: ref is "workspace" (any case) and no project answers to it. */
export function isKeyword(projects: Iterable<ProjectLike>, ref: string): boolean {
  if (ref.trim().toLowerCase() !== PRIMARY_WORKSPACE) return false;
  try {
    resolveProject(projects, ref);
    return false;
  } catch {
    return true;
  }
}

/** memberRef: one of w's members, by id, a member's name, or anything resolveProject resolves to a member. */
export function memberRef(w: WorkspaceLike, projects: ReadonlyMap<string, ProjectLike>, raw: string): string {
  const ref = raw.trim();
  if (ref === "") throw new CommandError("invalid", "invalid argument: a project is required");
  if (w.members.includes(ref)) return ref;
  for (const id of w.members) if (projects.get(id)?.name === ref) return id;
  try {
    const r = resolveProject(projects.values(), ref);
    if (w.members.includes(r.id)) return r.id;
  } catch {
    // falls through to the not-a-member answer
  }
  throw new CommandError("notfound", `not found: ${goQuote(ref)} is not a member of workspace ${w.name}`);
}

/** ResolveWorkspace: by id, then by name in any case (NFC). */
export function resolveWorkspace<W extends WorkspaceLike>(workspaces: Iterable<W>, raw: string): W {
  const key = raw.trim();
  if (key === "") throw new CommandError("invalid", "invalid argument: a workspace id or name is required");
  const all = [...workspaces];
  const w = all.find((x) => x.id === key) ?? named(all, key);
  if (!w) throw new CommandError("notfound", `not found: no workspace ${goQuote(key)} (code-foundry workspace list)`);
  return w;
}

/** Snapshot.Named: the workspace with this name, in any case (NFC). */
export function named<W extends WorkspaceLike>(workspaces: readonly W[], name: string): W | undefined {
  const n = name.trim().normalize("NFC").toLowerCase();
  return workspaces.find((w) => w.name.normalize("NFC").toLowerCase() === n);
}

/** fallbackPrimary: the first member left of a workspace without root, else "workspace". */
export function fallbackPrimary(w: WorkspaceLike): string {
  return !w.rootPath && w.members.length > 0 ? (w.members[0] ?? PRIMARY_WORKSPACE) : PRIMARY_WORKSPACE;
}

/** DropMember: pid leaves w; a default primary that was pid moves (fallbackPrimary). */
export function dropMember(w: WorkspaceLike, pid: string): void {
  w.members = w.members.filter((id) => id !== pid);
  if (w.defaultPrimary === pid) w.defaultPrimary = fallbackPrimary(w);
}

const ID_PATTERN = /^w-[0-9a-fA-F]{12}$/;

/** cleanName: trimmed, NFC, one line of at most 100 bytes, not the keyword, not id-shaped. */
export function cleanName(raw: string): string {
  const name = raw.trim().normalize("NFC");
  if (name === "") throw new CommandError("invalid", "invalid argument: a workspace name is required");
  if (Buffer.byteLength(name, "utf8") > 100 || /\p{Cc}/u.test(name)) throw new CommandError("invalid", "invalid argument: name must be one line of at most 100 bytes");
  if (name.toLowerCase() === PRIMARY_WORKSPACE) throw new CommandError("invalid", `invalid argument: ${goQuote(name)} is reserved (it names a workspace as a thread's primary)`);
  if (ID_PATTERN.test(name)) throw new CommandError("invalid", `invalid argument: ${goQuote(name)} looks like a workspace id; pick another name`);
  return name;
}

/** nameFree: no workspace's id is the name, and no other workspace has it (any case). */
export function nameFree(workspaces: readonly WorkspaceLike[], name: string, except: string): void {
  for (const w of workspaces) {
    if (w.id.toLowerCase() === name.toLowerCase()) throw new CommandError("invalid", `invalid argument: ${goQuote(name)} is the id of workspace ${w.name}; pick another name`);
  }
  const other = named(workspaces, name);
  if (other && other.id !== except) throw new CommandError("unavailable", `failed precondition: a workspace named ${goQuote(other.name)} exists (${other.id})`);
}

/**
 * SYSTEM_FOLDERS: the folders outside home the mock's disk has, as a Mac has them, each
 * to its real path (EvalSymlinks: /etc, /tmp and /var are links into /private).
 */
const SYSTEM_FOLDERS: Readonly<Record<string, string>> = {
  "/": "/",
  "/Applications": "/Applications",
  "/Library": "/Library",
  "/Users": "/Users",
  "/etc": "/private/etc",
  "/opt": "/opt",
  "/private": "/private",
  "/private/etc": "/private/etc",
  "/private/tmp": "/private/tmp",
  "/private/var": "/private/var",
  "/tmp": "/private/tmp",
  "/usr": "/usr",
  "/var": "/private/var",
};

/** systemFolder: the real path of a folder outside home the mock's disk has, else undefined. */
export function systemFolder(abs: string): string | undefined {
  return SYSTEM_FOLDERS[cleanPath(abs)];
}

/** cleanPath: filepath.Clean of an absolute path ("." and ".." segments, doubled and trailing slashes). */
export function cleanPath(abs: string): string {
  const out: string[] = [];
  for (const seg of abs.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") out.pop();
    else out.push(seg);
  }
  return `/${out.join("/")}`;
}

/**
 * rootFolder (internal/store/workspace/store.go): absolute, then a folder (os.Stat), then
 * its real path inside home but not home. The message names the path as given until the
 * folder check passes, the real path after.
 */
function rootFolder(root: string): string {
  if (!root.startsWith("/")) throw new CommandError("invalid", `invalid argument: root ${goQuote(root)} must be an absolute path`);
  const clean = cleanPath(root);
  const system = SYSTEM_FOLDERS[clean];
  if (system === undefined && !projectFolder(clean)) throw new CommandError("invalid", `invalid argument: root ${root} is not a folder`);
  const real = system ?? clean;
  if (!within(HOME, real)) throw new CommandError("invalid", `invalid argument: root ${real} is outside your home directory`);
  if (real === HOME) throw new CommandError("invalid", "invalid argument: your home directory cannot be a workspace's root (its .claude is your own Claude config); pick a folder inside it");
  return real;
}

/**
 * cleanRoot: "" for none; else rootFolder's real path, in no registered project's folder
 * or worktree.
 */
export function cleanRoot(raw: string, projects: Iterable<ProjectLike>): string {
  const trimmed = raw.trim();
  if (trimmed === "") return "";
  const root = rootFolder(trimmed);
  for (const r of projects) {
    for (const p of [r.path, ...r.worktrees.map((w) => w.path)]) {
      if (p && within(p, root)) throw new CommandError("invalid", `invalid argument: root ${root} is inside project ${r.name} (${p}); add the project with projects instead`);
    }
  }
  return root;
}

/**
 * describeWorkspace (internal/command/commands_workspace.go): "shop (w-…): 2 projects
 * (api, web), starts in api, root R, folder D", project ids named through name.
 */
export function describeWorkspace(w: { id: string; name: string; members: readonly string[]; defaultPrimary: string; rootPath: string; rootMissing: boolean; managedDir: string }, name: (id: string) => string): string {
  const n = w.members.length;
  let s = `${w.name} (${w.id}): ${String(n)} ${n === 1 ? "project" : "projects"}`;
  if (n > 0) s += ` (${w.members.map(name).join(", ")})`;
  let p = w.defaultPrimary;
  if (p) {
    if (p !== PRIMARY_WORKSPACE) {
      const pn = name(p);
      p = pn.toLowerCase() === PRIMARY_WORKSPACE ? `project ${pn} (${p})` : pn;
    }
    s += `, starts in ${p}`;
  }
  if (w.rootPath) {
    s += `, root ${w.rootPath}`;
    if (w.rootMissing) s += " (missing: workspace edit --root)";
  }
  return `${s}, folder ${w.managedDir}`;
}

/** A remote URL with a scheme and host (Go's url.Parse with Scheme and Host set): its scheme, host name (no user or port) and path. */
function urlParts(remote: string): { scheme: string; host: string; path: string } | null {
  const m = /^([A-Za-z][A-Za-z0-9+.-]*):\/\/([^/?#]*)([^?#]*)/.exec(remote);
  if (!m) return null;
  const auth = m[2] ?? "";
  const hostPort = auth.slice(auth.lastIndexOf("@") + 1);
  const host = hostPort.startsWith("[") ? hostPort.slice(1, hostPort.indexOf("]")) : hostPort.replace(/:\d*$/, "");
  return { scheme: (m[1] ?? "").toLowerCase(), host, path: m[3] ?? "" };
}

/** githubHosts: remote hosts treated as GitHub. */
const GITHUB_HOSTS = new Set(["github.com", "www.github.com", "ssh.github.com"]);

/**
 * parseGitHubSlug (store/project/parse.go): "owner/name" from a GitHub remote URL
 * (git@github.com:o/n.git, ssh://, https://, git://), else "".
 */
export function parseGitHubSlug(raw: string): string {
  const remote = raw.trim();
  let host: string;
  let p: string;
  const u = urlParts(remote);
  if (u && u.host !== "") {
    if (!["https", "http", "ssh", "git", "git+ssh", "ssh+git"].includes(u.scheme)) return "";
    host = u.host;
    p = u.path;
  } else {
    const at = remote.indexOf("@");
    const colon = remote.indexOf(":");
    if (colon < 0 || remote.slice(0, colon).includes("/")) return "";
    host = remote.slice(at + 1, colon);
    p = remote.slice(colon + 1);
  }
  if (!GITHUB_HOSTS.has(host.toLowerCase())) return "";
  p = p.replace(/^\/+|\/+$/g, "").replace(/\.git$/, "");
  const slash = p.indexOf("/");
  if (slash < 0) return "";
  const owner = p.slice(0, slash);
  const name = p.slice(slash + 1);
  if (owner === "" || name === "" || name.includes("/")) return "";
  return `${owner}/${name}`;
}

/**
 * originPath (store/project/parse.go): a remote URL's path without its host, user and
 * credentials ("org/repo.git" for git@host-alias:org/repo.git, "/org/repo.git" for an
 * https URL, the path itself for a local one); "" for no remote.
 */
export function originPathOf(raw: string): string {
  const remote = raw.trim();
  if (remote === "") return "";
  const u = urlParts(remote);
  if (u && (u.host !== "" || u.scheme === "file")) return u.path;
  const colon = remote.indexOf(":");
  if (colon >= 0 && !remote.slice(0, colon).includes("/")) return remote.slice(colon + 1);
  return remote;
}
