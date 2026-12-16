/**
 * What answers each page read (internal/pageop, one file per operation), over the mock's
 * world. The arguments are already those the operation declares, and the result is cut to
 * what it declares (pageResults.ts), so an answer can be more than a page gets.
 */
import { createHash } from "node:crypto";
import { create, toJson, type DescMessage, type MessageInitShape } from "@bufbuild/protobuf";
import { Code, ConnectError } from "@connectrpc/connect";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import remarkRehype from "remark-rehype";
import { unified } from "unified";
import { CallOrigin, UiContextSchema } from "../src/gen/codefoundry/v1/command_pb";
import {
  GetBranchPullRequestsResponseSchema, GetDashboardResponseSchema, GetPullRequestDetailResponseSchema,
  GetPullRequestFileResponseSchema, GetViewerResponseSchema, ListReviewerCandidatesResponseSchema, PullRequestDetailSchema,
} from "../src/gen/codefoundry/v1/gh_pb";
import { ThreadSchema } from "../src/gen/codefoundry/v1/thread_lifecycle_pb";
import type { HastNode } from "../src/lib/inlineHtml";
import type { CheckoutTarget, ReadTypes } from "../src/pagelib/operations";
import { getThread } from "./areas/lifecycleBackend";
import { isCommitSha, normalizeSlug, prDetailCall } from "./ghRules";
import { gitChanges, gitCompare, gitFile } from "./gitCompare";
import { gitCommit, gitLog, gitRefs } from "./gitLog";
import { gitWorktrees } from "./gitWorktrees";
import { resolveId } from "./invoke";
import { fileRead, fileStat } from "./pageFiles";
import { fileSearchReads } from "./pageFileSearch";
import { ownReads } from "./pageOwnReads";
import { pageReadFailed, pageReadRefused } from "./pageReadFailed";
import { fixturePng } from "./png";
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
const message = <D extends DescMessage>(schema: D, init: MessageInitShape<D>) => toJson(schema, create(schema, init), { alwaysEmitImplicit: true });

const text = (v: unknown) => (typeof v === "string" ? v : "");

function repository(args: Record<string, unknown>): string {
  try { return normalizeSlug(text(args.repo)); } catch { throw pageReadRefused("repo must be owner/name"); }
}

