/**
 * What differs in a checkout, as diff.get and diff.file have it (internal/pageop/diff_get.go,
 * git_changes.go, git_compare.go, git_file.go), over the fixtures that the Diff tab has
 * (MockFiles.compare and compareFile). pageReads.ts hands a pull request's to its patch.
 */
import { createHash } from "node:crypto";
import { create } from "@bufbuild/protobuf";
import { Code, ConnectError } from "@connectrpc/connect";
import { CompareWorktreeResponseSchema, DiffSourceKind as Kind, DiffSourceSchema } from "../src/gen/codefoundry/v1/project_pb";
import type { DiffSource, Differences, FileChange, GitFileVersion, ReadTypes, ResolvedSource } from "../src/pagelib/operations";
import { detectMime, type MockFiles } from "./files";
import { checkPageRead, cleanAbs, pageRefused } from "./fsRules";
import { goQuote } from "./invoke";
import { pageReadFailed, pageReadRefused } from "./pageReadFailed";
import type { World } from "./world";

/** project.EmptyTree. */
export const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
const PAGE_FILES = 2000;
export const CHANGES: Record<string, FileChange> = {
  A: "added", M: "modified", D: "deleted", R: "renamed", C: "copied", T: "type-changed", U: "conflicted", "?": "untracked",
};
const KINDS = { "merge-base": Kind.MERGE_BASE, "working-tree": Kind.WORKING_TREE, index: Kind.STAGED, ref: Kind.REF, empty: Kind.REF };

type Version = { present?: boolean; contents?: Uint8Array; binary?: boolean };

export const digest = (v: string | Uint8Array) => createHash("sha256").update(v).digest("hex");

/** One checkout of a project, as the daemon's pageapi.CheckoutTarget names it. */
export interface CheckoutTarget {
  project: string;
  worktree: string;
}

/** findCheckout: the checkout, and the mock's files. */
export function checkout(world: World, { project: projectId, worktree }: CheckoutTarget): MockFiles {
  if (!projectId || !worktree) throw pageReadRefused("expected a project's id and the path of one of its checkouts");
  const project = world.projects.get(projectId);
  if (!project) throw pageReadFailed(`no project with the id ${goQuote(projectId)}`, "not-found");
  if (project.error) throw pageReadFailed(`cannot read the project's checkouts: ${project.error}`, "unavailable");
  if (project.git === false) throw pageReadFailed("the project's folder is not a Git repository", "not-found");
  if (!world.files || !world.projectMsg(project).worktrees?.some((w) => w.path === worktree)) throw pageReadFailed(`the project has no checkout at ${goQuote(worktree)}`, "not-found");
  return world.files;
}

/** A side as the project store takes it. */
export function source(s: DiffSource) {
  if (s.kind !== "ref" && s.ref) throw pageReadRefused(`a side has a ref only with the kind "ref"`);
  if (s.kind === "ref" && !s.ref) throw pageReadRefused(`a side of the kind "ref" needs a ref`);
  return create(DiffSourceSchema, { kind: KINDS[s.kind], ref: s.kind === "empty" ? EMPTY_TREE : (s.ref ?? "") });
}

/** The store's refusals with the page's code (compareError). */
export function asked<T>(read: () => T): T {
  try {
    return read();
  } catch (err) {
    if (!(err instanceof ConnectError) || err.details.length) throw err;
    const text = err.rawMessage.replace(/^(?:invalid argument|not found|failed precondition): /, "");
    throw pageReadFailed(text, err.code === Code.InvalidArgument ? "invalid" : err.code === Code.NotFound || err.code === Code.FailedPrecondition ? "not-found" : "failed");
  }
}

/** A side as a page gets it. */
export const resolved = (s: DiffSource, sha: string | undefined, baseRef: string): ResolvedSource => ({
  ...s, ...(s.kind === "merge-base" && baseRef && { ref: baseRef }), ...(sha && s.kind !== "empty" && { commit: sha.padEnd(40, "0") }),
});

