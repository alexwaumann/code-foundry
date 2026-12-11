/**
 * The GitHub notifications' rules (internal/daemon/github_notifications_rules.go): from the
 * GitHub store's dashboard, the threads linked to its pull requests and the projects tracking
 * its repositories, the cards that should be in the bell, and which of the source's active
 * cards are known to be gone. Only positive knowledge withdraws. World.reconcileGitHubCards
 * (github_notifications.go) runs them after every change, as the daemon's glue does.
 */
import { timestampFromDate } from "@bufbuild/protobuf/wkt";
import { Mergeable, MergeStateStatus, PullRequestReviewState, PullRequestState } from "../src/gen/codefoundry/v1/gh_pb";
import type { GhWorld, PrInit } from "./github";
import type { MockNotificationAction, PostInput } from "./notifications";

/** githubSource. */
export const GITHUB_SOURCE = "github";

type Kind = "review-requested" | "review-again" | "changes-requested" | "conflict";
const KINDS: readonly Kind[] = ["review-requested", "review-again", "changes-requested", "conflict"];

/** ghNotifyInput: what the cards are computed from. */
export interface GhNotifyInput {
  /** github.dashboards_enabled off: every card goes and none is posted. */
  off: boolean;
  /** The viewer's login; "" when signed out or never polled: nothing is posted or withdrawn. */
  viewer: string;
  /** The dashboard was fetched (a cold store's was not). */
  fetched: boolean;
  disabled: boolean;
  authored: readonly PrInit[];
  reviewRequested: readonly PrInit[];
  reviewed: readonly PrInit[];
  recentlyMerged: readonly PrInit[];
  /** pickLinkedThreads: the thread a card about each pull request ("slug#n", lower case) is sent to (never a review link). */
  threads: ReadonlyMap<string, string>;
  /** reviewThreads: each pull request's review threads (not archived), the latest hand-off first. */
  reviews: ReadonlyMap<string, readonly ReviewThread[]>;
  /** trackingProjects: the project tracking each repository (lower-case slug). */
  projects: ReadonlyMap<string, string>;
}

/** A thread's review link to a pull request (github_notifications_review.go ghReviewThread). */
export interface ReviewThread {
  id: string;
  /** The head it was handed or took; "" when not known. */
  headSha: string;
  at: number;
}

/** ghPlan: the posts, and which of the source's other active cards are known to be gone. */
export interface GhPlan {
  posts: PostInput[];
  withdraw: (key: string) => boolean;
}

const prKey = (p: Pick<PrInit, "repoSlug" | "number">) => `${p.repoSlug.toLowerCase()}#${String(p.number)}`;
const ghKey = (p: PrInit, k: Kind) => `pr/${prKey(p)}/${k}`;

/** parseGhKey: "pr/<owner>/<name>#<n>/<kind>" as its pull request and kind. */
function parseGhKey(key: string): { pr: string; kind: Kind } | undefined {
  if (!key.startsWith("pr/")) return undefined;
  const rest = key.slice(3);
  const [i, j] = [rest.lastIndexOf("#"), rest.lastIndexOf("/")];
  if (i <= 0 || j < i) return undefined;
  const n = rest.slice(i + 1, j);
  const kind = rest.slice(j + 1) as Kind;
  if (!/^\+?\d+$/.test(n) || Number(n) <= 0 || !rest.slice(0, i).includes("/") || !KINDS.includes(kind)) return undefined;
  return { pr: `${rest.slice(0, i)}#${String(Number(n))}`, kind };
}

/** ghIndex: the dashboard's lists by pull request (a list is whole: the mock lists every one its search matched). */
class Index {
  readonly requested: Map<string, PrInit>;
  readonly reviewed: Map<string, PrInit>;
  readonly authored: Map<string, PrInit>;
  readonly merged: Map<string, PrInit>;

  constructor(input: GhNotifyInput) {
    const by = (list: readonly PrInit[]) => {
      const m = new Map<string, PrInit>();
      for (const p of list) if (p.repoSlug !== "" && p.number > 0 && !m.has(prKey(p))) m.set(prKey(p), p);
      return m;
    };
    [this.requested, this.reviewed, this.authored, this.merged] = [by(input.reviewRequested), by(input.reviewed), by(input.authored), by(input.recentlyMerged)];
  }

