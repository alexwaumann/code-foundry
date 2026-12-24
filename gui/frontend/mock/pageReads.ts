/**
 * What answers each page read (internal/pageop, one file per operation), over the mock's
 * world. The arguments are already those the operation declares, and the result is cut to
 * what it declares (pageResults.ts), so an answer can be more than a page gets.
 */
import { createHash } from "node:crypto";
import { create, type DescMessage, type MessageInitShape } from "@bufbuild/protobuf";
import { timestampDate } from "@bufbuild/protobuf/wkt";
import { Code, ConnectError } from "@connectrpc/connect";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import remarkRehype from "remark-rehype";
import { unified } from "unified";
import { CallOrigin, UiContextSchema } from "../src/gen/codefoundry/v1/command_pb";
import {
  GetBranchPullRequestsResponseSchema, GetDashboardResponseSchema,
  GetRepoActivityResponseSchema, GetViewerResponseSchema, ListReviewerCandidatesResponseSchema, PullRequestDetailSchema, PullRequestSchema,
} from "../src/gen/codefoundry/v1/gh_pb";
import { GitHubRepositorySchema, ProjectSchema, PublishOwnerKind, RepositoryVisibility, SearchGitHubResponseSchema } from "../src/gen/codefoundry/v1/project_pb";
import type { HastNode } from "../src/lib/inlineHtml";
import type { CheckoutTarget, ReadTypes } from "../src/pagelib/operations";
import { lookupGitHub, searchGitHub } from "./clone";
import { appReads } from "./appReads";
import { artifactReads } from "./artifactReads";
import { isCommitSha, normalizeSlug, prDetailCall } from "./ghRules";
import { listPublishOwners } from "./create";
import { asked, gitChanges, gitCompare, gitFile } from "./gitCompare";
import { detectMime } from "./files";
import { gitCommit, gitLog, gitRefs } from "./gitLog";
import { gitWorktree, gitWorktrees } from "./gitWorktrees";
import { goQuote } from "./invoke";
import { fileRead, fileStat } from "./pageFiles";
import { fileSearchReads } from "./pageFileSearch";
import { ownReads } from "./pageOwnReads";
import { pageReadFailed, pageReadRefused } from "./pageReadFailed";
import {
  actionGet, actionLast, actionList, actionRunGet, actionRunOutput, actionRuns, editorIcon, editorList, gitOperationGet, gitOperationOutput, gitOperations,
  terminalGet, terminalList, terminalText,
} from "./pageServices";
import { fixturePng } from "./png";
import { branchOf, dashboardOf, detailOf, pullRequestOf, repoActivityOf, repositoryOf, reviewerCandidatesOf, viewerOf } from "./prRecords";
import { workspaceRecord } from "./publicRecords";
import { publicJson, publicWord } from "./publicValue";
import { threadReads } from "./threadReads";
import type { World } from "./world";

export interface PageRead {
  world: World;
  args: Record<string, unknown>;
  path: string;
  /** What the window holds the page open by (holdArtifact). */
  view: string;
  /** A thread that the caller means, without having to name a pull request of it. */
  thread?: string;
  signal: AbortSignal;
}
export type Answer = (read: PageRead) => unknown;

/** A message as a page gets it: every field, also one with its zero value. */
const message = <D extends DescMessage>(schema: D, init: MessageInitShape<D>) => publicJson(schema, init, { alwaysEmitImplicit: true });

const text = (v: unknown) => (typeof v === "string" ? v : "");

function repository(args: Record<string, unknown>): string {
  try { return normalizeSlug(text(args.repo)); } catch { throw pageReadRefused("repo must be owner/name"); }
}

function target(args: Record<string, unknown>) {
  const repo = repository(args), number = Number(args.number ?? 0);
  if (number < 1) throw pageReadRefused("number must be a positive integer");
  return { repo, number };
}

/** What a result can hold of a file as text (git_file.go's contentsBytes). */
const CONTENTS_BYTES = (2 << 20) - (8 << 10);

/** The first place at or after i that begins a character, or the end (contents.go). */
function runeStart(b: Uint8Array, i: number) {
  for (const end = Math.min(i + 4, b.length); i < end && ((b[i] ?? 0) & 0xc0) === 0x80; i++);
  return Math.min(i, b.length);
}

/** The bytes as text, or undefined when they are not UTF-8. A cut one may end inside a character. */
function utf8(bytes: Uint8Array, cut = false) {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes, { stream: cut });
  } catch {
    return undefined;
  }
}

function revision(args: Record<string, unknown>) {
  const headSha = text(args.headSha).toLowerCase();
  const at = target(args);
  if (!isCommitSha(headSha)) throw pageReadRefused("expected the full pull request head SHA");
  return { ...at, headSha };
}

