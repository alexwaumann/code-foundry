/** Artifact reads use the existing command registry and GitHub fixtures. */
import { createHash } from "node:crypto";
import { setInterval } from "node:timers/promises";
import { create, toJsonString } from "@bufbuild/protobuf";
import { Code, ConnectError } from "@connectrpc/connect";
import { isArtifactRead } from "../src/api/artifactReads";
import { pageOperations, type PageArg } from "../src/api/pageOperations";
import { CallOrigin, UiContextSchema } from "../src/gen/codefoundry/v1/command_pb";
import { EventSource } from "../src/gen/codefoundry/v1/events_pb";
import {
  GetBranchPullRequestsResponseSchema, GetDashboardResponseSchema, GetPullRequestDetailResponseSchema,
  GetPullRequestFileResponseSchema, GetViewerResponseSchema, ListReviewerCandidatesResponseSchema,
} from "../src/gen/codefoundry/v1/gh_pb";
import type { ArtifactResourceQuery } from "../src/gen/codefoundry/v1/page_pb";
import { PageReadFailureSchema } from "../src/gen/codefoundry/v1/plugin_pb";
import { prDetailCall } from "./ghRules";
import type { CheckoutTarget, ReadTypes } from "../src/pagelib/operations";
import { gitChanges, gitCompare, gitFile } from "./gitCompare";
import { gitCommit, gitLog, gitRefs } from "./gitLog";
import { gitWorktrees } from "./gitWorktrees";
import { Hub } from "./hub";
import { pageReadFailed } from "./pageReadFailed";
import { fileRead, fileStat } from "./pageFiles";
import type { World } from "./world";

const defaults = { alwaysEmitImplicit: true };
const failed = pageReadFailed;
const invalid = () => failed("invalid artifact resource", Code.InvalidArgument);

export function authorized<T extends Pick<ArtifactResourceQuery, "path" | "artifactId" | "documentId">>(
  world: World, q: T | undefined,
): q is T {
  if (!q?.documentId || !q.artifactId) return false;
  try {
    const page = world.pages.getPage(q.path).page;
    return !!page.artifactSdk && page.path === q.path && page.artifactId === q.artifactId && page.documentId === q.documentId;
  } catch {
    return false;
  }
}

const thread = ["id", "name", "status", "model", "statusReason", "branch", "projectId", "createdAt", "lastActivityAt", "archivedAt", "pinned"];
function fields(value: unknown, keys: string[]) {
  if (!value || typeof value !== "object") throw invalid();
  return Object.fromEntries(Object.entries(value).filter(([key]) => keys.includes(key))) as Record<string, unknown>;
}

function projectResult(name: string, json: string): string {
  const data = JSON.parse(json) as Record<string, unknown>;
  if (name === "thread.get") {
    if (typeof data.id !== "string" || data.removed) throw new ConnectError("thread.get could not complete", Code.FailedPrecondition);
    return JSON.stringify(fields(data, thread));
  }
  if (name === "pr.checks") {
    const checks = Array.isArray(data.checks) ? data.checks.map((c: unknown) => fields(c, ["name", "status", "conclusion", "provider", "url"])) : [];
    return JSON.stringify({ ...fields(data, ["repo", "number", "url", "headSha", "lastError"]), checks });
  }
  const [list, keys] = name === "thread.list" ? ["threads", thread] as const
    : name === "project.list" ? ["projects", ["id", "name", "path", "githubSlug"]] as const
    : ["workspaces", ["id", "name", "members", "rootPath"]] as const;
  const rows = data[list];
  return JSON.stringify(Array.isArray(rows) ? { [list]: rows.map((row: unknown) => fields(row, [...keys])) } : {});
}

/** The daemon's check of a page's arguments against the operation's declaration. */
export function declaredArgs(name: string, data: unknown): Record<string, unknown> {
  const declared = pageOperations.get(name)?.args ?? {};
  if (!data || typeof data !== "object" || Array.isArray(data)) throw invalid();
  return checkedArgs(declared, data as Record<string, unknown>);
}