  /** closed: in recently merged, or listed with a state other than open. */
  closed(pr: string): boolean {
    if (this.merged.has(pr)) return true;
    return [this.requested, this.reviewed, this.authored].some((m) => {
      const st = m.get(pr)?.state ?? PullRequestState.UNSPECIFIED;
      return st !== PullRequestState.UNSPECIFIED && st !== PullRequestState.OPEN;
    });
  }

  /** gone: pr's card of kind k is known to be gone, given that the evaluation does not post it. */
  gone(pr: string, k: Kind): boolean {
    if (this.closed(pr)) return true;
    const [req, rev, auth] = [this.requested.get(pr), this.reviewed.get(pr), this.authored.get(pr)];
    switch (k) {
      case "review-requested":
        if (req) return req.partial !== true; // a draft now; a placeholder waits for its detail
        return true; // in reviewed or authored, or missing from a whole list
      case "review-again":
        if (req || auth) return true;
        if (rev) return rev.partial !== true && rev.reviewCommits === true;
        return true;
      case "changes-requested":
      case "conflict":
        if (auth) {
          if (auth.partial === true) return false;
          return k === "changes-requested" ? auth.reviewCommits === true : auth.mergeable === Mergeable.MERGEABLE;
        }
        return true;
    }
  }
}

const prOpen = (p: PrInit, x: Index) => p.repoSlug !== "" && p.number > 0 && p.url !== "" && !x.closed(prKey(p));

/** latestReviewBy: login's latest review. */
const latestReviewBy = (p: PrInit, login: string) => (p.latestReviews ?? []).find((r) => r.author.toLowerCase() === login.toLowerCase());

/** reviewAgain: the viewer's latest review is not on the head ("new-commits"), or it was dismissed. */
function reviewAgain(p: PrInit, viewer: string): "new-commits" | "dismissed" | undefined {
  const mine = latestReviewBy(p, viewer);
  if (!mine) return undefined;
  if ((p.headSha ?? "") !== "" && mine.commitSha !== p.headSha) return "new-commits";
  if (mine.state === PullRequestReviewState.DISMISSED) return "dismissed";
  return undefined;
}

/** changesRequestedBy: who requested changes at the head commit (each reviewer's latest review). */
function changesRequestedBy(p: PrInit, viewer: string): string[] {
  if (!p.headSha) return [];
  return (p.latestReviews ?? []).filter((r) => r.state === PullRequestReviewState.CHANGES_REQUESTED && r.commitSha === p.headSha && r.author !== "" && r.author.toLowerCase() !== viewer.toLowerCase()).map((r) => r.author);
}

/** reviewStateOf: the latest review thread, and the latest one whose recorded head is the head now (took the push). */
function reviewStateOf(p: PrInit, input: GhNotifyInput): { latest: string; tookBy: string } {
  const list = input.reviews.get(prKey(p)) ?? [];
  const head = (p.headSha ?? "").trim().toLowerCase();
  const took = head === "" ? undefined : list.find((r) => r.headSha !== "" && r.headSha.trim().toLowerCase() === head);
  return { latest: list[0]?.id ?? "", tookBy: took?.id ?? "" };
}

/** ghRepoName: the repository as its URL spells it, else the lower-case slug. */
function repoName(p: PrInit): string {
  try {
    const parts = new URL(p.url).pathname.replace(/^\/+|\/+$/g, "").split("/");
    if (parts.length >= 2 && `${parts[0] ?? ""}/${parts[1] ?? ""}`.toLowerCase() === p.repoSlug.toLowerCase()) return `${parts[0] ?? ""}/${parts[1] ?? ""}`;
  } catch {
    // not a URL: the slug
  }
  return p.repoSlug;
}

const prName = (p: PrInit) => `${repoName(p)} #${String(p.number)}`;
const prRef = (p: PrInit) => `${repoName(p)}#${String(p.number)}`;
const cardBody = (p: PrInit, what: string) => `${prName(p)}${p.title ? ` ${p.title}` : ""} · ${what}`;
const shortSha = (sha: string | undefined) => (sha ?? "").slice(0, 7);
const byAuthor = (p: PrInit) => (p.author ? `by ${p.author}, ` : "");
/** strconv.Quote for a title in a prompt. */
const quote = (s: string) => JSON.stringify(s).replaceAll("\u2028", "\\u2028").replaceAll("\u2029", "\\u2029");

/** openAction: Open PR, the pull request's tab in the app (view.open.pr), which never resolves the card. */
function openAction(p: PrInit): MockNotificationAction {
  return { label: "Open PR", kind: "command", arg: "view.open.pr", args: { "repo-slug": repoName(p), number: String(p.number), focus: "true" }, resolves: false };
}

