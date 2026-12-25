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
import { GetRepoActivityResponseSchema, ListReviewerCandidatesResponseSchema, PullRequestDetailSchema } from "../src/gen/codefoundry/v1/gh_pb";
import { GitHubRepositorySchema, ProjectSchema, PublishOwnerKind, RepositoryVisibility, SearchGitHubResponseSchema } from "../src/gen/codefoundry/v1/project_pb";
import type { HastNode } from "../src/lib/inlineHtml";
import type { ComparedFile, ReadTypes } from "../src/pagelib/operations";
import type { ChatAsker } from "./emberChatKept";
import { lookupGitHub, searchGitHub } from "./clone";
import { appReads } from "./appReads";
import { artifactReads } from "./artifactReads";
import { isCommitSha, normalizeSlug, prDetailCall } from "./ghRules";
import { listPublishOwners } from "./create";
import { asked, diffFile, diffGet } from "./gitCompare";
import { detectMime } from "./files";
import { gitBranchList, gitLog } from "./gitLog";
import { layoutView, resolveSpaceRef } from "./areas/layout";
import { worktreeList } from "./worktreeList";
import { patchFiles } from "./patchFiles";
import { goQuote } from "./invoke";
import { fileRead, fileStat, resolve } from "./pageFiles";
import { fileSearchReads } from "./pageFileSearch";
import { ownReads } from "./pageOwnReads";
import { pageReadFailed, pageReadRefused } from "./pageReadFailed";
import {
  actionList, actionOutput, actionRuns, fileApps,
  terminalList, terminalText,
} from "./pageServices";
import { fixturePng } from "./png";
import { partOf as prGetPart, prGetRead, prListRead } from "./prGet";
import { repoActivityOf, repositoryOf, reviewerCandidatesOf } from "./prRecords";
import { cleanedWorktrees, workspaceRecord } from "./publicRecords";
import { publicJson, publicWord } from "./publicValue";
import { attachmentPart, threadReads } from "./threadReads";
import type { MockGrant } from "./fileGrants";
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
  /** What the call selects, which decides what some reads cost (plugin.Parted). */
  select?: readonly string[];
  /** A watch's read: it gets what the polls bring, and fresh asks nothing (plugin.Followed). */
  followed?: boolean;
  /** Who asks (command.Asker), for a read that keeps from a page what it may not call (plugin.CallerGuard). */
  by?: ChatAsker;
  /** The file of the File tab whose plugin's view reads, where its links lead (plugin.FileGuard); "" for anybody else. */
  file?: string;
  /** For file.stat and file.read: the file of that tab that the user showed to the view, which pages may not read (fsx.Grant). */
  grant?: MockGrant;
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

/** Whether a diff.get or diff.file names a checkout, and not a pull request (pageop target). */
function byCheckout(args: Record<string, unknown>) {
  const checkout = !!args.project || !!args.worktree, pr = !!args.repo || !!args.number;
  if (checkout && pr) throw pageReadRefused("expected a checkout (project and worktree) or a pull request (repo and number), not both");
  if (!checkout && !pr) throw pageReadRefused("expected a checkout (project and worktree) or a pull request (repo and number)");
  return checkout;
}

const detail = (world: World, repo: string, number: number) =>
  create(PullRequestDetailSchema, prDetailCall(() => world.gh.prDetails.get(repo, number, false)));