const detail = (world: World, repo: string, number: number) =>
  create(PullRequestDetailSchema, prDetailCall(() => world.gh.prDetails.get(repo, number, false)));

function pullRequestAt(world: World, at: { repo: string; number: number; headSha: string }) {
  const pr = detail(world, at.repo, at.number).pullRequest;
  if (pr?.headSha.toLowerCase() !== at.headSha) throw pageReadFailed("pull request head changed, refresh before reading files", "changed");
  return pr;
}

/** The result of the command that reads the same. */
async function command({ world, path, signal }: PageRead, name: string, args: Record<string, unknown>) {
  const given = Object.fromEntries(Object.entries(args).map(([key, value]) => [key, String(value)]));
  const out = await world.invoke(name, create(UiContextSchema, { origin: CallOrigin.PAGE, pagePath: path }), given, false, true, signal);
  if (typeof out === "string") throw new Error(`${name} asked a page that reads`);
  return JSON.parse(out.resultJson) as unknown;
}

/** A project as a page has it: its GitHub repository is repo (pageop.ProjectSummary). */
function projectSummary({ githubSlug, ...p }: Record<string, unknown>) {
  return { ...p, repo: githubSlug };
}

function files({ files }: World) {
  if (!files) throw pageReadFailed("this world has no files");
  return files;
}