/** Where the page after another begins, and in which list (cutCursor). */
export function cursor(after: string | undefined): { start: number; id?: string } {
  if (!after) return { start: 0 };
  const [, start, id] = /^([1-9]\d*)\.(.+)$/.exec(after) ?? [];
  if (!id) throw pageReadRefused("after is not the next of an earlier page");
  return { start: Number(start), id };
}

/** The cursor for what follows the item before start, in a list that changes by itself (afterItem). */
export const afterItem = (start: number, ...item: string[]) => `${String(start)}.${digest(item.join("\0")).slice(0, 24)}`;

/** A page that the one before does not lead to any more (errMoved). */
export const moved = () => pageReadFailed("the list is another one since the page before: start again", "changed");

/** One file of a side. The fixtures have two versions of a file: the branch's base and what is there now. */
function version(files: MockFiles, t: CheckoutTarget, s: DiffSource, path: string): Version {
  if (s.kind === "empty") return {};
  // The merge base's commit by its SHA is the merge base, as git reads it: Ember's review pins its base so.
  if (s.kind === "ref" && s.ref === resolved({ kind: "merge-base" }, asked(() => files.compare(t.project, t.worktree, undefined, undefined)).base?.sha, "").commit) {
    return version(files, t, { kind: "merge-base" }, path);
  }
  const old = files.detailRenamedFrom(t.worktree, path);
  const at = old?.path ?? path;
  // The index has nothing staged: it is what is committed.
  const head = s.kind === "index" ? source({ kind: "ref", ref: "HEAD" }) : s.kind === "ref" ? source(s) : undefined;
  const sides = files.compareFile(t.project, t.worktree, undefined, head, at, old?.oldPath ?? "");
  if (sides.error) throw pageReadFailed(sides.error, "not-found");
  return (s.kind === "merge-base" ? sides.old : old ? undefined : sides.new) ?? {};
}

const etag = (v: Version) => (v.present ? digest(v.contents ?? new Uint8Array()).slice(0, 40) : "none");

/** A side as diff.get names it, "" for def (pageop side). */
export function sideOf(name: string | undefined, def: DiffSource["kind"]): DiffSource {
  const words: Record<string, DiffSource> = { working: { kind: "working-tree" }, staged: { kind: "index" }, "merge-base": { kind: "merge-base" }, empty: { kind: "empty" } };
  const out = !name ? { kind: def } : words[name] ?? { kind: "ref" as const, ref: name };
  source(out);
  return out;
}

/** What moves whenever a comparison in the checkout could have another result (checkoutEtag). */
export function checkoutEtag(world: World, a: CheckoutTarget): string {
  const files = checkout(world, a);
  const w = [...world.projects.values()].flatMap((p) => p.worktrees).find((x) => x.path === a.worktree);
  const c = asked(() => files.compare(a.project, a.worktree, undefined, undefined));
  const versions = (c.files ?? []).map((f) => [f, etag(version(files, a, { kind: "working-tree" }, f.path ?? ""))]);
  return digest(JSON.stringify([w?.branch, w?.head, w?.status, c.baseRef, versions])).slice(0, 32);
}

type CompareArgs = CheckoutTarget & { base?: DiffSource; head?: DiffSource; paths?: string[]; after?: string };

/** A checkout's diff.get: its comparison, with the checkout's etag. */
export function diffGet(world: World, a: ReadTypes["diff.get"][0]): Differences {
  const target = { project: a.project ?? "", worktree: a.worktree ?? "" };
  const base = sideOf(a.base, "merge-base"), head = sideOf(a.head, "working-tree");
  const tag = checkoutEtag(world, target);
  return { ...gitCompare(world, { ...target, base, head, ...(a.paths && { paths: a.paths }), ...(a.after && { after: a.after }) }), etag: tag };
}

/** A checkout's diff.file. */
export function diffFile(world: World, a: ReadTypes["diff.file"][0]): GitFileVersion {
  if (!a.side) throw pageReadRefused("expected the side to read");
  return gitFile(world, { project: a.project ?? "", worktree: a.worktree ?? "", source: sideOf(a.side, "working-tree"), path: a.path, ...(a.etag && { etag: a.etag }) });
}