/** A page of a pull request's diff, as diff.get has it (diff_get.go patch, pr_diff.go): its files and a part of its patch. */
function pullRequestPatch(world: World, args: Record<string, unknown>) {
  if (args.paths !== undefined) throw pageReadRefused("paths is of a checkout: a pull request's patch is all of it");
  // As Go's strings.SplitN(after, ".", 3).
  const [offset = "", itemAt = "", ...etag] = text(args.after).split("."), wanted = etag.join(".");
  const start = Number(offset || 0), item = Number(itemAt || 0);
  if (args.after !== undefined && (!/^[1-9]\d*$/.test(offset) || !/^\d+$/.test(itemAt) || !wanted)) throw pageReadRefused("after is not the next of an earlier page");
  if (start > 4 << 20) throw pageReadRefused("after is not the next of an earlier page");
  if (start && !/^[0-9a-f]{64}$/i.test(wanted)) throw pageReadRefused("invalid diff etag");
  const base = text(args.base).toLowerCase();
  if (base && !isCommitSha(base)) throw pageReadRefused("a pull request's base is the full SHA of its commit");
  const named = text(args.head).toLowerCase();
  if (named && !isCommitSha(named)) throw pageReadRefused("a pull request's head is the full SHA of its commit");
  // Without a head, the one the pull request has now.
  const head = named || (detail(world, target(args).repo, target(args).number).pullRequest?.headSha.toLowerCase() ?? "");
  if (!isCommitSha(head)) throw pageReadFailed("the pull request's head commit is not known yet", "unavailable");
  const at = { ...target(args), headSha: head };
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
  const { files: all, skipped } = patchFiles(d.diff);
  if (item > all.length) throw pageReadRefused(`the patch has only ${String(all.length)} files`);
  // diff_get.go: up to 2000 files, and fewer when their names are long.
  const items: ComparedFile[] = [];
  let used = 0;
  for (const f of all.slice(item)) {
    const one = { ...f, headEtag: d.headSha }, size = Buffer.byteLength(JSON.stringify(one));
    if (items.length === 2000 || (items.length > 0 && used + size > 512 << 10)) break;
    used += size;
    items.push(one);
  }
  const more = end < patch.length || item + items.length < all.length;
  return {
    base: { kind: "ref", ...(base && { ref: base }), commit: d.baseSha }, head: { kind: "ref", ...(named && { ref: named }), commit: d.headSha },
    items, more, ...(more && { next: `${String(end)}.${String(item + items.length)}.${of}` }),
    totals: { files: all.length, added: all.reduce((n, f) => n + f.added, 0), deleted: all.reduce((n, f) => n + f.deleted, 0) },
    skippedNames: skipped, refusedFiles: 0, unmatchedPaths: [], etag: of,
    patch: {
      size: patch.length, offset: start, truncated: d.truncated, mime: "text/x-diff",
      ...(asText !== undefined && JSON.stringify(asText).length <= CONTENTS_BYTES ? { text: asText } : { contents: bytes.toString("base64") }),
    },
  };
}

/** A file at a pull request's head, as diff.file has it (pr_file.go). */
function pullRequestFile(world: World, args: Record<string, unknown>) {
  const path = text(args.path);
  if (Buffer.byteLength(path) > 4096 || /[\0\r\n]/.test(path) || path.split("/").some((p) => !p || p === "." || p === "..")) {
    throw pageReadRefused("expected a repository-relative file path");
  }
  const side = text(args.side).toLowerCase();
  if (!isCommitSha(side)) throw pageReadRefused("a pull request's side is the full SHA of its commit");
  const at = { ...target(args), headSha: side };
  const pr = pullRequestAt(world, at);
  // pr_file.go: the file as a checkout's side gives one.
  const f = world.gh.prDiffs.file(pr.headRepoSlug || at.repo, at.headSha, path);
  if (f.notFound) return { exists: false, etag: side, size: 0, binary: false, submodule: false, truncated: f.truncated };
  const asText = f.binary ? undefined : utf8(f.contents, f.truncated);
  return {
    exists: true, etag: side, size: asText === undefined ? f.contents.length : Buffer.byteLength(asText), binary: f.binary, submodule: false, truncated: f.truncated,
    mime: detectMime(path, f.binary ? "application/octet-stream" : "text/plain; charset=utf-8"),
    ...(asText === undefined ? { contents: Buffer.from(f.contents).toString("base64") } : { text: asText }),
  };
}

