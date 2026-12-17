/**
 * GitHub: the dashboard, pull request details, reviews, merges and linked pull requests.
 *
 * This area's commands and RPCs, laid over what mock/world.ts and mock/server.ts serve
 * (mock/areas/index.ts). A command is an entry of `commands`; one named like an entry of
 * World.registry replaces it. A service's RPCs are an export named after the service, which
 * replace the server's own methods of that name.
 *
 * The pull request detail panel's commands (internal/command commands_pr*.go) run over
 * mock/prDetail.ts's fixtures; pr.checks (commands_pr_checks.go) over the details' checks;
 * thread.pr.link (commands_thread_prlink.go) over World.linkPullRequestByHand. pr.ask,
 * pr.explain, pr.fix.findings (mock/prThreads.ts) and pr.task (mock/prTask.ts) stay in
 * World's registry: they start threads.
 */
import { create, toJson } from "@bufbuild/protobuf";
import type { Timestamp } from "@bufbuild/protobuf/wkt";
import { Code, ConnectError } from "@connectrpc/connect";
import {
  AddPullRequestCommentResponseSchema,
  CheckConclusionSchema,
  CheckRollupStateSchema,
  CheckStatusSchema,
  type GhService,
  MergePullRequestResponseSchema,
  PullRequestDetailSchema,
  PullRequestMergeMethod,
  PullRequestReviewEvent,
  PullRequestState,
  ReviewerKind,
  RevertPullRequestResponseSchema,
  SetPullRequestAutoMergeResponseSchema,
  SetPullRequestCheckboxResponseSchema,
  SetPullRequestClosedResponseSchema,
  SetPullRequestDraftResponseSchema,
  SetReviewRequestResponseSchema,
  SubmitPullRequestReviewResponseSchema,
} from "../../src/gen/codefoundry/v1/gh_pb";
import { LinkedPullRequestSchema } from "../../src/gen/codefoundry/v1/thread_lifecycle_pb";
import { publicJson } from "../publicValue";
import { threadRecord } from "../publicRecords";
import type { ThreadService } from "../../src/gen/codefoundry/v1/thread_pb";
import type { ProjectService } from "../../src/gen/codefoundry/v1/project_pb";
import { CallOrigin, type UiContext } from "../../src/gen/codefoundry/v1/command_pb";
import { verb } from "../command";
import { CommandError } from "../errors";
import { isCommitSha, prDetailCall } from "../ghRules";
import type { InvokeOut } from "../gitops";
import { callerThread } from "../invoke";
import { methodNames, methodWords, reviewVerdicts } from "../prDetail";
import { linkOwner } from "../prTask";
import { checkProvider } from "../prRecords";
import { publicValue } from "../publicValue";
import { linkedPullRequestMsg, type World } from "../world";
import type { AreaCommands, AreaService } from "./area";

type Args = Record<string, string>;

/** checkPullRequestArgs (commands_pr.go): a positive number, then a repo. */
function checkPullRequestArgs(a: Args): [string, number] {
  const n = Number(a.number ?? "0");
  if (!(n > 0)) throw new CommandError("invalid", "number must be a positive pull request number");
  if ((a.repo ?? "").trim() === "") throw new CommandError("invalid", "repo is required");
  return [a.repo ?? "", n];
}

function argsOk(a: Args): boolean {
  try {
    checkPullRequestArgs(a);
    return true;
  } catch {
    return false;
  }
}

/** checkHeadSHA (commands_pr_state.go): why --head-sha is refused, "" when it is not. A page has to give one. */
function headRefused(ctx: UiContext | undefined, a: Args): string {
  const sha = a["head-sha"] ?? "";
  if (!sha && ctx?.origin === CallOrigin.PAGE) return "a page has to say which commit the user saw: head-sha is the commit.sha of pr.detail, whose checks the page shows";
  return sha && !isCommitSha(sha) ? "head-sha must be a full commit SHA" : "";
}

function checkHeadSha(ctx: UiContext | undefined, a: Args): void {
  const why = headRefused(ctx, a);
  if (why) throw new CommandError("invalid", why);
}

