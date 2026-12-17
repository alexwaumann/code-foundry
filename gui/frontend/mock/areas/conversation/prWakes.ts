/**
 * Pull request wake subscriptions as the daemon judges them (internal/store/thread
 * subscriptions_pr.go, subscriptions_cannot_fire.go; internal/daemon/wake_pr.go): a
 * subscription looks the pull request up on GitHub first (the mock's GitHub world: what it
 * does not hold does not exist), and each pullRequestChanged the GitHub world publishes
 * (mock/github.ts mark) fires the subscriptions its changes meet.
 */
import { timestampDate } from "@bufbuild/protobuf/wkt";
import type { MessageInitShape } from "@bufbuild/protobuf";
import {
  CheckRollupState,
  PullRequestChangeKind,
  PullRequestReviewState,
  PullRequestState,
  ReviewDecision,
  type PullRequestChangeSchema,
  type PullRequestSchema,
} from "../../../src/gen/codefoundry/v1/gh_pb";
import { ThreadSubscriptionCondition as C } from "../../../src/gen/codefoundry/v1/thread_subscriptions_pb";
import { CommandError } from "../../errors";
import type { WakeChecks, WakePR, WakePRChange } from "../../wakeText";
import type { World } from "../../world";
import { trimSpace } from "../../goStrings";
import { publicWord } from "../../publicValue";

type PrInit = MessageInitShape<typeof PullRequestSchema>;
type ChangeInit = MessageInitShape<typeof PullRequestChangeSchema>;

const date = (ts: PrInit["mergedAt"]) => (ts ? timestampDate(ts as Parameters<typeof timestampDate>[0]) : undefined);

/** prState: "open", "merged", "closed". */
const prState = (s: PullRequestState | undefined) => (s === PullRequestState.MERGED ? "merged" : s === PullRequestState.CLOSED ? "closed" : s === PullRequestState.OPEN ? "open" : "");

const enumName = (e: Record<number, string>, v: number | undefined) => (v ? publicWord(e[v] ?? "") : "");

/** prChecks. */
function prChecks(c: PrInit["checks"]): WakeChecks {
  return { state: enumName(CheckRollupState, c?.state), total: c?.total ?? 0, passed: c?.passed ?? 0, failed: c?.failed ?? 0, pending: c?.pending ?? 0, skipped: c?.skipped ?? 0 };
}

/** prInfo: the GitHub world's pull request as a wake has it. */
export function prInfo(p: PrInit): WakePR {
  const slug = (p.repoSlug ?? "").toLowerCase();
  return {
    slug,
    number: p.number ?? 0,
    url: p.url ?? "",
    title: p.title ?? "",
    state: prState(p.state),
    headSha: p.headSha ?? "",
    headRef: p.headRef ?? "",
    draft: p.draft ?? false,
    reviewDecision: enumName(ReviewDecision, p.reviewDecision),
    checks: prChecks(p.checks),
    reviews: p.reviewCount ?? 0,
    comments: p.commentCount ?? 0,
    reviewRequests: [...(p.reviewRequests ?? [])],
    latestReviews: (p.latestReviews ?? []).map((r) => ({ author: r.author ?? "", state: enumName(PullRequestReviewState, r.state), submittedAt: date(r.submittedAt) })),
    mergedAt: date(p.mergedAt),
  };
}

/** prEvent's changes. */
export function prChanges(changes: readonly ChangeInit[]): WakePRChange[] {
  return changes.map((c) => ({
    kind: enumName(PullRequestChangeKind, c.kind),
    oldState: prState(c.oldState),
    newState: prState(c.newState),
    oldHeadSha: c.oldHeadSha ?? "",
    newHeadSha: c.newHeadSha ?? "",
    oldChecks: prChecks(c.oldChecks),
    newChecks: prChecks(c.newChecks),
    oldReviewDecision: enumName(ReviewDecision, c.oldReviewDecision),
    newReviewDecision: enumName(ReviewDecision, c.newReviewDecision),
    oldCount: c.oldCount ?? 0,
    newCount: c.newCount ?? 0,
    requested: [...(c.requested ?? [])],
    viewerRequested: c.viewerRequested ?? false,
    oldDraft: c.oldDraft ?? false,
    newDraft: c.newDraft ?? false,
    oldTitle: c.oldTitle ?? "",
    newTitle: c.newTitle ?? "",
  }));
}

/** The GitHub world's pull request at target ("owner/name#n"), as LookupPullRequest answers; undefined: not found. */
export function lookupPullRequest(world: World, target: string): WakePR | undefined {
  const i = target.lastIndexOf("#");
  const slug = target.slice(0, i);
  const n = Number(target.slice(i + 1));
  const p = world.gh.findPr(slug, n);
  if (!p) return undefined;
  return { ...prInfo(p), slug, number: n };
}

/** checksMeet. */
export function checksMeet(c: C | undefined, r: WakeChecks): boolean {
  switch (c) {
    case C.CHECKS_DONE:
      return r.total > 0 && r.pending === 0 && r.state !== "pending" && r.state !== "expected";
    case C.CHECKS_PASSED:
      return r.state === "success";
    case C.CHECKS_FAILED:
      return r.state === "failure" || r.state === "error";
  }
  return false;
}