function pullRequestAt(world: World, at: { repo: string; number: number; headSha: string }) {
  const pr = detail(world, at.repo, at.number).pullRequest;
  if (pr?.headSha.toLowerCase() !== at.headSha) throw pageReadFailed("pull request head changed, refresh before reading files", "changed");
  return pr;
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
  // A page's read, not a watch, has the address for that page.
  "file.stat": ({ world, args, view, followed, grant }) => {
    const info = fileStat(files(world), args, grant);
    const url = !followed && info.exists && !info.dir ? world.pageLinks?.urlOf(view, args, grant) : undefined;
    return url ? { ...info, url } : info;
  },
  // What a thread was sent is in Code Foundry's own data, which file.read reads of nothing else.
  "file.read": ({ world, args, grant }) => attachmentPart(world, args) ?? fileRead(files(world), args, grant),
  // The user's unsaved text, which a plugin's view of a File tab reads of its tab's file alone
  // (pageop file_unsaved.go). The file is the tab's, never what the page says.
  "file.unsaved": ({ world, args, file = "" }) => {
    const disk = files(world), real = disk.realOf(resolve(args));
    if (!file) throw pageReadFailed("file.unsaved is only for a plugin's view of a File tab, of a file that pages may read");
    if (real !== file) throw pageReadRefused(`a view reads what the user typed and did not save only of the file of its own File tab, ${file}, and not of ${real}`);
    const t = disk.unsaved.get(real);
    if (!t) throw pageReadFailed(`${real} has no unsaved text`, "not-found");
    return { path: t.path, text: t.text, etag: t.etag, ...(t.base && { base: t.base }) };
  },
  "worktree.list": ({ world, args }) => worktreeList(world, args),
  "diff.get": ({ world, args }) => {
    if (!byCheckout(args)) return pullRequestPatch(world, args);
    if (args.paths !== undefined && !Array.isArray(args.paths)) throw pageReadRefused("paths is a list");
    return diffGet(world, args);
  },
  "diff.file": ({ world, args }) => byCheckout(args) ? diffFile(world, args as unknown as ReadTypes["diff.file"][0]) : pullRequestFile(world, args),
  "git.log": ({ world, args }) => gitLog(world, args as unknown as ReadTypes["git.log"][0]),
  "git.branch.list": ({ world, args }) => gitBranchList(world, args as unknown as ReadTypes["git.branch.list"][0]),

  "pr.list": prListRead,
  "pr.get": prGetRead,
  "pr.reviewers": ({ world, args }) => {
    const query = text(args.query);
    if (Buffer.byteLength(query) > 256) throw pageReadRefused("reviewer search is limited to 256 bytes");
    const { repo, number } = target(args);
    return reviewerCandidatesOf(message(ListReviewerCandidatesResponseSchema, prDetailCall(() => world.gh.prDetails.listCandidates(repo, number, query))));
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
  "action.runs": ({ world, args }) => actionRuns(world, args),
  "action.output": ({ world, args }) => actionOutput(world, args as unknown as ReadTypes["action.output"][0]),
  "terminal.list": ({ world, args }) => terminalList(world, args),
  // As layout.get's command gives it, with a space by its name or the end of its id.
  "layout.get": ({ world, args }) => {
    const space = text(args.space).trim(), thread = text(args.thread).trim();
    const spaceId = () => {
      try {
        return space ? resolveSpaceRef(world.layout.state(), space) : "";
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        throw msg.includes("no space") ? pageReadFailed(msg, "not-found") : pageReadRefused(msg);
      }
    };
    return layoutView(world, undefined, { space: spaceId(), thread }).view;
  },
  "terminal.text": ({ world, args }) => terminalText(world, args as unknown as ReadTypes["terminal.text"][0]),
  "file.apps": () => fileApps(),

  "project.list": ({ world, args }) => {
    const id = text(args.project).trim();
    const project = id ? world.projects.get(id) : undefined;
    if (id && !project) throw pageReadFailed(`project not found: ${goQuote(id)}`, "not-found");
    return {
      items: (project ? [project] : world.projectsInOrder()).map((p) => {
        const summary = projectSummary(message(ProjectSchema, world.projectMsg(p)));
        // The activity of its repository, which the GitHub store's polls find; left out when GitHub cannot tell.
        const repo = text(summary.repo);
        if (!repo) return summary;
        try {
          return { ...summary, activity: repoActivityOf(message(GetRepoActivityResponseSchema, world.gh.getRepoActivity(repo))) };
        } catch {
          return summary;
        }
      }),
    };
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
  // The dry run that worktree.cleanup's question shows, as the app knows it before its fetch.
  "worktree.cleanable": ({ world, args }) => {
    const project = text(args.project);
    if (!project) throw pageReadRefused("expected a project's id");
    return asked(() => {
      const res = world.cleanupWorktreesMsg(project, "", true);
      return { projectId: res.projectId, items: cleanedWorktrees(res) };
    });
  },
  "workspace.list": ({ world, args }) => {
    const id = text(args.workspace).trim(), workspace = id ? world.workspaces.get(id) : undefined;
    if (id && !workspace) throw pageReadFailed(`no workspace with the id ${goQuote(id)}`, "not-found");
    return { items: (workspace ? [workspace] : world.workspaceList()).map((w) => workspaceRecord(world.workspaceMsg(w))) };
  },
  ...appReads,
};

export const pageReads: ReadonlyMap<string, Answer> = new Map(Object.entries(reads));

/**
 * The reads whose parts cost apart, by the part that a selection needs: each part is a value and
 * a watch of its own (internal/store/plugin provider.go Parted), so a page's row of a pull request
 * does not wait for the rest. The daemon parts more reads; these are the ones whose mock reads apart.
 */
export const pageParts: ReadonlyMap<string, (select?: readonly string[]) => string> = new Map([["pr.get", prGetPart]]);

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