/** A result with protojson of msg, as Result{JSON: proto.Message} encodes. */
function out(message: string, json: unknown): Promise<InvokeOut> {
  return Promise.resolve({ message, resultJson: JSON.stringify(json) });
}

const wait = (ms: number) => (ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve());

/** time.Time's JSON (RFC 3339 with nanoseconds, trailing zeros dropped), in UTC as Timestamp.AsTime gives it. */
function goTime(ts: Timestamp): string {
  const base = new Date(Number(ts.seconds) * 1000).toISOString().slice(0, 19);
  const frac = String(ts.nanos).padStart(9, "0").replace(/0+$/, "");
  return `${base}${frac ? `.${frac}` : ""}Z`;
}

/** t.Local().Format("01-02 15:04"). */
function stamp(ts: Timestamp | undefined): string {
  if (!ts) return "-";
  const d = new Date(Number(ts.seconds) * 1000);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** text/tabwriter with minwidth 0, padding 2, spaces: every cell but a line's last padded to its column. */
function tabwrite(rows: string[][]): string {
  const widths: number[] = [];
  for (const r of rows) r.slice(0, -1).forEach((c, i) => (widths[i] = Math.max(widths[i] ?? 0, Array.from(c).length)));
  return rows.map((r) => r.map((c, i) => (i < r.length - 1 ? c + " ".repeat((widths[i] ?? 0) - Array.from(c).length + 2) : c)).join("")).join("\n");
}



/** command.CheckOf: a check as the contract has it, in pr.checks and in pr.detail alike. */
function checkOf(c: { name?: string; workflow?: string; app?: string; url?: string; description?: string; status?: unknown; conclusion?: unknown; startedAt?: unknown; completedAt?: unknown }) {
  const app = c.app ?? "", url = c.url ?? "";
  return {
    name: c.name ?? "", workflow: c.workflow ?? "", app, provider: checkProvider(app, url),
    status: publicValue(CheckStatusSchema, c.status as number), conclusion: publicValue(CheckConclusionSchema, c.conclusion as number),
    description: c.description ?? "", url,
    ...(c.startedAt ? { startedAt: goTime(c.startedAt as Timestamp) } : {}),
    ...(c.completedAt ? { endedAt: goTime(c.completedAt as Timestamp) } : {}),
    started: c.startedAt as Timestamp | undefined,
    ended: c.completedAt as Timestamp | undefined,
  };
}

/** pr.checks: the pull request's checks (commands_pr_checks.go), message and pageapi.PullRequestChecks. */
function prChecks(world: World, a: Args): Promise<InvokeOut> {
  let slug = (a.repo ?? "").trim();
  let number = Number(a.number ?? "0");
  if (slug !== "" && number > 0) {
    // both named
  } else if (slug !== "" || a.number !== undefined) {
    checkPullRequestArgs(a);
  } else if ((a.thread ?? "") !== "") {
    const pr = threadPullRequest(world, a.thread ?? "");
    if (!pr) throw new CommandError("unavailable", `thread ${a.thread ?? ""} has no pull request`);
    [slug, number] = pr;
  } else {
    throw new CommandError("invalid", "name a pull request (repo and number) or a thread (--thread)");
  }
  const res = prDetailCall(() => world.gh.prDetails.pullRequest(slug, number));
  const checks = res.checks.map(checkOf);
  const url = res.pullRequest.url ?? "";
  const headSha = res.pullRequest.headSha ?? "";
  const rollup = res.pullRequest.checks;
  const error = (res as { lastError?: string }).lastError ?? "";
  const json = {
    repo: slug,
    number,
    url,
    headSha,
    checks: {
      ...(rollup?.state ? { state: publicValue(CheckRollupStateSchema, rollup.state) } : {}),
      total: rollup?.total ?? 0, passed: rollup?.passed ?? 0, failed: rollup?.failed ?? 0, pending: rollup?.pending ?? 0, skipped: rollup?.skipped ?? 0,
      items: checks.map(({ started: _s, ended: _e, ...c }) => Object.fromEntries(Object.entries(c).filter(([k, v]) => v !== "" || k === "name" || k === "status" || k === "provider"))),
      more: res.checksTruncated,
    },
    ...(res.fetchedAt ? { fetchedAt: goTime(res.fetchedAt as Timestamp) } : {}),
    ...(error ? { error } : {}),
  };
  const total = rollup?.total ?? 0;
  const incomplete = res.checksTruncated ? ` (incomplete: lists ${String(checks.length)}${total > checks.length ? ` of ${String(total)}` : ""} checks)` : "";
  let msg = `${slug}#${String(number)}${url ? ` ${url}` : ""}${error ? ` (cached; refresh failed: ${error})` : ""}${incomplete}\n`;
  if (checks.length === 0) msg += "no checks";
  else {
    msg += tabwrite([
      ["NAME", "STATUS", "PROVIDER", "STARTED", "ENDED", "URL"],
      ...checks.map((c) => [c.workflow ? `${c.workflow} / ${c.name}` : c.name, c.conclusion || c.status, c.provider, stamp(c.started), stamp(c.ended), c.url]),
    ]);
  }
  return out(msg.replace(/\n+$/, ""), json);
}

/**
 * pluginFacts.threadPullRequest: the thread's first pull request, its branch's (open ones
 * first) in its project's repository, then the ones linked to it, newest first.
 */
function threadPullRequest(world: World, id: string): [string, number] | undefined {
  const s = world.threads.get(id);
  if (!s) return undefined;
  const project = [...world.projects.values()].find((p) => p.id === s.projectId);
  const branch = project?.worktrees.find((w) => w.path === s.worktreePath)?.branch ?? "";
  const out: [string, number][] = [];
  const add = (slug: string, n: number) => {
    if (slug && n > 0 && !out.some(([x, m]) => x.toLowerCase() === slug.toLowerCase() && m === n)) out.push([slug, n]);
  };
  if (project?.githubSlug && branch) {
    const prs = [...(world.gh.branches.get(`${project.githubSlug.toLowerCase()}\u0000${branch}`) ?? [])];
    prs.sort((a, b) => Number(b.state === PullRequestState.OPEN) - Number(a.state === PullRequestState.OPEN));
    for (const p of prs) add(p.repoSlug || project.githubSlug, p.number);
  }
  for (const l of [...s.linkedPullRequests].reverse()) add(l.slug, l.number);
  return out[0];
}

/** Go's json.Marshal of a map: keys sorted. */
function sortedKeys(o: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

export const commands: AreaCommands = (world) => {
  const d = world.gh.prDetails;
  return [
    verb("pr.merge", {
      confirmIf: (ctx, a) => !headRefused(ctx, a),
      confirm: (_ctx, a) => (argsOk(a) ? d.mergeConfirm(a.repo ?? "", Number(a.number), a.method ?? "", a["delete-branch"] === "true", a["head-sha"] ?? "") : ""),
      run: async (ctx, a) => {
        const [slug, n] = checkPullRequestArgs(a);
        checkHeadSha(ctx, a);
        const method = methodNames[a.method ?? ""];
        if (method === undefined) throw new CommandError("invalid", "method must be merge, squash, or rebase");
        await wait(d.threadDelayMs);
        const r = prDetailCall(() => d.merge(slug, n, method, a["delete-branch"] === "true", a["head-sha"] ?? ""));
        const msg = r.message || `Merged #${String(n)}${r.sha ? ` (${r.sha.slice(0, 7)})` : ""}`;
        return out(msg, toJson(MergePullRequestResponseSchema, create(MergePullRequestResponseSchema, r)));
      },
    }),
    verb("pr.revert", {
      run: async (ctx, a) => {
        const [slug, n] = checkPullRequestArgs(a);
        await wait(d.threadDelayMs);
        const r = prDetailCall(() => d.revert(slug, n));
        let message = `Opened #${String(r.number)} to revert #${String(n)}: ${r.url}`;
        let json: Record<string, unknown> = toJson(RevertPullRequestResponseSchema, create(RevertPullRequestResponseSchema, r)) as Record<string, unknown>;
        // linkCallerPR: the new pull request is linked to the thread that ran it.
        const caller = callerThread(ctx);
        if (caller !== "" && r.url !== "") {
          const linked = world.linkCallerPR(caller, r.url);
          message += `\n${linked.line}`;
          json = sortedKeys({ ...json, threadLink: linked.link });
        }
        return out(message, json);
      },
    }),
    verb("pr.review.request", {
      run: (_ctx, a) => {
        const [slug, n] = checkPullRequestArgs(a);
        const login = (a.login ?? "").trim();
        if (login === "") throw new CommandError("invalid", "login is required");
        const requested = a.requested !== "false";
        const kind = a.kind === "team" ? ReviewerKind.TEAM : ReviewerKind.USER;
        const pending = prDetailCall(() => d.setReviewRequest(slug, n, login, kind, requested));
        const msg = requested ? `Requested a review from ${login} on #${String(n)}` : `Withdrew the review request for ${login} on #${String(n)}`;
        return out(msg, toJson(SetReviewRequestResponseSchema, create(SetReviewRequestResponseSchema, { requested: pending })));
      },
    }),
    verb("pr.refresh", {
      run: (_ctx, a) => {
        const [slug, n] = checkPullRequestArgs(a);
        if (d.failNext.delete("pr.refresh")) {
          // Like the daemon: GitHub failed, so it answered with its cached copy and the command fails.
          throw new ConnectError(`refresh #${String(n)} failed, the cached copy is unchanged: github graphql: 502 Bad Gateway`, Code.Unavailable);
        }
        const detail = prDetailCall(() => d.get(slug, n, true));
        return out(`Refreshed #${String(n)}: ${detail.pullRequest?.title ?? ""}`, toJson(PullRequestDetailSchema, create(PullRequestDetailSchema, detail)));
      },
    }),
    verb("pr.review", {
      run: async (ctx, a) => {
        const [slug, n] = checkPullRequestArgs(a);
        const v = reviewVerdicts[a.verdict ?? ""];
        if (!v) throw new CommandError("invalid", "verdict must be approve, request-changes, or comment");
        checkHeadSha(ctx, a);
        await wait(d.threadDelayMs);
        // Like the daemon's command: the body as typed; the write checks it.
        const r = prDetailCall(() => d.submitReview(slug, n, v.event, a.body ?? "", a["head-sha"] ?? "", d.failNext.delete("pr.review")));
        return out(v.done.replace("%d", String(n)) + (r.commitSha ? ` at ${r.commitSha.slice(0, 7)}` : ""), toJson(SubmitPullRequestReviewResponseSchema, create(SubmitPullRequestReviewResponseSchema, r)));
      },
    }),
    verb("pr.comment", {
      run: (_ctx, a) => {
        const [slug, n] = checkPullRequestArgs(a);
        const r = prDetailCall(() => d.postComment(slug, n, a.body ?? ""));
        return out(`Commented on #${String(n)}`, toJson(AddPullRequestCommentResponseSchema, create(AddPullRequestCommentResponseSchema, r)));
      },
    }),
    ...(["pr.ready", "pr.draft"] as const).map((name) =>
      verb(name, {
        run: (_ctx, a) => {
          const [slug, n] = checkPullRequestArgs(a);
          const r = prDetailCall(() => d.setDraft(slug, n, name === "pr.draft"));
          return out(r.message, toJson(SetPullRequestDraftResponseSchema, create(SetPullRequestDraftResponseSchema, r)));
        },
      }),
    ),
    verb("pr.close", {
      confirmIf: (_ctx, a) => argsOk(a),
      confirm: (_ctx, a) => (argsOk(a) ? d.closeConfirm(a.repo ?? "", Number(a.number)) : ""),
      run: (_ctx, a) => {
        const [slug, n] = checkPullRequestArgs(a);
        const r = prDetailCall(() => d.setClosed(slug, n, true));
        return out(r.message, toJson(SetPullRequestClosedResponseSchema, create(SetPullRequestClosedResponseSchema, r)));
      },
    }),
    verb("pr.reopen", {
      run: (_ctx, a) => {
        const [slug, n] = checkPullRequestArgs(a);
        const r = prDetailCall(() => d.setClosed(slug, n, false));
        return out(r.message, toJson(SetPullRequestClosedResponseSchema, create(SetPullRequestClosedResponseSchema, r)));
      },
    }),
    verb("pr.checkbox", {
      run: (_ctx, a) => {
        const [slug, n] = checkPullRequestArgs(a);
        const index = Number(a.index ?? "0");
        if (index < 0 || index > 2 ** 31 - 1) throw new CommandError("invalid", "index must be 0 or more");
        const r = prDetailCall(() => d.setCheckbox(slug, n, index, a.text ?? "", a.checked === "true"));
        return out(r.message, toJson(SetPullRequestCheckboxResponseSchema, create(SetPullRequestCheckboxResponseSchema, r)));
      },
    }),
    verb("pr.auto-merge", {
      // Only a request it would send asks: on with a method, valid args and head-sha.
      confirmIf: (ctx, a) => methodNames[a.method ?? ""] !== undefined && a.off !== "true" && argsOk(a) && !headRefused(ctx, a),
      confirm: (_ctx, a) => {
        const words = methodWords[a.method ?? ""];
        if (!words || !argsOk(a)) return "";
        return `Turn on auto-merge for #${a.number ?? ""} in ${a.repo ?? ""}? GitHub merges it with ${words} once its required checks and reviews pass.`;
      },
      run: (ctx, a) => {
        const [slug, n] = checkPullRequestArgs(a);
        const off = a.off === "true";
        const m = a.method ?? "";
        let enabled = false;
        let method = PullRequestMergeMethod.UNSPECIFIED;
        let head = "";
        if (off && (m !== "" || (a["head-sha"] ?? "").trim() !== "")) throw new CommandError("invalid", "--off takes no --method or --head-sha");
        if (!off) {
          if (m === "") throw new CommandError("invalid", "method is required to turn auto-merge on (merge, squash, or rebase), or --off to turn it off");
          const mm = methodNames[m];
          if (mm === undefined) throw new CommandError("invalid", "method must be merge, squash, or rebase");
          checkHeadSha(ctx, a);
          [enabled, method, head] = [true, mm, a["head-sha"] ?? ""];
        }
        const r = prDetailCall(() => d.setAutoMerge(slug, n, enabled, method, head));
        return out(r.message, toJson(SetPullRequestAutoMergeResponseSchema, create(SetPullRequestAutoMergeResponseSchema, r)));
      },
    }),
    verb("pr.checks", { run: (_ctx, a) => prChecks(world, a) }),
    verb("thread.pr.link", {
      when: (ctx) => (ctx?.activeThreadId ?? "") !== "",
      run: (_ctx, a) => {
        const id = a.id ?? "";
        const r = world.linkPullRequestByHand(id, a.pr ?? "");
        const s = world.thread(id);
        const label = s.name ? `${s.name} (${s.id})` : s.id;
        const pr = `${r.link.slug}#${String(r.link.number)}`;
        const msg = r.linked ? `linked ${pr} to thread ${label}` : `thread ${label} already has ${pr} linked`;
        // PullRequestLinked: the thread as thread.get reads it, and the link as its record has it.
        const { slug, ...link } = publicJson(LinkedPullRequestSchema, linkedPullRequestMsg(r.link));
        return out(msg, { thread: threadRecord(world.threadMsg(s)), linked: r.linked, pullRequest: { ...link, repo: slug } });
      },
    }),
  ];
};

/** GhService (internal/api gh.go, gh_activity.go): every RPC over mock/github.ts's GhWorld. */
export const ghService: AreaService<typeof GhService> = (world) => {
  const gh = world.gh;
  // Read per call: a reset (POST /__mock/reset) makes GhWorld a new PrDetailWorld.
  const d = () => gh.prDetails;
  return {
    getViewer: () => ({ viewer: gh.dashboard.viewer, authenticated: gh.authenticated, fetchedAt: gh.dashboard.fetchedAt, lastError: "" }),
    getDashboard: () => gh.getDashboard(),
    getRepoActivity: (req) => prDetailCall(() => gh.getRepoActivity(req.repoSlug)),
    getBranchPullRequests: (req) => prDetailCall(() => gh.getBranchPullRequests(req.repoSlug, req.headRef)),
    getBranchesPullRequests: (req) => prDetailCall(() => gh.getBranchesPullRequests(req.branches)),
    getPullRequest: (req) => prDetailCall(() => d().pullRequest(req.repoSlug, req.number)),
    getPullRequestDetail: (req) => d().delayed(() => prDetailCall(() => ({ detail: d().get(req.repoSlug, req.number, req.refresh) }))),
    listReviewerCandidates: (req) => prDetailCall(() => d().listCandidates(req.repoSlug, req.number, req.query)),
    setReviewRequest: (req) => prDetailCall(() => ({ requested: d().setReviewRequest(req.repoSlug, req.number, req.login, req.kind, req.requested) })),
    revertPullRequest: (req) => prDetailCall(() => d().revert(req.repoSlug, req.number)),
    // The API checks the method and the event before the store (internal/api gh_detail.go, gh_review.go).
    mergePullRequest: (req) => {
      if (!PullRequestMergeMethod[req.method] || req.method === PullRequestMergeMethod.UNSPECIFIED) throw new ConnectError("method is required: merge, squash, or rebase", Code.InvalidArgument);
      return prDetailCall(() => d().merge(req.repoSlug, req.number, req.method, req.deleteBranch, req.expectedHeadSha));
    },
    submitPullRequestReview: (req) => {
      if (!PullRequestReviewEvent[req.event] || req.event === PullRequestReviewEvent.UNSPECIFIED) throw new ConnectError("event is required: approve, request changes, or comment", Code.InvalidArgument);
      return prDetailCall(() => d().submitReview(req.repoSlug, req.number, req.event, req.body, req.expectedHeadSha));
    },
    addPullRequestComment: (req) => prDetailCall(() => d().postComment(req.repoSlug, req.number, req.body)),
    setPullRequestDraft: (req) => prDetailCall(() => d().setDraft(req.repoSlug, req.number, req.draft)),
    setPullRequestClosed: (req) => prDetailCall(() => d().setClosed(req.repoSlug, req.number, req.closed)),
    setPullRequestCheckbox: (req) => prDetailCall(() => d().setCheckbox(req.repoSlug, req.number, req.index, req.text, req.checked)),
    setPullRequestAutoMerge: (req) => prDetailCall(() => d().setAutoMerge(req.repoSlug, req.number, req.enabled, req.enabled ? req.method : 0, req.enabled ? req.expectedHeadSha : "")),
    getPullRequestDiff: (req) => gh.prDiffs.diff(req.repoSlug, req.number, req.refresh),
    getPullRequestFile: (req) => gh.prDiffs.file(req.repoSlug, req.ref, req.path),
  };
};

/** ThreadService's pull request links: LinkPullRequest (prlink_manual.go) and PullRequestOwner (prlink_owner.go). */
export const threadService: AreaService<typeof ThreadService> = (world) => {
  const notFound = (id: string) => new ConnectError(`thread not found: ${id}`, Code.NotFound);
  return {
    // Manager.LinkPullRequest: the ref is parsed before the thread is looked up.
    linkPullRequest: (req) => {
      try {
        const r = world.linkPullRequestByHand(req.id, req.pullRequest, req.review ? { headSha: req.reviewHeadSha } : undefined);
        return { thread: world.threadMsg(world.thread(req.id)), linked: r.linked, link: linkedPullRequestMsg(r.link) };
      } catch (err) {
        if (err instanceof CommandError) throw err.kind === "notfound" ? notFound(req.id) : new ConnectError(err.message, Code.InvalidArgument);
        throw err;
      }
    },
    pullRequestOwner: (req) => {
      if (!world.threads.has(req.id)) throw notFound(req.id);
      const slugs = req.repoSlugs.map((x) => x.trim());
      return { ownerThreadId: linkOwner(req.id, slugs, req.number, (t) => world.threads.get(t)?.linkedPullRequests) };
    },
  };
};

/** ProjectService.GetWorktreeDetail (project/detail.go): only a registered worktree, in a project with git. */
export const projectService: AreaService<typeof ProjectService> = (world) => ({
  getWorktreeDetail: (req) => prDetailCall(() => ({ detail: world.gh.getWorktreeDetail(req.projectId, req.path) })),
});