function checkedArgs(declared: Readonly<Record<string, PageArg>>, args: Record<string, unknown>): Record<string, unknown> {
  for (const [key, value] of Object.entries(args)) {
    const arg = Object.hasOwn(declared, key) ? declared[key] : undefined;
    if (arg?.type === "strings") {
      if (!Array.isArray(value) || value.some(v => typeof v !== "string")) throw invalid();
    } else if (arg?.type === "object") {
      if (!value || typeof value !== "object" || Array.isArray(value)) throw invalid();
      checkedArgs(arg.fields ?? {}, value as Record<string, unknown>);
    } else if (!arg || typeof value !== arg.type) throw invalid();
    if (typeof value === "string" && arg.values && !arg.values.includes(value)) throw invalid();
    if (typeof value === "number" && (!Number.isInteger(value) || Math.abs(value) > 2147483647)) throw invalid();
  }
  if (Object.entries(declared).some(([key, arg]) => arg.required && !Object.hasOwn(args, key))) throw invalid();
  return args;
}

// The reads the daemon answers with the command of the same name.
const commands = new Set(["project.list", "workspace.list", "thread.get", "thread.list", "pr.checks"]);

export async function artifactResource(world: World, q: ArtifactResourceQuery | undefined, signal: AbortSignal, watch = false): Promise<string> {
  try {
    return await readResource(world, q, signal, watch);
  } catch (err) {
    if (!(err instanceof ConnectError) || err.details.length || err.code === Code.PermissionDenied) throw err;
    throw failed(err.rawMessage, err.code);
  }
}

async function readResource(world: World, q: ArtifactResourceQuery | undefined, signal: AbortSignal, watch: boolean): Promise<string> {
  if (!isArtifactRead(q?.resource ?? "", watch)) throw invalid();
  if (!authorized(world, q)) throw new ConnectError("refused", Code.PermissionDenied);
  if (Buffer.byteLength(q.argsJson) > 8192) throw invalid();
  let data: unknown;
  try { data = JSON.parse(q.argsJson); } catch { throw invalid(); }
  const args = declaredArgs(q.resource, data);
  if (commands.has(q.resource)) {
    if (Object.values(args).some(value => typeof value === "number" && value < 1)) throw invalid();
    const raw = Object.fromEntries(Object.entries(args).map(([name, value]) => [name, String(value)]));
    if (q.resource === "thread.get" && !raw.id?.trim()) throw invalid();
    if (q.resource === "pr.checks" && (!raw["repo-slug"] || !raw.number)) throw invalid();
    const result = await world.invoke(q.resource, create(UiContextSchema, { origin: CallOrigin.PAGE, pagePath: q.path }), raw, false, true, signal);
    if (signal.aborted || !authorized(world, q)) throw new ConnectError("refused", Code.PermissionDenied);
    if (typeof result === "string") throw invalid();
    return projectResult(q.resource, result.resultJson);
  }
  if (q.resource === "git.worktrees") return JSON.stringify(gitWorktrees(world, String(args.projectId)));
  if (q.resource === "git.changes") return JSON.stringify(gitChanges(world, args as unknown as CheckoutTarget));
  if (q.resource === "git.compare") return JSON.stringify(gitCompare(world, args as unknown as ReadTypes["git.compare"][0]));
  if (q.resource === "git.file") return JSON.stringify(gitFile(world, args as unknown as ReadTypes["git.file"][0]));
  if (q.resource === "git.log") return JSON.stringify(gitLog(world, args as unknown as ReadTypes["git.log"][0]));
  if (q.resource === "git.commit") return JSON.stringify(gitCommit(world, args as unknown as ReadTypes["git.commit"][0]));
  if (q.resource === "git.refs") return JSON.stringify(gitRefs(world, args as unknown as ReadTypes["git.refs"][0]));
  if (world.files && q.resource === "file.stat") return JSON.stringify(fileStat(world.files, args));
  if (world.files && q.resource === "file.read") return JSON.stringify(fileRead(world.files, args));
  const { repo, number, branch, query = "", headSha, path, part = 0, revision = "" } = args;
  const gh = world.gh;
  if (q.resource === "pr.viewer") {
    return toJsonString(GetViewerResponseSchema, create(GetViewerResponseSchema, {
      viewer: gh.dashboard.viewer, authenticated: gh.authenticated, fetchedAt: gh.dashboard.fetchedAt,
    }), defaults);
  }
  if (q.resource === "pr.dashboard") {
    return toJsonString(GetDashboardResponseSchema, create(GetDashboardResponseSchema, gh.getDashboard()), defaults);
  }
  if (typeof repo !== "string" || !repo) throw invalid();
  if (q.resource === "pr.branch" && typeof branch === "string" && branch.trim()) {
    return toJsonString(GetBranchPullRequestsResponseSchema, create(GetBranchPullRequestsResponseSchema,
      prDetailCall(() => gh.getBranchPullRequests(repo, branch))), defaults);
  }
  if (typeof number !== "number" || !Number.isSafeInteger(number) || number < 1) throw invalid();
  if (q.resource === "pr.reviewers" && typeof query === "string") {
    return toJsonString(ListReviewerCandidatesResponseSchema, create(ListReviewerCandidatesResponseSchema,
      prDetailCall(() => gh.prDetails.listCandidates(repo, number, query))), defaults);
  }
  const detail = () => prDetailCall(() => gh.prDetails.get(repo, number, false));
  if (q.resource === "pr.detail") {
    return toJsonString(GetPullRequestDetailResponseSchema, create(GetPullRequestDetailResponseSchema, { detail: detail() }), defaults);
  }
  if (watch || typeof headSha !== "string" || !headSha) throw invalid();
  if (q.resource === "pr.file" && typeof path === "string") {
    const pr = detail().pullRequest;
    if (pr?.headSha !== headSha) throw failed("pull request head changed", Code.FailedPrecondition, "changed");
    return toJsonString(GetPullRequestFileResponseSchema, gh.prDiffs.file(pr.headRepoSlug || repo, headSha, path), defaults);
  }
  // The mock's patches always fit in the first part.
  if (q.resource !== "pr.diff" || part !== 0 || revision !== "") throw invalid();
  const d = gh.prDiffs.diff(repo, number, false);
  if (d.headSha !== headSha) throw failed("diff head changed", Code.FailedPrecondition, "changed");
  return JSON.stringify({ headSha, baseSha: d.baseSha, more: false, truncated: d.truncated,
    revision: createHash("sha256").update(d.diff).digest("hex"), contents: Buffer.from(d.diff).toString("base64") });
}

