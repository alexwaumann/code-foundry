/** PageService's PR reads use the same fixtures as GhService. */
import { createHash } from "node:crypto";
import { create, toJsonString } from "@bufbuild/protobuf";
import { Code, ConnectError } from "@connectrpc/connect";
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

function authorized(world: World, q: ArtifactResourceQuery | undefined): q is ArtifactResourceQuery {
  if (!q?.documentId || !q.artifactId) return false;
  try {
    const page = world.pages.getPage(q.path).page;
    return !!page.artifactSdk && page.path === q.path && page.artifactId === q.artifactId && page.documentId === q.documentId &&
      world.pages.permissions({ path: q.path }, false).groups.some(g => g.name === "pr.read" && g.decision === "allow");
  } catch {
    return false;
  }
}

export function artifactResource(world: World, q: ArtifactResourceQuery | undefined, watch = false): string {
  if (!authorized(world, q)) throw new ConnectError("refused", Code.PermissionDenied);
  if (Buffer.byteLength(q.argsJson) > 8192) throw invalid();
  let args: unknown;
  try { args = JSON.parse(q.argsJson); } catch { throw invalid(); }
  if (!args || typeof args !== "object" || Array.isArray(args)) throw invalid();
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
    const dataJson = artifactResource(world, query, true);
    if (dataJson !== previous) yield { dataJson };
    previous = dataJson;
  }
}