const reads: Record<string, Answer> = {
  "file.stat": ({ world, args }) => fileStat(files(world), args),
  "file.read": ({ world, args }) => fileRead(files(world), args),
  "file.url": ({ world, args, view }) => {
    if (!world.pageLinks) throw pageReadFailed("this world has no files");
    return world.pageLinks.url(view, args);
  },
  "git.worktrees": ({ world, args }) => gitWorktrees(world, text(args.project)),
  "git.worktree": ({ world, args }) => gitWorktree(world, args as unknown as CheckoutTarget),
  "git.changes": ({ world, args }) => gitChanges(world, args as unknown as CheckoutTarget),
  "git.compare": ({ world, args }) => gitCompare(world, args as unknown as ReadTypes["git.compare"][0]),
  "git.file": ({ world, args }) => gitFile(world, args as unknown as ReadTypes["git.file"][0]),
  "git.log": ({ world, args }) => gitLog(world, args as unknown as ReadTypes["git.log"][0]),
  "git.commit": ({ world, args }) => gitCommit(world, args as unknown as ReadTypes["git.commit"][0]),
  "git.refs": ({ world, args }) => gitRefs(world, args as unknown as ReadTypes["git.refs"][0]),

  "pr.viewer": ({ world: { gh } }) => viewerOf(message(GetViewerResponseSchema, {
    viewer: gh.dashboard.viewer, authenticated: gh.authenticated, fetchedAt: gh.dashboard.fetchedAt,
  })),
  "pr.dashboard": ({ world }) => dashboardOf(message(GetDashboardResponseSchema, world.gh.getDashboard())),
  "pr.branch": ({ world, args }) => {
    const repo = repository(args), branch = text(args.branch).trim();
    if (!branch || branch.length > 255 || /\p{Cc}/u.test(branch)) throw pageReadRefused("expected a branch name");
    return branchOf(message(GetBranchPullRequestsResponseSchema, prDetailCall(() => world.gh.getBranchPullRequests(repo, branch))));
  },
  "pr.get": ({ world, args }) => {
    const { repo, number } = target(args);
    return pullRequestOf(message(PullRequestSchema, prDetailCall(() => world.gh.getPullRequestSummary(repo, number))));
  },
  "pr.detail": ({ world, args }) => {
    const { repo, number } = target(args);
    const stored = message(PullRequestDetailSchema, prDetailCall(() => world.gh.prDetails.get(repo, number, false)));
    return detailOf(stored, message(PullRequestSchema, prDetailCall(() => world.gh.getPullRequestSummary(repo, number))));
  },
  "pr.reviewers": ({ world, args }) => {
    const query = text(args.query);
    if (Buffer.byteLength(query) > 256) throw pageReadRefused("reviewer search is limited to 256 bytes");
    const { repo, number } = target(args);
    return reviewerCandidatesOf(message(ListReviewerCandidatesResponseSchema, prDetailCall(() => world.gh.prDetails.listCandidates(repo, number, query))));
  },
  "pr.diff": ({ world, args }) => {
    const start = Number(args.offset ?? 0), wanted = text(args.etag);
    if (start < 0 || start >= 4 << 20 || (start === 0) !== (wanted === "")) throw pageReadRefused("expected no offset and no etag, or the next and the etag of an earlier diff part");
    if (start && !/^[0-9a-f]{64}$/i.test(wanted)) throw pageReadRefused("invalid diff etag");
    const base = text(args.baseSha).toLowerCase();
    if (base && !isCommitSha(base)) throw pageReadRefused("expected the full pull request base SHA");
    const at = revision(args);
    const ofBase = (sha: string) => {
      if (base && sha.toLowerCase() !== base) throw pageReadFailed("pull request base changed, refresh before reading changes", "changed");
    };
    if (!start) ofBase(pullRequestAt(world, at).baseSha);
    let d;
    try {
      d = world.gh.prDiffs.diff(at.repo, at.number, false);
    } catch (err) {
      if (err instanceof ConnectError && err.code === Code.FailedPrecondition) throw pageReadFailed(err.rawMessage, "too-large");
      throw err;
    }
    if (d.headSha.toLowerCase() !== at.headSha) throw pageReadFailed("diff head changed, refresh before reading changes", "changed");
    ofBase(d.baseSha);
    const patch = Buffer.from(d.diff);
    const of = createHash("sha256").update(d.headSha + "\0" + d.baseSha + "\0" + d.diff).digest("hex");
    if (start && of !== wanted) throw pageReadFailed("diff changed, reload the file list", "changed");
    if (start > patch.length) throw pageReadRefused(`the patch has only ${String(patch.length)} bytes`);
    // pr_diff.go: each part ends before a character, so that each is whole text.
    const end = runeStart(patch, start + (1 << 20));
    const bytes = patch.subarray(start, end), asText = utf8(bytes);
    return {
      etag: of, headSha: d.headSha, baseSha: d.baseSha, truncated: d.truncated, size: patch.length, ...(end < patch.length && { next: end }), mime: "text/x-diff",
      ...(asText !== undefined && JSON.stringify(asText).length <= CONTENTS_BYTES ? { text: asText } : { contents: bytes.toString("base64") }),
    };
  },
  "pr.file": ({ world, args }) => {
    const path = text(args.path);
    if (Buffer.byteLength(path) > 4096 || /[\0\r\n]/.test(path) || path.split("/").some((p) => !p || p === "." || p === "..")) {
      throw pageReadRefused("expected a repository-relative file path");
    }
    const at = revision(args);
    const pr = pullRequestAt(world, at);
    // pr_file.go: the file as git.file gives one.
    const f = world.gh.prDiffs.file(pr.headRepoSlug || at.repo, at.headSha, path);
    if (f.notFound) return { exists: false, binary: false, truncated: f.truncated };
    const asText = f.binary ? undefined : utf8(f.contents, f.truncated);
    return {
      exists: true, binary: f.binary, truncated: f.truncated, mime: detectMime(path, f.binary ? "application/octet-stream" : "text/plain; charset=utf-8"),
      ...(asText === undefined ? { contents: Buffer.from(f.contents).toString("base64") } : { text: asText }),
    };
  },
  "pr.image": ({ world, args }) => {
    const url = text(args.url);
    if (!gitHubImage(url)) throw pageReadRefused("expected a GitHub image URL");
    const { repo, number } = target(args);
    const d = detail(world, repo, number);
    const comments = [...d.comments, ...d.reviewThreads.flatMap((t) => t.comments)];
    if (!d.reviewers.some((r) => r.avatarUrl === url) && !shows(d.body, url) && !comments.some((c) => c.authorAvatarUrl === url || shows(c.body, url))) {
      throw pageReadFailed("the pull request does not show this image", "not-found");
    }
    // GitHub is not there to ask, so every image is the same small picture.
    return { mime: "image/png", contents: Buffer.from(fixturePng(24, 24)).toString("base64") };
  },
  "pr.checks": (read) => {
    if (read.args.repo === undefined && read.args.number === undefined) {
      // A trusted file has no thread whose pull request it could mean.
      if (!read.thread) throw pageReadRefused("name a pull request with repo and number");
      return command(read, "pr.checks", { thread: read.thread });
    }
    const { repo, number } = target(read.args);
    return command(read, "pr.checks", { repo, number });
  },

  "repo.activity": ({ world, args }) => repoActivityOf(message(GetRepoActivityResponseSchema, world.gh.getRepoActivity(repository(args)))),
  "repo.get": ({ args }) => {
    const [owner = "", name = ""] = repository(args).split("/");
    return repositoryOf(message(GitHubRepositorySchema, lookupGitHub(owner, name).repository));
  },
  "repo.search": ({ args }) => {
    const query = text(args.query).trim();
    if (!query || Array.from(query).length > 256) throw pageReadRefused("expected what to search for, of at most 256 characters");
    const found = message(SearchGitHubResponseSchema, searchGitHub(query));
    const items = (found.repositories as Record<string, unknown>[] | undefined ?? []).map(repositoryOf);
    const total = Number(found.total ?? 0);
    return { items, more: items.length < total, total };
  },

  ...threadReads,
  ...fileSearchReads,
  ...ownReads,
  ...artifactReads,

  "action.list": ({ world, args }) => actionList(world, args),
  "action.get": ({ world, args }) => actionGet(world, args as unknown as ReadTypes["action.get"][0]),
  "action.last": ({ world, args }) => actionLast(world, args as unknown as ReadTypes["action.last"][0]),
  "action.runs": ({ world, args }) => actionRuns(world, args),
  "action.run.get": ({ world, args }) => actionRunGet(world, args as unknown as ReadTypes["action.run.get"][0]),
  "action.run.output": ({ world, args }) => actionRunOutput(world, args as unknown as ReadTypes["action.run.output"][0]),
  "terminal.list": ({ world, args }) => terminalList(world, args),
  "terminal.get": ({ world, args }) => terminalGet(world, args as unknown as ReadTypes["terminal.get"][0]),
  "terminal.text": ({ world, args }) => terminalText(world, args as unknown as ReadTypes["terminal.text"][0]),
  "git.operations": ({ world, args }) => gitOperations(world, args),
  "git.operation.get": ({ world, args }) => gitOperationGet(world, args as unknown as ReadTypes["git.operation.get"][0]),
  "git.operation.output": ({ world, args }) => gitOperationOutput(world, args as unknown as ReadTypes["git.operation.output"][0]),
  "editor.list": () => editorList(),
  "editor.icon": ({ args }) => editorIcon(args as unknown as ReadTypes["editor.icon"][0]),

  "project.list": ({ world }) => ({ items: world.projectsInOrder().map((p) => projectSummary(message(ProjectSchema, world.projectMsg(p)))) }),
  "project.get": ({ world, args }) => {
    const id = text(args.id), project = world.projects.get(id);
    if (!id) throw pageReadRefused("expected a project's id");
    if (!project) throw pageReadFailed(`project not found: ${goQuote(id)}`, "not-found");
    return projectSummary(message(ProjectSchema, world.projectMsg(project)));
  },
  "project.inspect": ({ world, args }) => {
    if (!args.path) throw pageReadRefused("expected a folder's path");
    return asked(() => {
      const { isRepo, ...folder } = world.inspectFolder(text(args.path));
      return { path: folder.path, git: isRepo, childRepos: folder.childRepos };
    });
  },
  "project.publish-owners": () => {
    const { owners, fetchedAt } = listPublishOwners();
    return {
      items: owners.map((o) => ({ ...o, kind: publicWord(PublishOwnerKind[o.kind ?? 0] ?? ""), allowed: o.allowed?.map((v) => publicWord(RepositoryVisibility[v])) })),
      fetchedAt: timestampDate(fetchedAt).toISOString(),
    };
  },
  "workspace.list": ({ world }) => ({ items: world.workspaceList().map((w) => workspaceRecord(world.workspaceMsg(w))) }),
  "workspace.get": ({ world, args }) => {
    const id = text(args.id), workspace = world.workspaces.get(id);
    if (!id) throw pageReadRefused("expected a workspace's id");
    if (!workspace) throw pageReadFailed(`no workspace with the id ${goQuote(id)}`, "not-found");
    return workspaceRecord(world.workspaceMsg(workspace));
  },
  ...appReads,
};