export async function* watchArtifactResource(world: World, query: ArtifactResourceQuery | undefined, signal: AbortSignal) {
  let previous: string | undefined;
  for await (const reason of changes(world, query, signal)) {
    void reason;
    const update = await watched(world, query, signal);
    const said = JSON.stringify(update);
    if (said !== previous) yield update;
    previous = said;
  }
}

/** The reasons to read a watch's value, first at once (the provider's Changes). */
async function* changes(world: World, query: ArtifactResourceQuery | undefined, signal: AbortSignal) {
  const source = query?.resource.startsWith("git.") ? EventSource.PROJECT : EventSource.GH;
  const reasons = new Hub<null>();
  const pass = async (from: AsyncIterable<unknown>) => { for await (const reason of from) { void reason; reasons.publish(null); } };
  const events = async function* () {
    for await (const e of world.events.subscribe(signal)) if (e.source === EventSource.PAGE || e.source === source) yield e;
  };
  // The stream ends with the events', as when the daemon goes away.
  void pass(events()).catch(() => {}).finally(() => { reasons.endAll(); });
  if (query?.resource === "git.changes") void pass(world.checkoutReads.subscribe(signal));
  // As the daemon, a file is asked for every second, and only another answer is news.
  if (query?.resource === "file.stat") void pass(setInterval(1000, undefined, { signal })).catch(() => {});
  yield* reasons.subscribe(signal, [null]);
}

/** A read of a watch. One that fails is an update too, unless the arguments are refused. */
async function watched(world: World, query: ArtifactResourceQuery | undefined, signal: AbortSignal) {
  try {
    return { dataJson: await artifactResource(world, query, signal, true) };
  } catch (err) {
    const code = err instanceof ConnectError ? err.findDetails(PageReadFailureSchema)[0]?.code : undefined;
    if (!code || code === "invalid") throw err;
    return { error: (err as ConnectError).rawMessage, code };
  }
}
