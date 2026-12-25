/**
 * The daemon's path rules for the file viewer, the writer and the preview (internal/fsx
 * read.go and write.go, internal/preview floor.go), over the mock's paths: where a read may
 * go, what a write may not touch, and what no grant may serve. Pure.
 *
 * The mock has one config home (~/.code-foundry) and the temp folders /tmp and /private/tmp;
 * its paths have macOS's own links (/tmp, /var and /etc into /private) and the links
 * mock/files.ts records for ReadFile's real_path.
 */
import { Code, ConnectError } from "@connectrpc/connect";
import { HOME } from "./filesystem";

/** fsx.TempRoots: the temp folders, as spelled and resolved. */
export const TEMP_ROOTS = ["/tmp", "/private/tmp"];

/** The config home (paths.Paths.Home) and the trees in it a grant may read or a write reach. */
export const CONFIG_HOME = `${HOME}/.code-foundry`;
const CHECKOUTS = [`${CONFIG_HOME}/worktrees`, `${CONFIG_HOME}/projects`];
/** paths.ArtifactVersions: the versions kept of artifacts, which nothing writes. */
export const VERSIONS_ROOT = `${CONFIG_HOME}/artifact-versions`;
/** paths.Artifacts and paths.PagesLink, the link with its name before 1.0.0. */
const READABLE = [...CHECKOUTS, `${CONFIG_HOME}/artifacts`, `${CONFIG_HOME}/pages`, VERSIONS_ROOT];

/** preview.credentialPaths: no grant serves them, whatever its scope. */
const CREDENTIALS = [".ssh", ".gnupg", ".aws", ".azure", ".kube", ".docker", ".config", ".claude", ".claude.json", ".netrc", ".git-credentials", ".npmrc", ".pypirc", "Library"].map((c) => `${HOME}/${c}`);

/** fsx.Within: p is root or below it. */
export function within(root: string, p: string): boolean {
  return p === root || p.startsWith(root === "/" ? "/" : `${root}/`);
}

/** filepath.Clean of an absolute path. */
export function cleanAbs(p: string): string {
  const out: string[] = [];
  for (const seg of p.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") out.pop();
    else out.push(seg);
  }
  return `/${out.join("/")}`;
}

/** macOS's links at the root: /tmp, /var and /etc are /private's, as EvalSymlinks resolves them. */
const SYSTEM_LINKS = ["/tmp", "/var", "/etc"];

/** A clean absolute path with macOS's root links followed. */
export function systemReal(p: string): string {
  for (const l of SYSTEM_LINKS) if (within(l, p)) return `/private${p}`;
  return p;
}

export const inTemp = (p: string) => TEMP_ROOTS.some((t) => within(t, p));
/** ReadRoots.Allows: under home or a temp folder. */
export const readable = (p: string) => within(HOME, p) || inTemp(p);

/** An fsx error: InvalidArgument, its message prefixed as fsx.ErrInvalidArgument wraps it. */
export function invalidArg(msg: string): ConnectError {
  return new ConnectError(`invalid argument: ${msg}`, Code.InvalidArgument);
}

/** fsx.ResolveReadPath: path absolute and clean, "~" home, a relative one against an absolute base_dir. */
export function resolveReadPath(baseDir: string, path: string): string {
  if (path === "") throw invalidArg("path is required");
  if (path === "~" || path.startsWith("~/")) return cleanAbs(HOME + path.slice(1));
  if (path.startsWith("/")) return cleanAbs(path);
  if (!baseDir.startsWith("/")) throw invalidArg(`relative path ${JSON.stringify(path)} needs an absolute base_dir`);
  return cleanAbs(`${baseDir}/${path}`);
}

/** inHome: p in the config home outside the trees `open` names. */
function inConfigHomeOutside(p: string, open: readonly string[]): boolean {
  return within(CONFIG_HOME, p) && !open.some((o) => within(o, p));
}

/** Floor.Guarded: p lies in a tree no grant may read (the config home outside its open trees, a credential folder). */
export function guarded(p: string): boolean {
  return inConfigHomeOutside(p, READABLE) || CREDENTIALS.some((c) => within(c, p));
}