export const pageReads: ReadonlyMap<string, Answer> = new Map(Object.entries(reads));

const IMAGE_HOSTS = new Set([
  "avatars.githubusercontent.com", "user-images.githubusercontent.com", "private-user-images.githubusercontent.com",
  "raw.githubusercontent.com", "camo.githubusercontent.com", "objects.githubusercontent.com", "github-production-user-asset-6210df.s3.amazonaws.com",
]);

function gitHubImage(url: string): boolean {
  let u: URL;
  try { u = new URL(url); } catch { return false; }
  if (url.length > 4096 || u.protocol !== "https:" || u.username || u.password || url.includes("#") || url.includes("..") || url.includes("\\")) return false;
  return IMAGE_HOSTS.has(u.host) || (u.host === "github.com" && u.pathname.startsWith("/user-attachments/assets/"));
}

const markdown = unified().use(remarkParse).use(remarkGfm).use(remarkRehype, { allowDangerousHtml: true });

/** Whether a comment, rendered, has the image: one in code or a link to it does not count. */
function shows(body: string, url: string): boolean {
  function visit(node: HastNode & { value?: string }): boolean {
    if (node.tagName === "img" && node.properties?.src === url) return true;
    if (node.type === "raw") return [...(node.value ?? "").matchAll(/<img\b[^>]*\bsrc\s*=\s*["']?([^"'\s>]+)/gi)].some((m) => m[1] === url);
    return !!node.children?.some(visit);
  }
  return body.includes(url) && visit(markdown.runSync(markdown.parse(body)));
}
