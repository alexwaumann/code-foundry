/** Artifact reads use the existing command registry and GitHub fixtures. */
import { createHash } from "node:crypto";
import { create, toJsonString } from "@bufbuild/protobuf";
import { Code, ConnectError } from "@connectrpc/connect";
import { artifactReadGroup } from "../src/api/artifactReads";
import { CallOrigin, UiContextSchema } from "../src/gen/codefoundry/v1/command_pb";
import { EventSource } from "../src/gen/codefoundry/v1/events_pb";
import {
  GetBranchPullRequestsResponseSchema, GetDashboardResponseSchema, GetPullRequestDetailResponseSchema,
  GetPullRequestFileResponseSchema, GetViewerResponseSchema, ListReviewerCandidatesResponseSchema,
} from "../src/gen/codefoundry/v1/gh_pb";
import type { ArtifactResourceQuery } from "../src/gen/codefoundry/v1/page_pb";
import { prDetailCall } from "./ghRules";
import type { World } from "./world";

const defaults = { alwaysEmitImplicit: true };
const invalid = () => new ConnectError("invalid artifact resource", Code.InvalidArgument);

export function authorized<T extends Pick<ArtifactResourceQuery, "path" | "artifactId" | "documentId">>(
  world: World, q: T | undefined, group: string,
): q is T {
  if (!q?.documentId || !q.artifactId) return false;
  try {
    const page = world.pages.getPage(q.path).page;
    return !!page.artifactSdk && page.path === q.path && page.artifactId === q.artifactId && page.documentId === q.documentId &&
      world.pages.permissions({ path: q.path }, false).groups.some(g => g.name === group && g.decision === "allow");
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

const commandArgs = new Map<string, string[]>([
  ["project.list", []], ["workspace.list", []], ["thread.get", ["id"]],
  ["thread.list", ["archived", "status", "state", "project", "workspace", "label", "limit"]],
  ["pr.checks", ["repo-slug", "number"]],
]);

export async function artifactResource(world: World, q: ArtifactResourceQuery | undefined, signal: AbortSignal, watch = false): Promise<string> {
  const group = artifactReadGroup(q?.resource ?? "", watch);
  if (!group) throw invalid();
  if (!authorized(world, q, group)) throw new ConnectError("refused", Code.PermissionDenied);
  if (Buffer.byteLength(q.argsJson) > 8192) throw invalid();
  let args: unknown;
  try { args = JSON.parse(q.argsJson); } catch { throw invalid(); }
  if (!args || typeof args !== "object" || Array.isArray(args)) throw invalid();
  const allowed = commandArgs.get(q.resource);
  if (allowed) {
    const raw: Record<string, string> = {};
    for (const [name, value] of Object.entries(args as Record<string, unknown>)) {
      if (!allowed.includes(name)) throw invalid();
      if (name === "number" || name === "limit") {
        if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 2147483647) throw invalid();
      } else if (typeof value !== (name === "archived" ? "boolean" : "string")) throw invalid();
      raw[name] = String(value);
    }
    if (q.resource === "thread.get" && !raw.id?.trim()) throw invalid();
    if (q.resource === "pr.checks" && (!raw["repo-slug"] || !raw.number)) throw invalid();
    const result = await world.invoke(q.resource, create(UiContextSchema, { origin: CallOrigin.PAGE }), raw, false, true, signal);
    if (signal.aborted || !authorized(world, q, group)) throw new ConnectError("refused", Code.PermissionDenied);
    if (typeof result === "string") throw invalid();
    return projectResult(q.resource, result.resultJson);
  }
  const { repo, number, branch, query = "", headSha, path, part = 0, revision = "" } = args as Record<string, unknown>;
  const gh = world.gh;
  if (q.resource === "pr.viewer") {
    if (Object.keys(args).length) throw invalid();
    return toJsonString(GetViewerResponseSchema, create(GetViewerResponseSchema, {
      viewer: gh.dashboard.viewer, authenticated: gh.authenticated, fetchedAt: gh.dashboard.fetchedAt,
    }), defaults);
  }
  if (q.resource === "pr.dashboard") {
    if (Object.keys(args).some(k => k !== "projects") || ("projects" in args && typeof args.projects !== "boolean")) throw invalid();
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
    if (pr?.headSha !== headSha) throw new ConnectError("pull request head changed", Code.FailedPrecondition);
    return toJsonString(GetPullRequestFileResponseSchema, gh.prDiffs.file(pr.headRepoSlug || repo, headSha, path), defaults);
  }
  // The mock's patches always fit in the first part.
  if (q.resource !== "pr.diff" || part !== 0 || revision !== "") throw invalid();
  const d = gh.prDiffs.diff(repo, number, false);
  if (d.headSha !== headSha) throw new ConnectError("diff head changed", Code.FailedPrecondition);
  return JSON.stringify({ headSha, baseSha: d.baseSha, more: false, truncated: d.truncated,
    revision: createHash("sha256").update(d.diff).digest("hex"), contents: Buffer.from(d.diff).toString("base64") });
}

export async function* watchArtifactResource(world: World, query: ArtifactResourceQuery | undefined, signal: AbortSignal) {
  let previous: string | undefined;
  for await (const e of world.events.subscribe(signal, [{ source: EventSource.PAGE, event: { event: { case: "page", value: { all: true } } } }])) {
    if (e.source !== EventSource.PAGE && e.source !== EventSource.GH) continue;
    const dataJson = await artifactResource(world, query, signal, true);
    if (dataJson !== previous) yield { dataJson };
    previous = dataJson;
  }
}