/** prAlreadyMet: only the checks conditions and merged/closed have a state to meet. */
export function prAlreadyMet(c: C | undefined, p: WakePR): boolean {
  switch (c) {
    case C.MERGED:
      return p.state === "merged";
    case C.CLOSED:
      return p.state === "closed";
    case C.CHECKS_DONE:
    case C.CHECKS_PASSED:
    case C.CHECKS_FAILED:
      return p.state === "open" && checksMeet(c, p.checks);
  }
  return false;
}

/** prTerminal: merged and closed go once they fired, even with repeat. */
export const prTerminal = (c: C | undefined) => c === C.MERGED || c === C.CLOSED;

/** prCannotFire. */
export function prCannotFire(c: C | undefined, p: WakePR): boolean {
  if (p.state === "merged") return c !== C.MERGED;
  if (p.state === "closed") return c !== C.CLOSED && c !== C.CHANGED;
  return false;
}

/** matchPullRequest: the changes that fire c; empty when it does not fire. */
export function matchPullRequest(c: C | undefined, p: WakePR, changes: readonly WakePRChange[]): WakePRChange[] {
  const pick = (...kinds: string[]) => changes.filter((x) => kinds.includes(x.kind));
  const has = (...kinds: string[]) => changes.some((x) => kinds.includes(x.kind));
  switch (c) {
    case C.CHECKS_DONE:
    case C.CHECKS_PASSED:
    case C.CHECKS_FAILED: {
      let cur = p.checks;
      let prev = cur;
      const fresh = has("head-pushed", "appeared");
      for (const x of changes) if (x.kind === "checks") [cur, prev] = [x.newChecks, x.oldChecks];
      if (p.state !== "open" || !checksMeet(c, cur) || (!fresh && checksMeet(c, prev))) return [];
      return pick("appeared", "head-pushed", "checks");
    }
    case C.REVIEW:
      return pick("review-decision", "reviews");
    case C.COMMENT:
      return pick("comments");
    case C.REVIEW_REQUESTED:
      return pick("review-requested");
    case C.HEAD_PUSHED:
      return pick("head-pushed");
    case C.MERGED:
    case C.CLOSED: {
      const kind = c === C.MERGED ? "merged" : "closed";
      const out = pick(kind);
      if (out.length > 0) return out;
      return has("appeared") && p.state === kind ? pick("appeared") : [];
    }
    case C.CHANGED:
      return [...changes];
  }
  return [];
}

/**
 * checkPullRequest: the pull request for a new subscription with condition c and the
 * warning, or the refusal: one that does not exist, is merged, or is closed for c.
 */
export function checkPullRequest(world: World, target: string, c: C | undefined, cond: string): { pr: WakePR; warning: string } {
  const p = lookupPullRequest(world, target);
  if (!p) throw new CommandError("unavailable", `failed precondition: pull request ${target} does not exist, or this GitHub login cannot see it; check the owner, name and number`);
  if (!prCannotFire(c, p)) {
    return { pr: p, warning: p.state === "closed" && c === C.CHANGED ? `pull request ${target} is closed, so this fires only if it reopens or its title changes` : "" };
  }
  if (p.state === "merged") throw new CommandError("unavailable", `failed precondition: pull request ${target} is merged, so nothing more will happen to it; act on the merge now instead of waiting`);
  throw new CommandError("unavailable", `failed precondition: pull request ${target} is closed, so ${cond} cannot fire; reopen it and subscribe again, or use --until changed to hear if it reopens`);
}

/** prStatusWords: "open · checks pending (2/4) · review required", "merged". */
export function prStatusWords(p: WakePR): string {
  if (p.state !== "open") return p.state;
  const words = ["open"];
  if (p.draft) words.push("draft");
  const c = p.checks;
  if (c.total === 0 && c.state === "") words.push("no checks");
  else if (checksMeet(C.CHECKS_FAILED, c)) words.push(`checks failed (${String(c.failed)}/${String(c.total)})`);
  else if (checksMeet(C.CHECKS_PASSED, c)) words.push(`checks passed (${String(c.passed)}/${String(c.total)})`);
  else words.push(`checks pending (${String(c.total - c.pending)}/${String(c.total)})`);
  if (p.reviewDecision) words.push(p.reviewDecision.replaceAll("_", " ").toLowerCase());
  return words.join(" · ");
}

/** prTargetName: "owner/name#12 Title". */
export const prTargetName = (p: WakePR) => trimSpace(`${p.slug}#${String(p.number)} ${p.title}`);

/** threadWarning: a stopped thread reaches a condition only after someone sends it a message. */
export function threadWarning(cond: string, id: string, disconnected: boolean): string {
  return disconnected ? `thread ${id} is stopped, so it reaches ${cond} only after someone sends it a message` : "";
}

/** pluginWarning: a plugin not running fires nothing until it runs again. */
export function pluginWarning(target: string, status: string): string {
  return status === "running" || status === "starting" ? "" : `the plugin of ${target} is ${status}, so this fires only once it runs again`;
}