function startAction(label: string, prompt: string, p: PrInit, input: GhNotifyInput): MockNotificationAction {
  return { label, kind: "start", arg: prompt, projectId: input.projects.get(p.repoSlug.toLowerCase()) ?? "", resolves: true };
}

/** reviewTaskAction: the pull request page's pr.task review-request, which never resolves the card. */
function reviewTaskAction(label: string, p: PrInit, extra: Record<string, string>): MockNotificationAction {
  return { label, kind: "command", arg: "pr.task", args: { "repo-slug": repoName(p), number: String(p.number), kind: "review-request", ...extra }, resolves: false };
}

/** reviewActions: a review card's thread and buttons (onlyOpen: the dismissed review a review thread covers). */
function reviewActions(p: PrInit, st: { latest: string; tookBy: string }, onlyOpen: boolean): [string, MockNotificationAction[]] {
  if (onlyOpen) return [st.tookBy, [openAction(p)]];
  if (st.latest !== "") return [st.latest, [openAction(p), reviewTaskAction("Re-review in same thread", p, { thread: st.latest })]];
  return ["", [openAction(p), reviewTaskAction("Review in new thread", p, { "no-clone": "true" })]];
}

function reviewRequestedPost(p: PrInit, input: GhNotifyInput): PostInput {
  const requests = p.reviewRequests ?? [];
  let what = "your review is requested";
  if (requests.some((r) => r.toLowerCase() === input.viewer.toLowerCase())) what = "requested from you";
  else if (requests.length > 0) what = "requested from your team";
  const [thread, actions] = reviewActions(p, reviewStateOf(p, input), false);
  return { source: GITHUB_SOURCE, key: ghKey(p, "review-requested"), level: "info", timeSensitive: true, title: "Review requested", body: cardBody(p, byAuthor(p) + what), threadId: thread, actions };
}

function reviewAgainPost(p: PrInit, why: "new-commits" | "dismissed", input: GhNotifyInput): PostInput {
  // The head is in the body, so each push is new content: a dismissed card comes back.
  let what = why === "dismissed" ? "your review was dismissed" : "changed since your review";
  if (p.headSha) what += `, now at ${shortSha(p.headSha)}`;
  const st = reviewStateOf(p, input);
  const [thread, actions] = reviewActions(p, st, st.tookBy !== "");
  return { source: GITHUB_SOURCE, key: ghKey(p, "review-again"), level: "info", timeSensitive: true, title: "Review again", body: cardBody(p, byAuthor(p) + what), threadId: thread, actions };
}

/** reviewerNames: "a", "a and b", "a, b and 1 other", "a, b and N others". */
function reviewerNames(who: readonly string[]): string {
  const [a = "", b = ""] = who;
  if (who.length === 1) return a;
  if (who.length === 2) return `${a} and ${b}`;
  if (who.length === 3) return `${a}, ${b} and 1 other`;
  return `${a}, ${b} and ${String(who.length - 2)} others`;
}

/** threadAction: a send to the linked thread (named on the card), else a start. */
function threadAction(p: PrInit, input: GhNotifyInput, send: string, start: string): [string, MockNotificationAction] {
  const id = input.threads.get(prKey(p)) ?? "";
  if (id !== "") return [id, { label: "Send to thread", kind: "send", arg: send, threadId: id, resolves: true }];
  return ["", startAction("Fix in a thread", start, p, input)];
}

const branchText = (p: PrInit) => (p.headRef ? `its branch ${p.headRef}` : "its branch");

function changesRequestedPost(p: PrInit, who: readonly string[], input: GhNotifyInput): PostInput {
  const about = `${prRef(p)} (${p.url}): ${reviewerNames(who)} requested changes on ${shortSha(p.headSha)}.`;
  const [thread, act] = threadAction(
    p,
    input,
    `Changes were requested on ${about} Read the review comments, address them and push.`,
    `Changes were requested on my pull request ${prRef(p)}, ${quote(p.title)}. ${about} Check out ${branchText(p)}, read the review comments, address them and push.`,
  );
  return { source: GITHUB_SOURCE, key: ghKey(p, "changes-requested"), level: "warning", title: "Changes requested on your PR", body: cardBody(p, `${reviewerNames(who)} requested changes`), threadId: thread, actions: [openAction(p), act] };
}

