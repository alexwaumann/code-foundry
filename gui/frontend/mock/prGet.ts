/**
 * pr.get and pr.list: the reads of one pull request and of the pull requests the app knows
 * (internal/pageop pr_get.go, pr_list.go), and the text the commands of those names print
 * (internal/command commands_pr_get.go, commands_pr_list.go).
 *
 * pr.get reads apart what costs apart, by what the call selects (prGet.Part): pullRequest alone
 * is the row, which the lists have; with the commit's sha, its checks and the fetch's times it
 * is the checks of the head; work beside the row is where its tasks go (mock/prWork.ts), for the
 * thread that asks; anything else is the whole detail, work included.
 */
import type { DescMessage, MessageInitShape } from "@bufbuild/protobuf";
import { timestampMs, type Timestamp } from "@bufbuild/protobuf/wkt";
import { Code, ConnectError } from "@connectrpc/connect";
import {
  CheckConclusionSchema, CheckRollupStateSchema, CheckStatusSchema, GetBranchPullRequestsResponseSchema, GetDashboardResponseSchema, GetViewerResponseSchema,
  PullRequestDetailSchema, PullRequestSchema, PullRequestState,
} from "../src/gen/codefoundry/v1/gh_pb";
import { CommandError } from "./errors";
import { normalizeSlug, prDetailCall } from "./ghRules";
import type { InvokeOut } from "./gitops";
import type { PageRead } from "./pageReads";
import { pageReadFailed, pageReadRefused } from "./pageReadFailed";
import { CHECKS_APPEAR_WITHIN_MS, checkProvider, dashboardOf, detailOf, mayAppear, pullRequestOf, viewerOf, withoutChecks, type CountedChecks } from "./prRecords";
import { askerOf } from "./emberChatKept";
import { routeWork, workClones, workThreads } from "./prWork";
import { publicJson, publicValue } from "./publicValue";
import type { Work } from "../src/pagelib/operations";
import type { UiContext } from "../src/gen/codefoundry/v1/command_pb";
import type { World } from "./world";

type Json = Record<string, unknown>;

/** A message as a page gets it: every field, also one with its zero value. */
const message = <D extends DescMessage>(schema: D, init: MessageInitShape<D>) => publicJson(schema, init, { alwaysEmitImplicit: true });

const text = (v: unknown) => (typeof v === "string" ? v : "");

/** What GitHub answers when the mock is told to fail the next pr.get --fresh. */
const FRESH_FAILED = "github graphql: 502 Bad Gateway";

/**
 * pluginFacts.threadPullRequest: the thread's first pull request, its branch's (open ones
 * first) in its project's repository, then the ones linked to it, newest first.
 */