function target(args: Record<string, unknown>) {
  const repo = repository(args), number = Number(args.number ?? 0);
  if (number < 1) throw pageReadRefused("number must be a positive integer");
  return { repo, number };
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

function files({ files }: World) {
  if (!files) throw pageReadFailed("this world has no files");
  return files;
}

type Json = Record<string, unknown>;

/** The app's thread with the names it has for a page (internal/pageop ThreadSummary). */
export function threadSummary(thread: unknown): Json {
  const { linkedPullRequests = [], checkoutPaths = [], contextTokens, contextWindow, ...rest } = thread as Json & { linkedPullRequests?: Json[]; checkoutPaths?: Json[] };
  return {
    // An int64 is a string in a message.
    ...rest, contextTokens: Number(contextTokens ?? 0), contextWindow: Number(contextWindow ?? 0), checkouts: checkoutPaths.filter((c) => c.path),
    linkedPullRequests: linkedPullRequests.map(({ slug, ...l }) => ({ ...l, repo: slug })),
  };
}

/** The same for a list of them. */
export const threadList = (list: unknown) => ({ threads: ((list as { threads?: unknown[] }).threads ?? []).map(threadSummary) });

const reads: Record<string, Answer> = {
  "file.stat": ({ world, args }) => fileStat(files(world), args),
  "file.read": ({ world, args }) => fileRead(files(world), args),
  "file.url": ({ world, args, view }) => {
    if (!world.pageLinks) throw pageReadFailed("this world has no files");
    return world.pageLinks.url(view, args);
  },
  "git.worktrees": ({ world, args }) => gitWorktrees(world, text(args.projectId)),
  "git.changes": ({ world, args }) => gitChanges(world, args as unknown as CheckoutTarget),
  "git.compare": ({ world, args }) => gitCompare(world, args as unknown as ReadTypes["git.compare"][0]),
  "git.file": ({ world, args }) => gitFile(world, args as unknown as ReadTypes["git.file"][0]),
  "git.log": ({ world, args }) => gitLog(world, args as unknown as ReadTypes["git.log"][0]),
  "git.commit": ({ world, args }) => gitCommit(world, args as unknown as ReadTypes["git.commit"][0]),
  "git.refs": ({ world, args }) => gitRefs(world, args as unknown as ReadTypes["git.refs"][0]),

  "pr.viewer": ({ world: { gh } }) => message(GetViewerResponseSchema, {
    viewer: gh.dashboard.viewer, authenticated: gh.authenticated, fetchedAt: gh.dashboard.fetchedAt,
  }),
  "pr.dashboard": ({ world }) => message(GetDashboardResponseSchema, world.gh.getDashboard()),
  "pr.branch": ({ world, args }) => {
    const repo = repository(args), branch = text(args.branch).trim();
    if (!branch || branch.length > 255 || /\p{Cc}/u.test(branch)) throw pageReadRefused("expected a branch name");
    return message(GetBranchPullRequestsResponseSchema, prDetailCall(() => world.gh.getBranchPullRequests(repo, branch)));
  },
  "pr.detail": ({ world, args }) => {
    const { repo, number } = target(args);
    return message(GetPullRequestDetailResponseSchema, { detail: prDetailCall(() => world.gh.prDetails.get(repo, number, false)) });
  },
  "pr.reviewers": ({ world, args }) => {
    const query = text(args.query);
    if (Buffer.byteLength(query) > 256) throw pageReadRefused("reviewer search is limited to 256 bytes");
    const { repo, number } = target(args);
    return message(ListReviewerCandidatesResponseSchema, prDetailCall(() => world.gh.prDetails.listCandidates(repo, number, query)));
  },
  "pr.diff": ({ world, args }) => {
    const part = Number(args.part ?? 0), wanted = text(args.revision);
    if (part < 0 || part > 3 || (part === 0) !== (wanted === "")) throw pageReadRefused("expected the first diff part or its revision and a continuation");
    if (part && !/^[0-9a-f]{64}$/i.test(wanted)) throw pageReadRefused("invalid diff revision");
    const base = text(args.baseSha).toLowerCase();
    if (base && !isCommitSha(base)) throw pageReadRefused("expected the full pull request base SHA");
    const at = revision(args);
    const ofBase = (sha: string) => {
      if (base && sha.toLowerCase() !== base) throw pageReadFailed("pull request base changed, refresh before reading changes", "changed");
    };
    if (!part) ofBase(pullRequestAt(world, at).baseSha);
    let d;
    try {
      d = world.gh.prDiffs.diff(at.repo, at.number, false);
    } catch (err) {
      if (err instanceof ConnectError && err.code === Code.FailedPrecondition) throw pageReadFailed(err.rawMessage, "too-large");
      throw err;
    }
    if (d.headSha.toLowerCase() !== at.headSha) throw pageReadFailed("diff head changed, refresh before reading changes", "changed");
    ofBase(d.baseSha);
    const patch = Buffer.from(d.diff), size = 1 << 20;
    const of = createHash("sha256").update(d.headSha + "\0" + d.baseSha + "\0" + d.diff).digest("hex");
    if (part && (of !== wanted || part * size >= patch.length)) throw pageReadFailed("diff changed or part unavailable, reload the file list", "changed");
    return {
      revision: of, headSha: d.headSha, baseSha: d.baseSha, truncated: d.truncated,
      more: (part + 1) * size < patch.length, contents: patch.subarray(part * size, (part + 1) * size).toString("base64"),
    };
  },
  "pr.file": ({ world, args }) => {
    const path = text(args.path);
    if (Buffer.byteLength(path) > 4096 || /[\0\r\n]/.test(path) || path.split("/").some((p) => !p || p === "." || p === "..")) {
      throw pageReadRefused("expected a repository-relative file path");
    }
    const at = revision(args);
    const pr = pullRequestAt(world, at);
    return message(GetPullRequestFileResponseSchema, world.gh.prDiffs.file(pr.headRepoSlug || at.repo, at.headSha, path));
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
    return command(read, "pr.checks", { "repo-slug": repo, number });
  },

  "thread.list": async (read) => {
    if (Number(read.args.limit ?? 50) < 1) throw pageReadRefused("limit must be a positive integer");
    return threadList(await command(read, "thread.list", read.args));
  },
  "thread.get": ({ world, args }) => {
    const id = text(args.id).trim();
    if (!id) throw pageReadRefused("name a thread with id");
    return threadSummary(message(ThreadSchema, getThread(world, resolveId("thread", id, [...world.threads.keys()]), false)));
  },
  ...fileSearchReads,
  ...ownReads,
  "project.list": (read) => command(read, "project.list", {}),
  "workspace.list": (read) => command(read, "workspace.list", {}),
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