function conflictPost(p: PrInit, input: GhNotifyInput): PostInput {
  const base = p.baseRef || "its base";
  const about = `${prRef(p)} (${p.url}) has a merge conflict with ${base} (head ${shortSha(p.headSha)}).`;
  const [thread, act] = threadAction(
    p,
    input,
    `${about} Bring the branch up to date with ${base}, resolve the conflicts and push.`,
    `My pull request ${prRef(p)}, ${quote(p.title)}: ${about} Check out ${branchText(p)}, bring it up to date with ${base}, resolve the conflicts and push.`,
  );
  return { source: GITHUB_SOURCE, key: ghKey(p, "conflict"), level: "warning", title: "Merge conflict on your PR", body: cardBody(p, `conflicts with ${base}`), threadId: thread, actions: [openAction(p), act] };
}

/** planGitHubNotifications. */
export function planGitHubNotifications(input: GhNotifyInput): GhPlan {
  if (input.off) return { posts: [], withdraw: () => true };
  if (input.viewer === "" || !input.fetched || input.disabled) return { posts: [], withdraw: () => input.disabled };
  const x = new Index(input);
  const posts: PostInput[] = [];
  const posted = new Set<string>();
  const add = (p: PostInput) => {
    if (posted.has(p.key ?? "")) return;
    posted.add(p.key ?? "");
    posts.push(p);
  };
  // A review thread took the push: the review cards are known to be gone (unless posted).
  const taken = new Set<string>();
  for (const p of [...input.reviewRequested, ...input.reviewed]) {
    const listed = x.requested.get(prKey(p)) ?? x.reviewed.get(prKey(p));
    if (listed && reviewStateOf(listed, input).tookBy !== "") for (const k of ["review-requested", "review-again"] as const) taken.add(ghKey(p, k));
  }
  for (const p of input.reviewRequested) if (prOpen(p, x) && p.partial !== true && p.draft !== true && reviewStateOf(p, input).tookBy === "") add(reviewRequestedPost(p, input));
  for (const p of input.reviewed) {
    if (x.requested.has(prKey(p)) || !prOpen(p, x) || p.partial === true || p.draft === true || p.reviewCommits !== true) continue;
    const why = reviewAgain(p, input.viewer);
    if (why && (reviewStateOf(p, input).tookBy === "" || why === "dismissed")) add(reviewAgainPost(p, why, input));
  }
  for (const p of input.authored) {
    if (!prOpen(p, x) || p.partial === true) continue;
    const who = changesRequestedBy(p, input.viewer);
    if (p.reviewCommits === true && who.length > 0) add(changesRequestedPost(p, who, input));
    if (p.mergeable === Mergeable.CONFLICTING) add(conflictPost(p, input));
  }
  return {
    posts,
    withdraw: (key) => {
      if (posted.has(key)) return false;
      const k = parseGhKey(key);
      return !k || taken.has(key) || x.gone(k.pr, k.kind);
    },
  };
}

/**
 * The /__mock/notifications/github control's dashboard: the seeded one, changed so the rules post
 * the daemon's four cards: gp#14's reviews' commits read (review again: reviewed on 14a, the
 * head is 14b), teammate-lee's changes requested on cf#145's head, gp#12 conflicting with main.
 * cf#139 (requested from the viewer) posts as it is. The world links s-4 to cf#145.
 */
export function githubCardsFixture(gh: GhWorld): void {
  const d = gh.dashboard;
  const edit = (list: PrInit[], slug: string, n: number, f: (p: PrInit) => PrInit) => list.map((p) => (p.repoSlug === slug && p.number === n ? f(p) : p));
  const cf = "alexwaumann/code-foundry";
  const gp = "alexwaumann/ghostty-playground";
  const head = "145c0ffee".padEnd(40, "0");
  let authored = edit(d.authored, cf, 145, (p) => ({ ...p, headSha: head, reviewCommits: true, latestReviews: [{ author: "teammate-lee", state: PullRequestReviewState.CHANGES_REQUESTED, submittedAt: timestampFromDate(new Date(Date.now() - 6 * 60_000)), commitSha: head }] }));
  authored = edit(authored, gp, 12, (p) => ({ ...p, mergeable: Mergeable.CONFLICTING, mergeStateStatus: MergeStateStatus.DIRTY, reviewCommits: true }));
  const reviewed = edit(d.reviewed, gp, 14, (p) => ({ ...p, reviewCommits: true }));
  gh.dashboard = { ...d, authored, reviewed, fetchedAt: timestampFromDate(new Date()) };
}