export function threadPullRequest(world: World, id: string): [string, number] | undefined {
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

/** prGet.Part: the row, the checks, work, or "" for the whole. */
export function partOf(select: readonly string[] | undefined): "row" | "checks" | "work" | "" {
  if (!select?.length) return "";
  let checks = false, work = false;
  for (const f of select) {
    if (f === "pullRequest" || f.startsWith("pullRequest.")) continue;
    if (f === "commit.sha" || f === "commit.current" || f === "commit.checks" || f.startsWith("commit.checks.") || f === "fetchedAt" || f === "error") checks = true;
    else if (f === "work" || f.startsWith("work.")) work = true;
    else return "";
  }
  if (checks && work) return "";
  return checks ? "checks" : work ? "work" : "row";
}

/**
 * prGet.work: where the tasks about slug#n go for the thread that asks, leaving out the thread of
 * the agent that asks (self). canon is GitHub's name for the repository, head the pull request's.
 */
export function workOf(world: World, slug: string, canon: string, n: number, head: string, asker: string, self: string): Work {
  const sources = [...world.threads.values()].map((t) => ({
    id: t.id, createdBy: t.createdBy, owner: t.owner, resident: t.resident, archived: t.archivedAt !== null,
    activity: t.lastActivityAt.getTime() || t.createdAt.getTime(),
    links: t.linkedPullRequests.map((l) => ({ slug: l.slug, number: l.number, review: l.review && { headSha: l.review.headSha, at: l.review.at.getTime() } })),
  }));
  const clones = workClones([...world.projects.values()].map((p) => p.githubSlug), slug, canon);
  return routeWork({ head, asker, self, threads: workThreads(sources, [slug, canon], n), clones });
}

/** time.Time's JSON (RFC 3339 with nanoseconds, trailing zeros dropped), in UTC as Timestamp.AsTime gives it. */
function goTime(ts: Timestamp): string {
  const base = new Date(Number(ts.seconds) * 1000).toISOString().slice(0, 19);
  const frac = String(ts.nanos).padStart(9, "0").replace(/0+$/, "");
  return `${base}${frac ? `.${frac}` : ""}Z`;
}

/** command.CheckOf, of a CheckRun message. */
function checkOf(c: { id?: string; checkRunId?: bigint; workflowRunId?: bigint; name?: string; workflow?: string; app?: string; url?: string; description?: string; status?: unknown; conclusion?: unknown; startedAt?: unknown; completedAt?: unknown }) {
  const app = c.app ?? "", url = c.url ?? "";
  return Object.fromEntries(Object.entries({
    id: c.id ?? "",
    ...(c.checkRunId ? { checkRunId: Number(c.checkRunId) } : {}),
    ...(c.workflowRunId ? { workflowRunId: Number(c.workflowRunId) } : {}),
    name: c.name ?? "", workflow: c.workflow ?? "", app, provider: checkProvider(app, url),
    status: publicValue(CheckStatusSchema, c.status as number), conclusion: publicValue(CheckConclusionSchema, c.conclusion as number),
    description: c.description ?? "", url,
    ...(c.startedAt ? { startedAt: goTime(c.startedAt as Timestamp) } : {}),
    ...(c.completedAt ? { endedAt: goTime(c.completedAt as Timestamp) } : {}),
  }).filter(([k, v]) => v !== "" || k === "name" || k === "status" || k === "provider"));
}

/** ReadPullRequestChecks: the head's checks, from the app's copy. */
function checksOf(world: World, slug: string, number: number) {
  const res = prDetailCall(() => world.gh.prDetails.pullRequest(slug, number));
  const rollup = res.pullRequest.checks;
  const counted = {
    ...(rollup?.state ? { state: publicValue(CheckRollupStateSchema, rollup.state) } : {}),
    total: rollup?.total ?? 0, passed: rollup?.passed ?? 0, failed: rollup?.failed ?? 0, pending: rollup?.pending ?? 0, skipped: rollup?.skipped ?? 0,
    items: res.checks.map(checkOf),
    more: res.checksTruncated,
  };
  const updated = res.pullRequest.updatedAt;
  const checks = { ...counted, ...mayAppear(counted, res.pullRequest.state === PullRequestState.OPEN, updated ? timestampMs(updated) : 0, Date.now()) };
  const error = (res as { lastError?: string }).lastError ?? "";
  return { head: res.pullRequest.headSha ?? "", checks, ...(res.fetchedAt ? { fetchedAt: goTime(res.fetchedAt as Timestamp) } : {}), ...(error ? { error } : {}) };
}

/** pr.get as a page reads it: the part that the call selects. */
export function prGetRead({ world, args, thread, select, followed, by }: PageRead): unknown {
  let repo: string, number: number;
  const named = !(args.repo === undefined && args.number === undefined);
  if (!named) {
    // A trusted file has no thread whose pull request it could mean.
    if (!thread) throw pageReadRefused("name a pull request with repo and number, or a thread");
    const pr = threadPullRequest(world, thread);
    if (!pr) throw pageReadFailed("the thread has no pull request", "not-found");
    [repo, number] = pr;
  } else {
    try { repo = normalizeSlug(text(args.repo)); } catch { throw pageReadRefused("repo must be owner/name"); }
    number = Number(args.number ?? 0);
    if (number < 1) throw pageReadRefused("number must be a positive integer");
  }
  const d = world.gh.prDetails;
  // A watch gets what the polls bring: asking GitHub at each of its reads would be a poll of its own.
  let failed = "";
  if (args.fresh === true && !followed) {
    if (d.failNext.delete("pr.get")) failed = FRESH_FAILED;
    else prDetailCall(() => d.get(repo, number, true));
  }
  const part = partOf(select);
  // With a pull request named, the thread is the one that asks; an agent's own is never a place.
  const work = (row: { repo: unknown; head: { sha: unknown } }) => workOf(world, repo, text(row.repo), number, text(row.head.sha), named ? (thread ?? "") : "", by?.thread ?? "");
  if (part === "") {
    const read = () => {
      const stored = message(PullRequestDetailSchema, prDetailCall(() => d.get(repo, number, false)));
      const whole = detailOf(stored, message(PullRequestSchema, prDetailCall(() => world.gh.getPullRequestSummary(repo, number))));
      const out = { ...whole, work: work(whole.pullRequest) };
      return failed ? { ...out, error: failed } : out;
    };
    // The whole is the store's detail, which waits on GitHub as GetPullRequestDetail does (pr-detail-delay);
    // the row, the checks and work are there at once.
    return d.readDelayMs > 0 ? d.delayed(read) : read();
  }
  const row = pullRequestOf(message(PullRequestSchema, prDetailCall(() => world.gh.getPullRequestSummary(repo, number))));
  if (part === "row") return { pullRequest: row, commit: { sha: row.head.sha, current: true } };
  if (part === "work") return { pullRequest: row, commit: { sha: row.head.sha, current: true }, work: work(row) };
  const c = checksOf(world, repo, number);
  const head = text(row.head.sha);
  return {
    pullRequest: row, commit: { sha: c.head, current: c.head.toLowerCase() === head.toLowerCase(), checks: c.checks },
    ...(c.fetchedAt ? { fetchedAt: c.fetchedAt } : {}), ...(failed || c.error ? { error: failed || c.error } : {}),
  };
}

/** prList.Normalize and Read: the user's lists, the projects', or one branch's. */
export function prListRead({ world, args, followed }: PageRead): unknown {
  let repo = "";
  if (args.repo !== undefined && args.repo !== "") {
    try { repo = normalizeSlug(text(args.repo)); } catch { throw pageReadRefused("repo must be owner/name"); }
  }
  const branch = text(args.branch).trim(), query = text(args.query).trim(), relation = text(args.relation), state = text(args.state);
  if (branch) {
    if (!repo) throw pageReadRefused("a branch is one of a repo: give repo too");
    if (relation) throw pageReadRefused("a branch's pull requests are of any relation: give no relation with branch");
    if (branch.length > 255 || /[\0\r\n]/.test(branch)) throw pageReadRefused("expected a branch name");
  }
  // A watch gets what the polls bring.
  if (args.fresh === true && !followed) world.gh.pollLists();
  const { gh } = world;
  const out: Json = {
    ...viewerOf(message(GetViewerResponseSchema, { viewer: gh.dashboard.viewer, authenticated: gh.authenticated, fetchedAt: gh.dashboard.fetchedAt })),
    disabled: false, trackedRepos: [] as string[],
  };
  let items: Json[] = [], more = false, total = 0, exact = false;
  if (branch) {
    const b = message(GetBranchPullRequestsResponseSchema, prDetailCall(() => gh.getBranchPullRequests(repo, branch)));
    items = (Array.isArray(b.pullRequests) ? b.pullRequests as Json[] : []).map(pullRequestOf);
    Object.assign(out, { fetchedAt: b.fetchedAt, error: b.lastError });
  } else {
    const d = dashboardOf(message(GetDashboardResponseSchema, gh.getDashboard()));
    Object.assign(out, { disabled: d.disabled, stats: d.stats, trackedRepos: d.trackedRepos, fetchedAt: d.fetchedAt, error: d.error });
    const lists: Record<string, { items: Json[]; more: boolean; total: number }> = {
      authored: d.authored, "review-requested": d.reviewRequested, reviewed: d.reviewed, merged: d.recentlyMerged,
    };
    if (relation === "") {
      for (const r of ["authored", "review-requested", "reviewed", "merged"]) {
        const l = lists[r];
        if (!l) continue;
        for (const pr of l.items) if (!items.some((x) => x.number === pr.number && text(x.repo).toLowerCase() === text(pr.repo).toLowerCase())) items.push(pr);
        more ||= l.more;
      }
      items.sort((x, y) => Date.parse(text(y.updatedAt)) - Date.parse(text(x.updatedAt)));
    } else if (relation === "project") {
      Object.assign(out, { fetchedAt: d.projectsFetchedAt, error: d.projectsError });
      for (const [s, l] of [["open", d.projectOpen], ["merged", d.projectMerged]] as const) {
        if (!l || (state && state !== s)) continue;
        items.push(...l.items);
        more ||= l.total > l.items.length;
        total += l.total;
        if (state) out.searchUrl = l.searchUrl;
      }
      exact = true;
    } else {
      const l = lists[relation] ?? { items: [], more: false, total: 0 };
      ({ items, more, total } = l);
      exact = true;
    }
  }
  const kept = items.filter((pr) => matches(pr, repo, state, query));
  if (kept.length !== items.length || !exact) [items, total] = [kept, kept.length];
  const limit = typeof args.limit === "number" ? args.limit : undefined;
  if (limit !== undefined && items.length > limit) [items, more] = [items.slice(0, limit), true];
  return { ...out, items, more, total };
}

/** matches: a pull request that the arguments ask for, beyond its list. */
function matches(pr: Json, repo: string, state: string, query: string): boolean {
  if ((repo && text(pr.repo).toLowerCase() !== repo.toLowerCase()) || (state && pr.state !== state)) return false;
  if (!query) return true;
  const n = /^#?(\d+)$/.exec(query);
  if (n) return pr.number === Number(n[1]);
  const title = text(pr.title).toLowerCase();
  return query.toLowerCase().split(/\s+/).every((w) => title.includes(w));
}

/** text/tabwriter with minwidth 0, padding 2, spaces: every cell but a line's last padded to its column. */
function tabwrite(rows: string[][]): string {
  const widths: number[] = [];
  for (const r of rows) r.slice(0, -1).forEach((c, i) => (widths[i] = Math.max(widths[i] ?? 0, Array.from(c).length)));
  return rows.map((r) => r.map((c, i) => (i < r.length - 1 ? c + " ".repeat((widths[i] ?? 0) - Array.from(c).length + 2) : c)).join("")).join("\n");
}

/** t.Local().Format("01-02 15:04"). */
function stamp(at: unknown): string {
  if (typeof at !== "string" || !at) return "-";
  const d = new Date(at);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** What the counts say, above the checks (commands_pr_get.go countsLine; shortDuration of commands_agents.go). */
export function countsLine(c: CountedChecks & { failed: number; pending: number; passed: number; skipped: number; mayAppearUntil?: string }, now: number): string {
  const listed = c.items.length > 0;
  if (withoutChecks(c)) {
    const until = c.mayAppearUntil ? Date.parse(c.mayAppearUntil) : 0;
    if (until <= now) return "no checks";
    const s = Math.max(1, Math.floor((CHECKS_APPEAR_WITHIN_MS - (until - now)) / 1000));
    const since = s < 60 ? `${String(s)}s` : `${String(Math.floor(s / 60))}m ${String(s % 60).padStart(2, "0")}s`;
    return `no checks yet: the pull request changed ${since} ago, and GitHub can take a minute to list them`;
  }
  const counts = (["failed", "pending", "passed", "skipped"] as const).filter((k) => c[k] > 0).map((k) => `${String(c[k])} ${k}`).join(", ");
  return `${c.state || "checks"}${counts ? `: ${counts}` : ""}${listed ? "" : " (not listed yet)"}`;
}

/** formatPullRequest: the pull request, and the checks of the commit that the rest of it is of. */
function formatPullRequest(d: { pullRequest: Json; commit: { checks: Json }; error?: string }, now: number): string {
  const p = d.pullRequest;
  let line = `${text(p.repo)}#${String(p.number)}`;
  if (p.title) line += ` ${text(p.title)}`;
  if (p.state) line += ` (${p.draft && p.state === "open" ? "draft" : text(p.state)})`;
  if (p.url) line += ` ${text(p.url)}`;
  if (d.error) line += ` (cached; refresh failed: ${d.error})`;
  const c = d.commit.checks as unknown as CountedChecks & { failed: number; pending: number; passed: number; skipped: number; more?: boolean };
  if (c.more) line += ` (incomplete: lists ${String(c.items.length)}${c.total > c.items.length ? ` of ${String(c.total)}` : ""} checks)`;
  line += `\n${countsLine(c, now)}`;
  if (c.items.length === 0) return line;
  return `${line}\n${tabwrite([
    ["NAME", "STATUS", "PROVIDER", "STARTED", "ENDED", "URL"],
    ...(c.items as Json[]).map((x) => [x.workflow ? `${text(x.workflow)} / ${text(x.name)}` : text(x.name), text(x.conclusion) || text(x.status), text(x.provider), stamp(x.startedAt), stamp(x.endedAt), text(x.url)]),
  ])}`;
}

/** pr.get: what the read of its name gives, as text; --fresh fails when asking GitHub did. A thread's agent is who asks (by). */
export async function prGet(world: World, a: Record<string, string>, ctx?: UiContext): Promise<InvokeOut> {
  const repo = (a.repo ?? "").trim(), number = Number(a.number ?? "0");
  const args: Json = {};
  if (repo !== "" && number > 0) Object.assign(args, { repo, number });
  else if (repo !== "" || a.number !== undefined) {
    if (!(number > 0)) throw new CommandError("invalid", "number must be a positive pull request number");
    throw new CommandError("invalid", "repo is required");
  } else if (!a.thread) throw new CommandError("invalid", "name a pull request (repo and number) or a thread (--thread)");
  if (a.fresh === "true") args.fresh = true;
  const out = await world.operationResult("pr.get", args, undefined, a.thread || undefined, askerOf(ctx)) as { pullRequest: Json; commit: { checks: Json }; error?: string };
  if (a.fresh === "true" && out.error) {
    throw new ConnectError(`asking GitHub for #${String(out.pullRequest.number)} failed, the app's copy is unchanged: ${out.error}`, Code.Unavailable);
  }
  return { message: formatPullRequest(out, Date.now()), resultJson: JSON.stringify(out) };
}

/** pr.list: what the read of its name gives, one pull request to a line. */
export async function prList(world: World, a: Record<string, string>): Promise<InvokeOut> {
  if (a.limit !== undefined && Number(a.limit) < 1) throw new CommandError("invalid", `want 1 or more, got ${a.limit}`);
  const args: Json = {};
  for (const k of ["query", "repo", "branch", "relation", "state"] as const) if (a[k]) args[k] = a[k];
  if (a.fresh === "true") args.fresh = true;
  if (a.limit !== undefined) args.limit = Number(a.limit);
  const l = await world.operationResult("pr.list", args) as { items: Json[]; more: boolean; total: number; authenticated: boolean; disabled: boolean; error?: string };
  let head = "";
  if (!l.authenticated && l.error) head = `not signed in to GitHub: ${l.error}\n`;
  else if (l.disabled) head = "the user's lists are off (github.dashboards_enabled)\n";
  else if (l.error) head = `the app's copy; the last poll failed: ${l.error}\n`;
  let msg = head;
  if (l.items.length === 0) msg += "no pull requests";
  else {
    msg += tabwrite(l.items.map((p) => [`${text(p.repo)}#${String(p.number)}`, p.draft && p.state === "open" ? "draft" : text(p.state), text((p.author as Json | undefined)?.login), text(p.title)]));
    if (l.more) msg += `\nand more: ${String(Math.max(l.total, l.items.length))} in all`;
  }
  return { message: msg.replace(/\n+$/, ""), resultJson: JSON.stringify(l) };
}