/** preview.PageFiles: p is refused to every page, whatever the File tab shows. */
const PAGE_REFUSED = [
  ".ssh", ".gnupg", ".aws", ".azure", ".kube", ".netrc", ".git-credentials", ".npmrc", ".pypirc",
  ".claude.json", ".claude/.credentials.json", ".config/gh/hosts.yml", ".config/git/credentials", ".config/gcloud",
  ".docker/config.json", ".cargo/credentials", ".cargo/credentials.toml", "Library/Keychains",
].map((c) => `${HOME}/${c}`);

export function pageRefused(p: string): boolean {
  return inConfigHomeOutside(p, READABLE) || PAGE_REFUSED.some((c) => within(c, p));
}

/** paths.Shown: the files of the config home that the app opens for the user to edit, as paths in it. */
const SHOWN = [/^settings\.toml$/, /^workspaces\/[^/]+\/(CLAUDE|AGENTS)\.md$/, /^skills\/disabled\/[^/]+\/SKILL\.md$/];

/**
 * Floor.Showable by its path (the caller checks that a file is there, and no folder): a file that
 * pages may not read and that the user may show to a plugin's view of a File tab, which is any of
 * them but those of the config home that the app does not open for the user.
 */
export function pageShowable(real: string): boolean {
  return !inConfigHomeOutside(real, READABLE) || SHOWN.some((r) => r.test(real.slice(CONFIG_HOME.length + 1)));
}

/** fsx.Reader.Check of p, which a page reaches by the path asked. */
export function checkPageRead(p: string, asked = p): void {
  if (pageRefused(p)) throw invalidArg(`keys and Code Foundry's own data may not be read: ${asked}`);
}

/** Floor.InConfigHome: a write may not reach p (the config home outside its checkouts, p's own directory asked too). */
export function inConfigHome(p: string): boolean {
  const dir = p.slice(0, p.lastIndexOf("/")) || "/";
  return inConfigHomeOutside(p, CHECKOUTS) || inConfigHomeOutside(dir, CHECKOUTS);
}

/** paths.ThreadWrites: the trees in the config home that threads write in themselves. */
const THREAD_WRITES = [...CHECKOUTS, `${CONFIG_HOME}/artifacts`, `${CONFIG_HOME}/pages`];

/** Floor.KeptFromThreads: file.write may not reach p (the config home outside what threads write in, p's own directory asked too). */
export function keptFromThreads(p: string): boolean {
  const dir = p.slice(0, p.lastIndexOf("/")) || "/";
  return inConfigHomeOutside(p, THREAD_WRITES) || inConfigHomeOutside(dir, THREAD_WRITES);
}

/** fsx.inGitDir: p is a repository's .git or under one, its name in any case. */
export function inGitDir(p: string): boolean {
  return p.split("/").some((name) => name.toLowerCase() === ".git");
}

/**
 * Floor.ScopeOK: dir may be a grant's whole tree: under home or a temp folder, not guarded,
 * and holding none of home, a temp folder, the config home or a credential folder.
 */
export function scopeOK(dir: string): boolean {
  if (!readable(dir) || guarded(dir)) return false;
  return ![CONFIG_HOME, ...CREDENTIALS, HOME, ...TEMP_ROOTS].some((g) => within(dir, g));
}

/** fsx.MediaType: the video and audio types the File tab plays, by extension. */
const MEDIA: Record<string, string> = {
  ".mp4": "video/mp4", ".m4v": "video/mp4", ".mov": "video/quicktime", ".webm": "video/webm",
  ".mp3": "audio/mpeg", ".wav": "audio/wav", ".m4a": "audio/mp4", ".aac": "audio/aac",
  ".ogg": "audio/ogg", ".flac": "audio/flac",
};

export function mediaType(p: string): string | undefined {
  const name = p.slice(p.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  return dot < 0 ? undefined : MEDIA[name.slice(dot).toLowerCase()];
}

/** preview's escapeSegment: every byte but the unreserved and sub-delimiter characters percent-encoded. */
export function escapeSegment(s: string): string {
  let out = "";
  for (const b of Buffer.from(s, "utf8")) {
    const c = String.fromCharCode(b);
    out += /[A-Za-z0-9\-._~!$&'()*+,;=:@]/.test(c) ? c : `%${b.toString(16).toUpperCase().padStart(2, "0")}`;
  }
  return out;
}

/** preview's escapePath: each segment of a slash-separated path. */
export function escapePath(rel: string): string {
  return rel.split("/").map(escapeSegment).join("/");
}
