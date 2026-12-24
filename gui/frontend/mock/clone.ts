/**
 * ProjectService.SearchGitHub, LookupGitHub and Clone over a fixed set of GitHub
 * repositories (the Add Project dialog's GitHub tab).
 *
 * - Search matches owner/name and description, case-insensitively, at most 20.
 * - Lookup is case-insensitive and answers GitHub's spelling; anything else is NotFound.
 * - Clone streams five progress lines over ~1.5s (one transient), then registers the
 *   clone (world.addClone) and ends with it. A repository named "fail" fails after three
 *   lines with gh's last lines as the message; a destination that exists
 *   (octo-org/already-here, or anything cloned before) is AlreadyExists.
 * - Before cloning, like the clone store: a malformed owner/repo is InvalidArgument, a
 *   clone of a destination already being cloned is refused (busy), and so is one whose
 *   owner folder is a registered git project (nested).
 */
import { Code, ConnectError } from "@connectrpc/connect";
import type { MessageInitShape } from "@bufbuild/protobuf";
import { RepositoryVisibility, type CloneProjectEventSchema, type GitHubRepositorySchema } from "../src/gen/codefoundry/v1/project_pb";
import { validSlug } from "./create";
import { goQuote } from "./invoke";
import { HOME } from "./filesystem";
import type { World } from "./world";

type GitHubRepoInit = MessageInitShape<typeof GitHubRepositorySchema>;
type CloneEventInit = MessageInitShape<typeof CloneProjectEventSchema>;

export const PROJECTS = `${HOME}/.code-foundry/projects`;

interface Fixture {
  owner: string;
  name: string;
  description?: string;
  visibility?: RepositoryVisibility;
  archived?: boolean;
  fork?: boolean;
}

const fixtures: Fixture[] = [
  { owner: "alexwaumann", name: "code-foundry", description: "Desktop app for running fleets of Claude Code sessions across git worktrees" },
  { owner: "alexwaumann", name: "dotfiles", description: "My configuration files" },
  { owner: "alexwaumann", name: "quest-board", description: "Side quests, tracked", visibility: RepositoryVisibility.PRIVATE },
  { owner: "octo-org", name: "fail", description: "A repository whose clone fails (mock)" },
  { owner: "octo-org", name: "already-here", description: "Its destination folder exists already (mock)" },
  { owner: "octo-org", name: "legacy-api", description: "The old API, kept for reference", visibility: RepositoryVisibility.INTERNAL, archived: true },
  { owner: "octo-org", name: "Hello-World", description: "My first repository on GitHub!" },
  { owner: "ghostty-org", name: "ghostty", description: "Ghostty is a fast, feature-rich, and cross-platform terminal emulator" },
  { owner: "cli", name: "cli", description: "GitHub’s official command line tool" },
  { owner: "charmbracelet", name: "bubbletea", description: "A powerful little TUI framework" },
  { owner: "dev", name: "cli-fork", description: "A fork of cli/cli", fork: true },
  { owner: "connectrpc", name: "connect-go", description: "The Go implementation of Connect: Protobuf RPC that works" },
];

/** Destinations that exist on the mock's disk (clones add theirs). */
const existing = new Set<string>();

/** Whether a clone destination exists on the mock's disk (ProjectService.Register adds it as git). */
export function cloneExists(path: string): boolean {
  return existing.has(path.toLowerCase());
}

export function resetClones(): void {
  existing.clear();
  existing.add(`${PROJECTS}/octo-org/already-here`.toLowerCase());
}
resetClones();

function destination(owner: string, name: string): string {
  return `${PROJECTS}/${owner}/${name}`;
}

function toMsg(f: Fixture): GitHubRepoInit {
  const path = destination(f.owner, f.name);
  return {
    owner: f.owner,
    name: f.name,
    description: f.description ?? "",
    visibility: f.visibility ?? RepositoryVisibility.PUBLIC,
    isArchived: f.archived ?? false,
    isFork: f.fork ?? false,
    url: `https://github.com/${f.owner}/${f.name}`,
    clonePath: path,
    clonePathExists: existing.has(path.toLowerCase()),
  };
}

export function searchGitHub(query: string): { repositories: GitHubRepoInit[]; total: number } {
  const q = query.trim().toLowerCase();
  if (!q) throw new ConnectError("invalid argument: empty search", Code.InvalidArgument);
  if ((query.trim().match(/[\s\S]/gu) ?? []).length > 256) throw new ConnectError("invalid argument: search is longer than 256 characters", Code.InvalidArgument);
  const hits = fixtures.filter((f) => `${f.owner}/${f.name} ${f.description ?? ""}`.toLowerCase().includes(q));
  return { repositories: hits.slice(0, 20).map(toMsg), total: hits.length };
}