function gitCompare(world: World, a: CompareArgs): Omit<Differences, "etag"> {
  const base = a.base ?? { kind: "merge-base" }, head = a.head ?? { kind: "working-tree" };
  const [from, to] = [source(base), source(head)];
  if (a.paths?.length === 0) throw pageReadRefused("paths is empty: leave it out to compare every file");
  const { start, id: wanted } = cursor(a.after);
  const files = checkout(world, a);
  const at = (path: string) => cleanAbs(`${a.worktree}/${path}`);
  const paths = [...new Set(a.paths)].sort();
  for (const path of paths) checkPageRead(at(path));
  const c = asked(() => create(CompareWorktreeResponseSchema, files.compare(a.project, a.worktree, from, to, paths)));
  if (c.error) throw pageReadFailed(c.error, "not-found");
  const refused = c.files.filter((f) => pageRefused(at(f.path)) || (f.oldPath && pageRefused(at(f.oldPath))));
  const sum = (key: "added" | "deleted") => refused.reduce((n, f) => n + f[key], 0);
  const all = c.files.filter((f) => !refused.includes(f)).sort((x, y) => Number(y.status === "U") - Number(x.status === "U") || (x.path < y.path ? -1 : 1)).map((f) => ({
    path: f.path, ...(f.oldPath && { oldPath: f.oldPath }), status: CHANGES[f.status] ?? "modified",
    added: f.added, deleted: f.deleted, binary: f.binary, submodule: f.submodule, ...(f.baseMode && { baseMode: f.baseMode, headMode: f.headMode }),
    baseEtag: etag(version(files, a, base, f.oldPath || f.path)), headEtag: etag(version(files, a, head, f.path)),
  }));
  const whole = {
    base: resolved(base, c.base?.sha, c.baseRef), head: resolved(head, c.head?.sha, c.baseRef), items: all, more: false,
    totals: { files: all.length, added: c.totalAdded - sum("added"), deleted: c.totalDeleted - sum("deleted") },
    skippedNames: c.skippedNames, refusedFiles: refused.length, unmatchedPaths: c.unmatchedPaths,
  };
  const id = digest(JSON.stringify([a.project, a.worktree, base, head, a.paths, whole])).slice(0, 24);
  if (wanted && wanted !== id) throw pageReadFailed("the comparison has changed since its first page", "changed");
  const end = start + PAGE_FILES;
  return { ...whole, items: all.slice(start, end), more: end < all.length, ...(end < all.length && { next: `${String(end)}.${id}` }) };
}

function gitFile(world: World, a: CheckoutTarget & { source: DiffSource; path: string; etag?: string }): GitFileVersion {
  if (!a.path) throw pageReadRefused("expected a file's path in the checkout");
  source(a.source);
  const files = checkout(world, a);
  checkPageRead(cleanAbs(`${a.worktree}/${a.path}`));
  const v = asked(() => version(files, a, a.source, a.path));
  const out = versionOf(v, 1 << 20, a.path);
  if (a.etag && a.etag !== out.etag) throw pageReadFailed(`${a.path} has changed since the comparison`, "changed");
  return out;
}

/** One side of a file as a page gets it, with at most so many bytes of it, and with its mime if its path is given. */
export function versionOf(v: Version, most = 1 << 20, path?: string): GitFileVersion {
  const bytes = v.contents ?? new Uint8Array();
  const out = { exists: !!v.present, etag: etag(v), size: v.present ? bytes.length : 0, binary: !!v.binary, submodule: false, truncated: bytes.length > most };
  if (!v.present) return out;
  if (path) Object.assign(out, { mime: detectMime(path, v.binary ? "application/octet-stream" : "text/plain; charset=utf-8") });
  const part = bytes.subarray(0, most);
  if (!v.binary) {
    try {
      return { ...out, text: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(part, { stream: out.truncated }) };
    } catch { /* not UTF-8 */ }
  }
  return { ...out, contents: Buffer.from(part).toString("base64") };
}