function find(owner: string, name: string): Fixture | undefined {
  return fixtures.find((f) => f.owner.toLowerCase() === owner.toLowerCase() && f.name.toLowerCase() === name.toLowerCase());
}

/** gh.NormalizeSlug's pattern (internal/store/gh slugRE), over the lower-cased, trimmed slug. */
const SLUG = /^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9._-]{1,100}$/;

export function lookupGitHub(owner: string, name: string): { repository: GitHubRepoInit } {
  // gh.NormalizeSlug: a slug that is not "owner/name" is refused before GitHub is asked.
  owner = owner.trim();
  name = name.trim();
  const slug = `${owner}/${name}`;
  const s = slug.toLowerCase();
  if (!SLUG.test(s) || s.endsWith("/.") || s.endsWith("/..")) throw new ConnectError(`invalid repository slug (want "owner/name"): ${goQuote(slug)}`, Code.InvalidArgument);
  const f = find(owner, name);
  if (!f) throw new ConnectError(`not found on github: Could not resolve to a Repository with the name '${owner}/${name}'.`, Code.NotFound);
  return { repository: toMsg(f) };
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => {
      clearTimeout(t);
      reject(new ConnectError("clone canceled", Code.Canceled));
    });
  });
}

const progress = (line: string, transient = false): CloneEventInit => ({ event: { case: "progress", value: { line, transient } } });

/** Destinations being cloned now (the store's busy set). */
const running = new Set<string>();

export async function* cloneRepo(world: World, rawOwner: string, rawName: string, signal: AbortSignal): AsyncGenerator<CloneEventInit> {
  const owner = rawOwner.trim();
  const name = rawName.trim();
  if (!validSlug(`${owner}/${name}`)) throw new ConnectError(`invalid argument: "${owner}/${name}" is not a GitHub owner/repo`, Code.InvalidArgument);
  const f = find(owner, name);
  const dest = destination(f?.owner ?? owner, f?.name ?? name);
  const key = dest.toLowerCase();
  if (running.has(key)) throw new ConnectError(`clone already running: ${dest} is being cloned`, Code.FailedPrecondition);
  if (existing.has(key)) throw new ConnectError(`${dest} already exists`, Code.AlreadyExists);
  const parent = dest.slice(0, dest.lastIndexOf("/"));
  if ([...world.projects.values()].some((p) => p.git !== false && p.path.toLowerCase() === parent.toLowerCase())) {
    throw new ConnectError(`inside another repository: ${parent} is a git repository (a project named ${owner}?); cloning ${owner}/${name} there would put it inside that one`, Code.FailedPrecondition);
  }
  running.add(key);
  try {
    yield* cloneInto(world, owner, name, f, dest, signal);
  } finally {
    running.delete(key);
  }
}

/** The whole clone, for the project.add --repo command (no stream): the registered project's message. */
export async function cloneNow(world: World, owner: string, name: string): Promise<ReturnType<World["projectMsg"]>> {
  for await (const ev of cloneRepo(world, owner, name, new AbortController().signal)) {
    if (ev.event?.case === "project") return ev.event.value;
  }
  throw new ConnectError(`clone of ${owner}/${name} ended without a project`, Code.Internal);
}

async function* cloneInto(world: World, owner: string, name: string, f: Fixture | undefined, dest: string, signal: AbortSignal): AsyncGenerator<CloneEventInit> {
  const lines = [
    progress(`Cloning into '${dest}'...`),
    progress("remote: Enumerating objects: 128, done."),
    progress("Receiving objects:  46% (59/128)", true),
    progress("Receiving objects: 100% (128/128), 42.10 KiB | 2.10 MiB/s, done."),
    progress("Resolving deltas: 100% (37/37), done."),
  ];
  if (!f) {
    await sleep(300, signal);
    yield progress(`GraphQL: Could not resolve to a Repository with the name '${owner}/${name}'. (repository)`);
    throw new ConnectError(`repository not found on github: Could not resolve to a Repository with the name '${owner}/${name}'.`, Code.NotFound);
  }
  const failing = name.toLowerCase() === "fail";
  for (const [i, ev] of lines.entries()) {
    if (failing && i === 3) {
      await sleep(300, signal);
      throw new ConnectError("gh repo clone failed: error: RPC failed; curl 92 HTTP/2 stream 5 was not closed cleanly\nfatal: early EOF", Code.Unknown);
    }
    await sleep(300, signal);
    yield ev;
  }
  existing.add(dest.toLowerCase());
  yield { event: { case: "project", value: world.projectMsg(world.addClone(f.owner, f.name, dest)) } };
}
