/**
 * Mock GhService pull request detail panel: GetPullRequestDetail, ListReviewerCandidates,
 * SetReviewRequest, RevertPullRequest, MergePullRequest, SubmitPullRequestReview,
 * AddPullRequestComment, SetPullRequestDraft, SetPullRequestAutoMerge, SetPullRequestClosed. Two rich fixtures on alexwaumann/code-foundry, and the
 * mergeable one:
 *
 *   #145 open, draft, failing, in-progress and queued checks, changes requested by a
 *        reviewer who is stale and re-requested, a team and a user pending, a bot
 *        review, reviewers_truncated, unresolved and outdated review threads (with
 *        review ids), labels, issue comments (one by a deleted account)
 *   #138 merged with a merge commit (the default branch head in mock/github.ts), an
 *        approval, a resolved thread; revertable
 *   #131 closed without merging (revert: FAILED_PRECONDITION); two passed checks
 *   #140 open, someone else's, the viewer has read access only (viewer_can_update false);
 *        one check queued (a first-time contributor's workflow awaiting approval)
 *   #142 open, approved, checks passing, merge state clean: the merge button works, and a
 *        merge flips it to merged (it moves to the dashboard's recently merged)
 *   #146 open from a fork (outside-contrib:patch-1), approved, mergeable, the viewer an
 *        admin: merging never deletes its branch
 *   #139 teammate-kim's, awaiting the viewer's review (requested), the viewer has write
 *        access: the Review menu's main fixture
 *   #160 open (not a draft), changes requested by teammate-ana with teammate-lee still
 *        pending, three unresolved review threads, checks passing, blocked
 *   #161 open, approved, checks passing, conflicting with main (dirty)
 *   #162 open, approved, checks passing, behind main (merge state BEHIND)
 *   #163 open, approved, three checks running and four passed, blocked: Auto-merge
 *   #164 #163's twin with auto-merge on (squash): Cancel auto-merge
 *   #165 teammate-ana's, approved by teammate-kim and mergeable, the viewer's review asked:
 *        Review is the header's filled button and Merge… beside it is not
 *
 * The readiness box's states are #145 (draft with blockers), #160, #161, #162, #163,
 * #164, #165, #142 (ready), #139 (your review), #140 (read access, a workflow awaiting
 * approval), #131 (closed) and #138 (merged).
 *
 * #131, #140, #146 and #160-#165 are on no dashboard: open them by number. Every other pull request the
 * dashboards or branches list gets a minimal detail built from its summary, so any row
 * the GUI shows can open the panel.
 *
 * The panel's actions are commands (pr.revert, pr.merge, pr.request-review, pr.review,
 * pr.comment, pr.get --fresh, pr.draft, pr.auto-merge; see commands()), like the daemon's; the RPCs they wrap are served too. Every open pull
 * request allows all three merge methods; every repository's default branch is main.
 * pr.merge and pr.review refuse a head other than the fixture's head. pr.get --fresh answers
 * with the detail, as the daemon does. POST /__mock/gh/pr-fail?command=pr.get
 * makes its next --fresh fail (UNAVAILABLE, like a refresh GitHub refused);
 * ?command=pr.merge fails the next merge like a moved head (FAILED_PRECONDITION);
 * ?command=pr.review fails the next review as unconfirmed (UNAVAILABLE; the same text
 * of the same commit then gets that error for 2 minutes, like the daemon's write memo). A review or comment is posted as the viewer: it joins the comments, the viewer's
 * reviewer entry takes the review's state (its request is answered), and updated_at
 * moves. Approving or requesting changes on the viewer's own pull request is refused
 * with GitHub's message, as the daemon relays it (FAILED_PRECONDITION).
 *
 * Task boxes (pr.checkbox; SetPullRequestCheckbox): see setCheckbox.
 *
 * Draft and auto-merge (pr.draft, also --draft=false, and pr.auto-merge; SetPullRequestDraft and
 * SetPullRequestAutoMerge), with the daemon's refusals (FAILED_PRECONDITION; no write
 * access is PERMISSION_DENIED): not open, already so, a draft with auto-merge, a method
 * the repository disallows, a head other than the fixture's head. Every repository
 * allows auto-merge (auto_merge_allowed) except other-org/lib (#77, #81): turning it on
 * there is refused as the repository not allowing it. A pull request whose merge state
 * is clean (#142, #146) is refused like GitHub's "clean status" (merge it instead);
 * #145 is a draft, so it needs pr.draft --draft=false first; #147 (checks failing, blocked) takes
 * auto-merge. A change flips the fixture (draft, auto_merge_enabled and
 * auto_merge_method) and announces it.
 *
 * Close and reopen (pr.close, which asks first naming the pull request, and pr.close --closed=false;
 * SetPullRequestClosed), with the daemon's refusals: closing what is not open
 * (FAILED_PRECONDITION), reopening what is open or merged (FAILED_PRECONDITION), and a
 * viewer GitHub would not let (PERMISSION_DENIED: #140, read access on someone else's).
 * viewer_can_close is the viewer's write access or authorship, and viewer_can_reopen that
 * on a closed pull request (closeFields), on every read. #131 is closed: Reopen. A change
 * flips the fixture's state (and the summary the dashboards list) and announces it.
 */
import { type MessageInitShape } from "@bufbuild/protobuf";
import { timestampFromDate, type Timestamp } from "@bufbuild/protobuf/wkt";
import { Code, ConnectError } from "@connectrpc/connect";
import {
  CheckConclusion,
  CheckRollupState,
  CheckStatus,
  DiffSide,
  PullRequestCommentKind,
  PullRequestReviewEvent,
  PullRequestReviewState,
  PullRequestState,
  ReviewDecision,
  ReviewerKind,
  type GhEventSchema,
  type PullRequestDetailSchema,
  PullRequestMergeMethod,
  MergeBlocker,
  MergeStateStatus,
  Mergeable,
  type ReviewerCandidateSchema,
} from "../src/gen/codefoundry/v1/gh_pb";
import { matchesReviewerSearch, reviewerSearchTokens } from "../src/lib/pr/reviewerSearch";
import { setTaskLine, taskMessage } from "./taskBody";
import { PrDetailError, prDetailCall, fullKeyOf, isCommitSha, prNotFound, REVIEWER_LOGIN_RE, TEAM_SLUG_RE } from "./ghRules";
import { behind, ofCommit, prNodeId, type OfCommit } from "./ghRecords";
import type { PrInit } from "./github";
import { goQuote } from "./invoke";
import type { PageErrorCode } from "../src/pagelib/operations";
import { withCheckIds } from "./checkIds";
import { mergeabilityOf, mergeRefusalOf, type BlockerWord } from "./prMergeability";

type DetailInit = MessageInitShape<typeof PullRequestDetailSchema>;
type CandidateInit = MessageInitShape<typeof ReviewerCandidateSchema>;
/** Plain init shapes (no $typeName arm) so spreads type-check, like PrInit. */
interface CommentInit {
  id: string;
  kind: PullRequestCommentKind;
  author: string;
  authorIsBot?: boolean;
  authorAvatarUrl?: string;
  body?: string;
  createdAt?: Timestamp;
  url?: string;
  path?: string;
  reviewState?: PullRequestReviewState;
  reviewId?: string;
}
type GhEventInit = MessageInitShape<typeof GhEventSchema>;

export { PrDetailError, prDetailCall };

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const CF = "alexwaumann/code-foundry";

const ALL_METHODS = [PullRequestMergeMethod.MERGE, PullRequestMergeMethod.SQUASH, PullRequestMergeMethod.REBASE];
export const methodNames: Record<string, PullRequestMergeMethod> = { merge: PullRequestMergeMethod.MERGE, squash: PullRequestMergeMethod.SQUASH, rebase: PullRequestMergeMethod.REBASE };
export const methodWords: Record<string, string> = { merge: "a merge commit", squash: "squash", rebase: "rebase" };

/** pr.review's verdicts: the event, the state the review gets, and the daemon's message ("Approved #N"). */
export const reviewVerdicts: Record<string, { event: PullRequestReviewEvent; done: string }> = {
  approve: { event: PullRequestReviewEvent.APPROVE, done: "Approved #%d" },
  "request-changes": { event: PullRequestReviewEvent.REQUEST_CHANGES, done: "Requested changes on #%d" },
  comment: { event: PullRequestReviewEvent.COMMENT, done: "Commented on #%d (review)" },
};
const reviewStates: Partial<Record<PullRequestReviewEvent, PullRequestReviewState>> = {
  [PullRequestReviewEvent.APPROVE]: PullRequestReviewState.APPROVED,
  [PullRequestReviewEvent.REQUEST_CHANGES]: PullRequestReviewState.CHANGES_REQUESTED,
  [PullRequestReviewEvent.COMMENT]: PullRequestReviewState.COMMENTED,
};
/** GitHub's refusals on the viewer's own pull request (UNPROCESSABLE), as the daemon relays them. */
const ownRefusals: Partial<Record<PullRequestReviewEvent, string>> = {
  [PullRequestReviewEvent.APPROVE]: "Review Can not approve your own pull request",
  [PullRequestReviewEvent.REQUEST_CHANGES]: "Review Can not request changes on your own pull request",
};
/** GitHub's body limit in characters (gh.MaxCommentChars). */
const MAX_COMMENT_CHARS = 65536;
/** How long the daemon remembers a review or comment write's outcome (gh's writeMemoTTL). */
const WRITE_MEMO_TTL_MS = 2 * 60_000;

/** The daemon's body check (gh.NormalizeReview, gh.NormalizeComment): trimmed, required unless optional, at most 65536 characters. */
function normalizeBody(body: string, required: boolean): string {
  const b = body.trim();
  if (required && b === "") throw new PrDetailError("invalid_argument", "invalid argument: a body is required");
  // Code points, as Go's utf8.RuneCountInString counts them.
  const n = Array.from(b).length;
  if (n > MAX_COMMENT_CHARS) throw new PrDetailError("invalid_argument", `invalid argument: the body is ${String(n)} characters, GitHub accepts at most ${String(MAX_COMMENT_CHARS)}`);
  return b;
}

/** MergePullRequestResult, as the command's JSON. */
interface MergeOut {
  merged: boolean;
  sha: string;
  message: string;
  branchDeleted: boolean;
}

/** Why a merge keeps pr's head branch even when asked (the daemon's keepBranch, plus forks), or "". */
function keepBranch(pr: { headRef?: string; baseRef?: string; isCrossRepository?: boolean }, defaultBranch: string): string {
  if (pr.isCrossRepository) return "it is in a fork";
  if (defaultBranch === "") return "the repository's default branch is unknown";
  if (pr.headRef === defaultBranch) return "it is the repository's default branch";
  if (pr.headRef === pr.baseRef) return "it is the base branch";
  return "";
}

const avatar = (login: string) => `https://avatars.example.com/${login.replace("/", "-")}.png`;
const key = (slug: string, number: number) => `${slug.toLowerCase()}#${String(number)}`;
const branchKey = (slug: string, branch: string) => `${slug.toLowerCase()}#${branch}`;

/** Repositories whose "Allow auto-merge" setting is off. */
const AUTO_MERGE_OFF = new Set(["other-org/lib"]);
const autoMergeAllowed = (slug: string) => !AUTO_MERGE_OFF.has(slug.toLowerCase());

/** A pull request state as the daemon's refusals say it ("merged", "closed"). */
/**
 * d with GitHub's viewerCanClose (write access, or the viewer's own pull request) and
 * viewerCanReopen (that, on a closed pull request whose branches are all there: missing is
 * ""), as the daemon reads them.
 */
function closeFields<T extends DetailInit>(d: T, viewer: string, missing: string): T {
  const may = (d.viewerCanUpdate ?? false) || d.pullRequest?.author === viewer;
  d.viewerCanClose = may;
  d.viewerCanReopen = may && d.pullRequest?.state === PullRequestState.CLOSED && missing === "";
  return d;
}

const blockers: Record<BlockerWord, MergeBlocker> = {
  "": MergeBlocker.UNSPECIFIED,
  merged: MergeBlocker.MERGED,
  closed: MergeBlocker.CLOSED,
  draft: MergeBlocker.DRAFT,
  access: MergeBlocker.ACCESS,
  conflicts: MergeBlocker.CONFLICTS,
  behind: MergeBlocker.BEHIND,
  blocked: MergeBlocker.BLOCKED,
};

/** A detail's mergeability as the daemon sends it (mock/prMergeability.ts). */
function mergeabilityInit(d: DetailInit) {
  const m = mergeabilityWord(d);
  return { blocker: blockers[m.blocker], unknown: m.unknown, reason: m.reason };
}

function mergeabilityWord(d: DetailInit) {
  const p = d.pullRequest;
  return mergeabilityOf({
    state: p?.state === PullRequestState.OPEN ? "open" : p?.state === PullRequestState.MERGED ? "merged" : "closed",
    draft: !!p?.draft,
    permission: d.viewerPermission ?? "",
    mergeable: p?.mergeable ? Mergeable[p.mergeable].toLowerCase() : "",
    mergeState: p?.mergeStateStatus ? MergeStateStatus[p.mergeStateStatus].toLowerCase() : "",
    baseRef: p?.baseRef ?? "",
    checks: p?.checks?.state ? CheckRollupState[p.checks.state].toLowerCase() : "",
    review: p?.reviewDecision ? ReviewDecision[p.reviewDecision].toLowerCase() : "",
  });
}

const stateWord = (s: PullRequestState | undefined) => (s === PullRequestState.MERGED ? "merged" : s === PullRequestState.CLOSED ? "closed" : "open");

/** ListReviewerCandidates returns at most this many matches, as GitHub's search does (first: 20). */
const CANDIDATE_SEARCH_LIMIT = 20;

/**
 * The rest of the organization: 120 more assignable users ("ada-abbott" … "zoe-zimmerman",
 * names "Ada Abbott" …), more than GitHub's first page of 100, so only a search finds
 * the last of them.
 */
const ORG_MEMBERS: readonly CandidateInit[] = ["Ada", "Ben", "Cleo", "Dev", "Eli", "Fay", "Gus", "Hana", "Ivo", "Jun", "Kai", "Zoe"].flatMap((first) =>
  ["Abbott", "Brook", "Castro", "Dunn", "Ellis", "Fox", "Grant", "Hale", "Ito", "Zimmerman"].map((last) => {
    const login = `${first}-${last}`.toLowerCase();
    return { id: `U_${login}`, kind: ReviewerKind.USER, login, name: `${first} ${last}`, avatarUrl: avatar(login) };
  }),
);

/**
 * People whose profile names are stored "Last, First" (GitHub's whole-string search for
 * "jane doe" misses them; the daemon's word search finds them). outside-olga has no
 * access to the repository: GitHub answers her request without adding her, so the
 * daemon fails it (FAILED_PRECONDITION).
 */
const STORED_LAST_FIRST: readonly CandidateInit[] = [
  { id: "U_jdoe", kind: ReviewerKind.USER, login: "jdoe", name: "Doe, Jane", avatarUrl: avatar("jdoe") },
  { id: "U_zdoe", kind: ReviewerKind.USER, login: "zdoe", name: "Doerr, Janelle", avatarUrl: avatar("zdoe") },
  { id: "U_olga", kind: ReviewerKind.USER, login: "outside-olga", name: "Outside, Olga", avatarUrl: avatar("outside-olga") },
];
/** Logins GitHub accepts a request for without adding them (no access to the repository). */
const NO_ACCESS = new Set(["outside-olga"]);

/**
 * The daemon's search (internal/store/gh/reviewer_search.go): one word is GitHub's
 * substring match; several keep whoever has every word in the login or the name, login
 * prefix first, then name-word prefixes, then the rest, each by login.
 */
function searchRank(c: CandidateInit, term: string): number | null {
  const login = c.login ?? "";
  const name = c.name ?? "";
  const words = reviewerSearchTokens(term);
  if (words.length < 2) {
    const q = term.toLowerCase();
    return login.toLowerCase().includes(q) || name.toLowerCase().includes(q) ? 0 : null;
  }
  if (!matchesReviewerSearch(login, name, term)) return null;
  const fold = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
  const tokens = words.map(fold).filter((t) => t !== "");
  if (tokens.some((t) => fold(login).startsWith(t))) return 0;
  const nameWords = name.split(/[^\p{L}\p{N}']+/u).map(fold);
  return tokens.every((t) => nameWords.some((w) => w.startsWith(t))) ? 1 : 2;
}

export interface PrDetailHooks {
  t0: number;
  viewer: string;
  publishGh: (e: GhEventInit) => void;
  /** The summary of a pull request the dashboards or branches list. */
  findPr: (slug: string, number: number) => PrInit | undefined;
  /** Whether GitHub has the repository: one a dashboard lists a pull request of, or a project's origin. */
  hasRepo?: (slug: string) => boolean;
  /** A pull request as the daemon tells it: its node id, and the revision the lists have too (mock/ghRecords.ts). */
  told: (pr: PrInit) => PrInit;
  /** A new pull request authored by the viewer (a revert): put it in the lists. */
  addAuthored: (pr: PrInit) => void;
  /** The open pull requests based on a branch. */
  basedOn?: (slug: string, branch: string) => PrInit[];
  /** A pull request was merged here, into baseRef. */
  landed?: (slug: string, headRef: string, baseRef: string) => void;
  /**
   * The store's local mark (pr_confirm.go, pr_merged_overlay.go) and the poll after it: the
   * rows the dashboards and branches list for slug#number take patch and it moves to the lists
   * where it belongs now, announced as the daemon does (dashboard_updated,
   * branch_pull_requests_updated, pull_request_detail_updated when it is a write, then
   * pull_request_changed).
   */
  mark: (slug: string, number: number, patch: Partial<PrInit>, write?: boolean) => void;
  /** A pull request summary built like the dashboards' (for fixtures on no dashboard). */
  makePr: (slug: string, number: number, title: string, o?: Partial<PrInit> & { ageMs?: number }) => PrInit;
  count: (rpc: string) => void;
}

export class PrDetailWorld {
  private readonly details = new Map<string, DetailInit>();
  /** The details a next read serves as a stale copy (markStale); timer: the fetch behind it started; own: what it has of its commit, when a push is what it misses. */
  private readonly stale = new Map<string, { ms: number; timer: ReturnType<typeof setTimeout> | null; apply: ((now: DetailInit) => void) | null; own: OfCommit | null }>();
  private readonly candidates = new Map<string, CandidateInit[]>();
  /** Revert and merge outcomes, kept for gh's writeMemoTTL (at: when). */
  private readonly reverts = new Map<string, { at: number; res: { number: number; url: string } }>();
  private readonly merges = new Map<string, { at: number; res: MergeOut; deleteAsked: boolean }>();
  /** The merge state a pull request had before pr.draft (GitHub's DRAFT replaces it), for pr.draft --draft=false. */
  private readonly beforeDraft = new Map<string, MergeStateStatus>();
  /** Review and comment outcomes by write (pull request, kind, trimmed text), like the daemon's write memos. */
  private readonly writeMemos = new Map<string, { at: number; result?: unknown; error?: ConnectError }>();
  /** The branches a merge deleted ("slug#branch"). */
  private readonly goneBranches = new Set<string>();
  private nextNumber = 151;
  /** Commands whose next run fails (POST /__mock/gh/pr-fail?command=…). */
  readonly failNext = new Set<string>();
  /** How long GetPullRequestDetail waits, as a daemon with nothing cached does at GitHub (POST /__mock/gh/pr-detail-delay?ms=…). */
  readDelayMs = 0;
  /** How long pr.task, pr.merge and pr.review take (POST /__mock/gh/pr-delay?ms=…). */
  threadDelayMs = 0;

  constructor(private readonly h: PrDetailHooks) {
    const open = h.findPr(CF, 145);
    const merged = h.findPr(CF, 138);
    if (open) this.details.set(key(CF, 145), this.openDetail(open));
    if (merged) this.details.set(key(CF, 138), this.mergedDetail(merged));
    this.details.set(key(CF, 131), this.closedDetail());
    this.details.set(key(CF, 140), this.readOnlyDetail());
    this.details.set(key(CF, 146), this.forkDetail());
    // #147: the viewer's open pull request whose checks fail, on no dashboard (the
    // linked PRs fixtures, e2e/linkedprs.spec.ts, link it with /__mock/link-pr).
    this.details.set(key(CF, 147), this.linkedDetail());
    // #139: a teammate's pull request awaiting the viewer's review, in a repository the
    // viewer can write to (the summary-built detail would be read-only).
    const kim = h.findPr(CF, 139);
    if (kim) {
      const d = this.fromSummary(kim);
      d.reviewers = [{ login: h.viewer, requested: true, avatarUrl: avatar(h.viewer) }];
      d.viewerCanUpdate = true;
      d.viewerPermission = "write";
      this.details.set(key(CF, 139), d);
    }
    // gp#14: a teammate's pull request the viewer requested changes on, pushed to since and
    // not re-requested (the dashboard's Re-review · new commits): "Changed since your review".
    const GP_SLUG = "alexwaumann/ghostty-playground";
    const subpixel = h.findPr(GP_SLUG, 14);
    if (subpixel) {
      const d = this.fromSummary(subpixel);
      d.reviewers = [{ login: h.viewer, state: PullRequestReviewState.CHANGES_REQUESTED, submittedAt: this.at(DAY), stale: true, avatarUrl: avatar(h.viewer) }];
      this.details.set(key(GP_SLUG, 14), d);
    }
    for (const d of this.states()) this.details.set(key(CF, d.pullRequest?.number ?? 0), d);
    for (const d of this.details.values()) d.defaultBranch = "main";
    for (const [k, d] of this.details) d.autoMergeAllowed = autoMergeAllowed(k.split("#")[0] ?? "");
    this.candidates.set(key(CF, 145), [
      { id: "T_core", kind: ReviewerKind.TEAM, login: "acme/core", name: "Core", avatarUrl: avatar("acme/core"), isRequested: true },
      { id: "U_ana", kind: ReviewerKind.USER, login: "teammate-ana", name: "Ana", avatarUrl: avatar("teammate-ana"), isRequested: true },
      { id: "U_kim", kind: ReviewerKind.USER, login: "teammate-kim", name: "Kim", avatarUrl: avatar("teammate-kim"), isRequested: true },
      { id: "U_lee", kind: ReviewerKind.USER, login: "teammate-lee", name: "Lee", avatarUrl: avatar("teammate-lee") },
      { id: "U_max", kind: ReviewerKind.USER, login: "teammate-max", name: "", avatarUrl: avatar("teammate-max") },
      ...STORED_LAST_FIRST.map((m) => ({ ...m })),
      ...ORG_MEMBERS.map((m) => ({ ...m })),
    ]);
  }

  private at(msAgo: number): Timestamp {
    return timestampFromDate(new Date(this.h.t0 - msAgo));
  }

  private mkComment(kind: PullRequestCommentKind, id: string, author: string, body: string, agoMs: number, extra: Partial<CommentInit> = {}): CommentInit {
    return {
      id,
      kind,
      author,
      authorAvatarUrl: avatar(author),
      body,
      createdAt: this.at(agoMs),
      url: `https://github.com/${CF}/pull/145#${id}`,
      ...extra,
    };
  }

  private openDetail(pr: PrInit): DetailInit {
    const c = this.mkComment.bind(this);
    return {
      pullRequest: pr,
      body: [
        "## Summary",
        "",
        "Attach could race the first output chunk and size the terminal from a stale snapshot.",
        "This moves the resize into the terminal actor and replays it after the snapshot.",
        "",
        "## Test plan",
        "",
        "- [x] `go test ./internal/store/terminal/...`",
        "- [ ] resize a thread while it prints (manual)",
      ].join("\n"),
      labels: [
        { name: "bug", color: "d73a4a" },
        { name: "terminal", color: "0e8a16" },
      ],
      // Requested first (most recent review first, then by login), then the rest; kim
      // reviewed an older head and was asked again.
      reviewers: [
        { login: "teammate-kim", state: PullRequestReviewState.CHANGES_REQUESTED, submittedAt: this.at(3 * HOUR), stale: true, requested: true, avatarUrl: avatar("teammate-kim") },
        { login: "acme/core", isTeam: true, requested: true, avatarUrl: avatar("acme/core") },
        { login: "teammate-ana", requested: true, avatarUrl: avatar("teammate-ana") },
        { login: "coderabbitai", isBot: true, state: PullRequestReviewState.COMMENTED, submittedAt: this.at(6 * HOUR), stale: true, avatarUrl: avatar("coderabbitai") },
      ],
      reviewersTruncated: true,
      commits: [
        ["5a1e0c3d2b9f8e7d6c5b4a39281706f5e4d3c2b1", "fix(terminal): size from the attach snapshot", 9 * HOUR],
        ["6b2f1d4e3c0a9f8e7d6c5b4a39281706f5e4d3c2", "test(terminal): resize during first output", 7 * HOUR],
        ["7c3a2e5f4d1b0a9f8e7d6c5b4a39281706f5e4d3", "refactor(terminal): resize inside the actor", 4 * HOUR],
        ["8d4b3f6a5e2c1b0a9f8e7d6c5b4a39281706f5e4", "fix(terminal): replay resize after snapshot", 2 * HOUR],
      ].map(([sha = "", headline = "", ago = 0]) => ({ sha: String(sha), headline: String(headline), authorLogin: this.h.viewer, authorName: "Alex", committedAt: this.at(Number(ago)) })),
      commitCount: 4,
      comments: [
        c(PullRequestCommentKind.REVIEW, "PRR_bot", "coderabbitai", "**Walkthrough**\n\nThe resize now happens on the actor goroutine. 2 actionable comments.", 6 * HOUR, {
          authorIsBot: true,
          reviewState: PullRequestReviewState.COMMENTED,
        }),
        c(PullRequestCommentKind.ISSUE_COMMENT, "IC_1", "teammate-kim", "Does this also fix the flicker when the sidebar collapses?", 5 * HOUR),
        c(PullRequestCommentKind.ISSUE_COMMENT, "IC_2", this.h.viewer, "Partly: the flicker had a second cause in the layout pass. Follow-up PR.", 4 * HOUR),
        c(PullRequestCommentKind.ISSUE_COMMENT, "IC_ghost", "", "Same race shows up on Linux under load.", 3.5 * HOUR, { authorAvatarUrl: "" }),
        c(PullRequestCommentKind.REVIEW, "PRR_kim", "teammate-kim", "The replay can still drop a resize that arrives during the snapshot. See inline.", 3 * HOUR, {
          reviewState: PullRequestReviewState.CHANGES_REQUESTED,
        }),
      ],
      commentsTruncated: false,
      reviewThreads: [
        {
          id: "PRRT_1",
          path: "internal/store/terminal/actor.go",
          line: 214,
          side: DiffSide.RIGHT,
          isResolved: false,
          isOutdated: false,
          comments: [
            c(PullRequestCommentKind.REVIEW_COMMENT, "PRRC_1", "teammate-kim", "A resize queued while `snapshot()` runs is overwritten here.", 3 * HOUR, { path: "internal/store/terminal/actor.go", reviewId: "PRR_kim" }),
            // A reply: its review (COMMENTED, empty body) is not in comments, like the daemon's.
            c(PullRequestCommentKind.REVIEW_COMMENT, "PRRC_2", this.h.viewer, "Good catch. Keeping the last pending size instead.", 2 * HOUR, { path: "internal/store/terminal/actor.go", reviewId: "PRR_reply" }),
          ],
        },
        {
          id: "PRRT_2",
          path: "internal/store/terminal/attach.go",
          line: 88,
          side: DiffSide.RIGHT,
          isResolved: false,
          isOutdated: false,
          comments: [c(PullRequestCommentKind.REVIEW_COMMENT, "PRRC_3", "coderabbitai", "Consider returning the error from `Resize` instead of logging it.", 6 * HOUR, { authorIsBot: true, path: "internal/store/terminal/attach.go", reviewId: "PRR_bot" })],
        },
        {
          id: "PRRT_3",
          path: "internal/store/terminal/terminal.go",
          line: 40,
          side: DiffSide.LEFT,
          isResolved: true,
          isOutdated: true,
          comments: [c(PullRequestCommentKind.REVIEW_COMMENT, "PRRC_4", "teammate-kim", "Why remove the size check?", 8 * HOUR, { path: "internal/store/terminal/terminal.go", reviewId: "PRR_kim_old" })],
        },
      ],
      reviewThreadsTruncated: false,
      checks: [
        { name: "test (macos-15)", workflow: "CI", status: CheckStatus.COMPLETED, conclusion: CheckConclusion.FAILURE, url: "https://github.com/alexwaumann/code-foundry/actions/runs/1/job/11", startedAt: this.at(100 * MIN), completedAt: this.at(92 * MIN) },
        { name: "lint", workflow: "CI", status: CheckStatus.COMPLETED, conclusion: CheckConclusion.FAILURE, url: "https://github.com/alexwaumann/code-foundry/actions/runs/1/job/12", startedAt: this.at(100 * MIN), completedAt: this.at(98 * MIN) },
        { name: "e2e (webkit)", workflow: "CI", status: CheckStatus.IN_PROGRESS, url: "https://github.com/alexwaumann/code-foundry/actions/runs/1/job/15", startedAt: this.at(10 * MIN) },
        { name: "e2e (chromium)", workflow: "CI", status: CheckStatus.QUEUED, url: "https://github.com/alexwaumann/code-foundry/actions/runs/1/job/16" },
        { name: "build", workflow: "CI", status: CheckStatus.COMPLETED, conclusion: CheckConclusion.SUCCESS, url: "https://github.com/alexwaumann/code-foundry/actions/runs/1/job/13", startedAt: this.at(100 * MIN), completedAt: this.at(95 * MIN) },
        { name: "test (ubuntu-24.04)", workflow: "CI", status: CheckStatus.COMPLETED, conclusion: CheckConclusion.SUCCESS, url: "https://github.com/alexwaumann/code-foundry/actions/runs/1/job/14", startedAt: this.at(100 * MIN), completedAt: this.at(90 * MIN) },
        { name: "release-notes", workflow: "Release", status: CheckStatus.COMPLETED, conclusion: CheckConclusion.SKIPPED, startedAt: this.at(100 * MIN), completedAt: this.at(100 * MIN) },
      ],
      nodeId: "PR_kwMock145",
      mergeMethodsAllowed: ALL_METHODS,
      viewerCanUpdate: true,
      viewerPermission: "admin",
      fetchedAt: this.at(20_000),
      lastError: "",
    };
  }

  private mergedDetail(pr: PrInit): DetailInit {
    const url = (id: string) => `https://github.com/${CF}/pull/138#${id}`;
    return {
      pullRequest: pr,
      body: "## Summary\n\nEvery GitHub request goes through one worker with a minimum gap, so bursts cannot trip the secondary rate limit.",
      labels: [{ name: "chore", color: "c5def5" }],
      reviewers: [{ login: "teammate-kim", state: PullRequestReviewState.APPROVED, submittedAt: this.at(DAY + 2 * HOUR), avatarUrl: avatar("teammate-kim") }],
      commits: [
        { sha: "1f0e2d3c4b5a69788796a5b4c3d2e1f0a9b8c7d6", headline: "chore(gh): one worker for every request", authorLogin: this.h.viewer, authorName: "Alex", committedAt: this.at(2 * DAY) },
        { sha: "2a1f3e4d5c6b7a8998a7b6c5d4e3f2a1b0c9d8e7", headline: "test(gh): pacing", authorLogin: this.h.viewer, authorName: "Alex", committedAt: this.at(DAY + 5 * HOUR) },
      ],
      commitCount: 2,
      comments: [
        { id: "PRR_ok", kind: PullRequestCommentKind.REVIEW, author: "teammate-kim", authorAvatarUrl: avatar("teammate-kim"), body: "LGTM", createdAt: this.at(DAY + 2 * HOUR), url: url("PRR_ok"), reviewState: PullRequestReviewState.APPROVED },
        { id: "IC_m1", kind: PullRequestCommentKind.ISSUE_COMMENT, author: this.h.viewer, authorAvatarUrl: avatar(this.h.viewer), body: "Merging; the 1s gap is in the note.", createdAt: this.at(DAY + HOUR), url: url("IC_m1") },
      ],
      reviewThreads: [
        {
          id: "PRRT_m1",
          path: "internal/store/gh/pace.go",
          line: 31,
          side: DiffSide.RIGHT,
          isResolved: true,
          comments: [{ id: "PRRC_m1", kind: PullRequestCommentKind.REVIEW_COMMENT, author: "teammate-kim", body: "Jitter here too?", createdAt: this.at(DAY + 3 * HOUR), path: "internal/store/gh/pace.go", url: url("PRRC_m1") }],
        },
      ],
      checks: [
        { name: "build", workflow: "CI", status: CheckStatus.COMPLETED, conclusion: CheckConclusion.SUCCESS, startedAt: this.at(DAY + 4 * HOUR), completedAt: this.at(DAY + 3 * HOUR) },
        { name: "lint", workflow: "CI", status: CheckStatus.COMPLETED, conclusion: CheckConclusion.SUCCESS, startedAt: this.at(DAY + 4 * HOUR), completedAt: this.at(DAY + 3 * HOUR) },
        { name: "test (macos-15)", workflow: "CI", status: CheckStatus.COMPLETED, conclusion: CheckConclusion.SUCCESS, startedAt: this.at(DAY + 4 * HOUR), completedAt: this.at(DAY + 3 * HOUR) },
        // The rest of the 12 that its rollup counts (mock/github.ts).
        ...["test (ubuntu-24.04)", "vet", "staticcheck", "typecheck", "frontend", "e2e", "docs", "licenses", "release dry run"].map((name) => (
          { name, workflow: "CI", status: CheckStatus.COMPLETED, conclusion: CheckConclusion.SUCCESS, startedAt: this.at(DAY + 4 * HOUR), completedAt: this.at(DAY + 3 * HOUR) })),
      ],
      mergeCommitSha: "3c3c4651aa0b9c8d7e6f5a4b3c2d1e0f9a8b7c6d",
      mergedBy: this.h.viewer,
      closedAt: pr.mergedAt,
      nodeId: "PR_kwMock138",
      viewerCanUpdate: true,
      viewerPermission: "admin",
      fetchedAt: this.at(20_000),
      lastError: "",
    };
  }

  /** #131: closed without merging; the viewer's, so they could revert, but there is nothing to revert. */
  private closedDetail(): DetailInit {
    const pr = this.h.makePr(CF, 131, "feat(gui): tabbed terminals (superseded by split panes)", {
      headRef: "feat/tabs",
      state: PullRequestState.CLOSED,
      ageMs: 4 * DAY,
      reviewDecision: ReviewDecision.REVIEW_REQUIRED,
      checks: { state: CheckRollupState.SUCCESS, total: 2, passed: 2, failed: 0, pending: 0, skipped: 0 },
    });
    return {
      pullRequest: pr,
      body: "Superseded by the split pane layout; closing.",
      commits: [{ sha: "9e8d7c6b5a4f3e2d1c0b9a8f7e6d5c4b3a2f1e0d", headline: "feat(gui): terminal tabs", authorLogin: this.h.viewer, authorName: "Alex", committedAt: this.at(5 * DAY) }],
      commitCount: 1,
      comments: [{ id: "IC_c1", kind: PullRequestCommentKind.ISSUE_COMMENT, author: this.h.viewer, authorAvatarUrl: avatar(this.h.viewer), body: "Closing in favour of split panes.", createdAt: this.at(4 * DAY), url: `https://github.com/${CF}/pull/131#IC_c1` }],
      checks: [
        { name: "build", workflow: "CI", status: CheckStatus.COMPLETED, conclusion: CheckConclusion.SUCCESS, startedAt: this.at(5 * DAY), completedAt: this.at(5 * DAY - 4 * MIN) },
        { name: "test (macos-15)", workflow: "CI", status: CheckStatus.COMPLETED, conclusion: CheckConclusion.SUCCESS, startedAt: this.at(5 * DAY), completedAt: this.at(5 * DAY - 9 * MIN) },
      ],
      closedAt: this.at(4 * DAY),
      nodeId: "PR_kwMock131",
      viewerCanUpdate: true,
      viewerPermission: "admin",
      fetchedAt: this.at(20_000),
    };
  }

  /**
   * #140: someone else's open pull request; the viewer can read only: the reviewer picker
   * explains that it needs write access instead of listing people, and there is no revert.
   */
  private readOnlyDetail(): DetailInit {
    const pr = this.h.makePr(CF, 140, "docs: contributing guide", {
      author: "outside-contrib",
      headRef: "docs/contributing",
      ageMs: 2 * DAY,
      checks: { state: CheckRollupState.PENDING, total: 1, passed: 0, failed: 0, pending: 1, skipped: 0 },
    });
    return {
      pullRequest: pr,
      body: "Adds CONTRIBUTING.md.",
      reviewers: [{ login: "teammate-kim", requested: true, avatarUrl: avatar("teammate-kim") }],
      commits: [{ sha: "4b3a2f1e0d9c8b7a6f5e4d3c2b1a0f9e8d7c6b5a", headline: "docs: contributing guide", authorLogin: "outside-contrib", authorName: "Contributor", committedAt: this.at(2 * DAY) }],
      commitCount: 1,
      checks: [{ name: "build", workflow: "CI", status: CheckStatus.QUEUED, description: "Waiting for a maintainer to approve the workflow run" }],
      nodeId: "PR_kwMock140",
      mergeMethodsAllowed: ALL_METHODS,
      viewerCanUpdate: false,
      viewerPermission: "read",
      fetchedAt: this.at(20_000),
    };
  }

  /** #146: an outside contributor's open pull request from a fork, ready to merge. */
  private forkDetail(): DetailInit {
    const pr = this.h.makePr(CF, 146, "fix(cli): typo in --help", {
      author: "outside-contrib",
      headRef: "patch-1",
      headSha: "f04c146000000000000000000000000000000000",
      isCrossRepository: true,
      reviewDecision: ReviewDecision.APPROVED,
      mergeStateStatus: MergeStateStatus.CLEAN,
      ageMs: 6 * HOUR,
      checks: { state: CheckRollupState.SUCCESS, total: 1, passed: 1, failed: 0, pending: 0, skipped: 0 },
    });
    return {
      pullRequest: pr,
      body: "Fixes a typo.",
      commits: [{ sha: "f04c146000000000000000000000000000000000", headline: "fix(cli): typo in --help", authorLogin: "outside-contrib", authorName: "Contributor", committedAt: this.at(6 * HOUR) }],
      commitCount: 1,
      checks: [{ name: "build", workflow: "CI", status: CheckStatus.COMPLETED, conclusion: CheckConclusion.SUCCESS, startedAt: this.at(6 * HOUR), completedAt: this.at(6 * HOUR - 3 * MIN) }],
      nodeId: "PR_kwMock146",
      mergeMethodsAllowed: ALL_METHODS,
      viewerCanUpdate: true,
      viewerPermission: "admin",
      fetchedAt: this.at(20_000),
    };
  }

  /**
   * #147: the viewer's open pull request with 14 checks, 2 of them failing (the rollup
   * the Linked PRs row shows matches the runs the PR tab lists).
   */
  private linkedDetail(): DetailInit {
    const pr = this.h.makePr(CF, 147, "feat(thread): link pull requests from pr-link transcript records", {
      headRef: "cf/linked-prs",
      headSha: "a71c147000000000000000000000000000000000",
      ageMs: 25 * MIN,
      checks: { state: CheckRollupState.FAILURE, total: 14, passed: 11, failed: 2, pending: 0, skipped: 1 },
    });
    const run = (n: number) => `https://github.com/${CF}/actions/runs/147/job/${String(n)}`;
    const ok = (name: string, n: number, workflow = "CI") => ({
      name,
      workflow,
      status: CheckStatus.COMPLETED,
      conclusion: CheckConclusion.SUCCESS,
      url: run(n),
      startedAt: this.at(24 * MIN),
      completedAt: this.at(24 * MIN - (2 + n) * 30_000),
    });
    return {
      pullRequest: pr,
      body: "Claude Code writes a `pr-link` record to the session transcript whenever it sees a pull request. The runner parses them, stores every distinct URL per thread and publishes `Thread.linked_pull_requests`.\n\n- migration 0010 `thread_pull_requests`\n- backfill on reconnect from the skipped transcript bytes\n- `thread list` PRS column",
      commits: [
        { sha: "e589570000000000000000000000000000000000", headline: "feat(thread): linked pull requests from Claude's pr-link transcript records", authorLogin: this.h.viewer, authorName: "Alex", committedAt: this.at(40 * MIN) },
        { sha: "f6990c6000000000000000000000000000000000", headline: "feat(api): Thread.linked_pull_requests in the proto, API and thread.list", authorLogin: this.h.viewer, authorName: "Alex", committedAt: this.at(33 * MIN) },
        { sha: "a71c147000000000000000000000000000000000", headline: "feat(gui): map linked pull requests into ThreadView", authorLogin: this.h.viewer, authorName: "Alex", committedAt: this.at(25 * MIN) },
      ],
      commitCount: 3,
      checks: [
        { name: "test (macos-15)", workflow: "CI", status: CheckStatus.COMPLETED, conclusion: CheckConclusion.FAILURE, url: run(1), startedAt: this.at(24 * MIN), completedAt: this.at(16 * MIN) },
        { name: "e2e (webkit)", workflow: "CI", status: CheckStatus.COMPLETED, conclusion: CheckConclusion.FAILURE, url: run(2), startedAt: this.at(24 * MIN), completedAt: this.at(13 * MIN) },
        ok("build", 3),
        ok("lint", 4),
        ok("vet", 5),
        ok("staticcheck", 6),
        ok("gofmt", 7),
        ok("test (ubuntu-24.04)", 8),
        ok("frontend typecheck", 9),
        ok("frontend lint", 10),
        ok("frontend test", 11),
        ok("e2e (chromium)", 12),
        ok("buf lint", 13),
        { name: "release-notes", workflow: "Release", status: CheckStatus.COMPLETED, conclusion: CheckConclusion.SKIPPED, url: run(14), startedAt: this.at(24 * MIN), completedAt: this.at(24 * MIN) },
      ],
      nodeId: "PR_kwMock147",
      mergeMethodsAllowed: ALL_METHODS,
      viewerCanUpdate: true,
      viewerPermission: "admin",
      fetchedAt: this.at(20_000),
    };
  }

  /**
   * #160-#165: the readiness box's other states, each an open pull request on no dashboard
   * with seven checks, an approval (or changes requested) and a description long enough to
   * fold; the viewer's own but #165, whose review the viewer is asked for.
   */
  private states(): DetailInit[] {
    const run = (n: number, j: number) => `https://github.com/${CF}/actions/runs/${String(n)}/job/${String(j)}`;
    const ok = (n: number, name: string, j: number) => ({ name, workflow: "CI", status: CheckStatus.COMPLETED, conclusion: CheckConclusion.SUCCESS, url: run(n, j), startedAt: this.at(50 * MIN), completedAt: this.at(50 * MIN - (2 + j) * 30_000) });
    const passing = (n: number) => ["build", "lint", "vet", "test (macos-15)", "test (ubuntu-24.04)", "e2e (webkit)", "frontend test"].map((name, j) => ok(n, name, j + 1));
    const approved = (agoMs: number) => [{ login: "teammate-kim", state: PullRequestReviewState.APPROVED, submittedAt: this.at(agoMs), avatarUrl: avatar("teammate-kim") }];
    const body = (what: string) =>
      [
        "## Summary",
        "",
        `${what}. The change keeps the existing behaviour for every caller that already passes a context and moves the rest onto the new path, so nothing changes for threads started before the upgrade.`,
        "",
        "## What changed",
        "",
        "- The store owns the lifecycle now; handlers only read snapshots.",
        "- Table tests for each branch, fakes under the package's test dir.",
        "- A step note with the decisions and gotchas.",
        "",
        "## Test plan",
        "",
        "- [x] make check",
        "- [x] exercised end to end against a scratch daemon",
      ].join("\n");
    const make = (n: number, title: string, head: string, o: Partial<PrInit> & { ageMs?: number }, d: Partial<Omit<DetailInit, "$typeName" | "$unknown">>): DetailInit => {
      const headSha = `${String(n)}c0ffee`.padEnd(40, "0");
      const pr = this.h.makePr(CF, n, title, { headRef: head, headSha, reviewDecision: ReviewDecision.APPROVED, checks: { state: CheckRollupState.SUCCESS, total: 7, passed: 7, failed: 0, pending: 0, skipped: 0 }, ...o });
      return {
        pullRequest: pr,
        body: body(title.replace(/^[a-z]+(\([^)]*\))?: /, "").replace(/^./, (c) => c.toUpperCase())),
        reviewers: approved(HOUR),
        commits: [{ sha: headSha, headline: title, authorLogin: this.h.viewer, authorName: "Alex", committedAt: this.at(2 * HOUR) }],
        commitCount: 1,
        checks: passing(n),
        nodeId: `PR_kwMock${String(n)}`,
        mergeMethodsAllowed: ALL_METHODS,
        viewerCanUpdate: true,
        viewerPermission: "admin",
        fetchedAt: this.at(20_000),
        ...d,
      };
    };
    const c = this.mkComment.bind(this);
    const thread = (id: string, path: string, line: number, text: string, outdated = false) => ({
      id,
      path,
      line,
      side: DiffSide.RIGHT,
      isResolved: false,
      isOutdated: outdated,
      comments: [c(PullRequestCommentKind.REVIEW_COMMENT, `${id}_c`, "teammate-ana", text, 3 * HOUR, { path, reviewId: "PRR_ana160", url: `https://github.com/${CF}/pull/160#${id}` })],
    });
    const running = (n: number) => [
      ...passing(n).slice(0, 4),
      { name: "e2e (webkit)", workflow: "CI", status: CheckStatus.IN_PROGRESS, url: run(n, 5), startedAt: this.at(6 * MIN) },
      { name: "test (macos-15)", workflow: "CI", status: CheckStatus.IN_PROGRESS, url: run(n, 6), startedAt: this.at(4 * MIN) },
      { name: "release-notes", workflow: "Release", status: CheckStatus.QUEUED, url: run(n, 7) },
    ];
    const runningRollup = { state: CheckRollupState.PENDING, total: 7, passed: 4, failed: 0, pending: 3, skipped: 0 };
    return [
      make(
        160,
        "feat(gh): batch the dashboard query per viewer",
        "cf/gh-batch",
        { reviewDecision: ReviewDecision.CHANGES_REQUESTED, ageMs: 40 * MIN },
        {
          reviewers: [
            { login: "teammate-ana", state: PullRequestReviewState.CHANGES_REQUESTED, submittedAt: this.at(3 * HOUR), avatarUrl: avatar("teammate-ana") },
            { login: "teammate-lee", requested: true, avatarUrl: avatar("teammate-lee") },
          ],
          comments: [
            c(PullRequestCommentKind.REVIEW, "PRR_ana160", "teammate-ana", "The fingerprint misses check reruns, so a rerun never wakes anyone.", 3 * HOUR, {
              reviewState: PullRequestReviewState.CHANGES_REQUESTED,
              url: `https://github.com/${CF}/pull/160#PRR_ana160`,
            }),
          ],
          reviewThreads: [
            thread("PRRT_160a", "internal/store/gh/dashboard.go", 88, "This query runs per project; batch it per viewer."),
            thread("PRRT_160b", "internal/store/gh/dashboard.go", 140, "Same here."),
            thread("PRRT_160c", "internal/store/gh/fingerprint.go", 12, "A rerun keeps the check count: fingerprint the run ids.", true),
          ],
        },
      ),
      make(161, "refactor(panel): move tab state into the panel store", "cf/panel-tabs", { mergeable: Mergeable.CONFLICTING, mergeStateStatus: MergeStateStatus.DIRTY, ageMs: DAY }, { reviewers: approved(DAY) }),
      make(162, "feat(prs): needs-review queue on the PRs page", "cf/prs-queue", { mergeStateStatus: MergeStateStatus.BEHIND, ageMs: 3 * HOUR }, { reviewers: approved(2 * HOUR) }),
      make(163, "fix(sidebar): keep the selected row in view on resize", "cf/sidebar-scroll", { checks: runningRollup, ageMs: 4 * MIN }, { reviewers: approved(10 * MIN), checks: running(163) }),
      make(
        164,
        "fix(sidebar): scroll the new thread into view",
        "cf/sidebar-new-row",
        { checks: runningRollup, ageMs: 2 * MIN },
        { reviewers: approved(10 * MIN), checks: running(164), autoMergeEnabled: true, autoMergeMethod: PullRequestMergeMethod.SQUASH },
      ),
      make(
        165,
        "fix(terminal): keep the cursor where it was after a resize",
        "ana/cursor-resize",
        { author: "teammate-ana", reviewRequests: [this.h.viewer], mergeStateStatus: MergeStateStatus.CLEAN, ageMs: 50 * MIN },
        { reviewers: [...approved(30 * MIN), { login: this.h.viewer, requested: true, avatarUrl: avatar(this.h.viewer) }] },
      ),
    ];
  }

  /** A minimal detail from a listed pull request's summary. */
  private fromSummary(pr: PrInit): DetailInit {
    return {
      pullRequest: pr,
      body: "",
      reviewers: (pr.reviewRequests ?? []).map((login) => ({ login, isTeam: login.includes("/"), requested: true, avatarUrl: avatar(login) })),
      nodeId: prNodeId(pr.repoSlug, pr.number),
      mergeMethodsAllowed: ALL_METHODS,
      viewerCanUpdate: pr.author === this.h.viewer,
      viewerPermission: pr.author === this.h.viewer ? "admin" : "read",
      mergedBy: pr.state === PullRequestState.MERGED ? pr.author : "",
      closedAt: pr.mergedAt,
      defaultBranch: "main",
      autoMergeAllowed: autoMergeAllowed(pr.repoSlug),
      fetchedAt: this.at(20_000),
    };
  }

  /** The detail of slug#number: the slug checked (gh.fullKeyOf), GitHub's NOT_FOUND when nothing has it. */
  private detailOf(slug: string, number: number): DetailInit {
    fullKeyOf(slug, number);
    const k = key(slug, number);
    let d = this.details.get(k);
    if (!d) {
      const pr = this.h.findPr(slug, number);
      // GitHub resolves the repository before the pull request.
      if (!pr && this.h.hasRepo && !this.h.hasRepo(slug)) throw new PrDetailError("not_found", `not found on github: Could not resolve to a Repository with the name '${fullKeyOf(slug, number)}'.`);
      if (!pr) throw prNotFound(number);
      d = this.fromSummary(pr);
      this.details.set(k, d);
    }
    return d;
  }

  /** KnownPullRequest's title (pr_watch.go): what a detail or a list already has, never a read. */
  knownTitle(slug: string, number: number): string {
    const k = key(slug.trim().toLowerCase(), number);
    return ((this.details.get(k)?.pullRequest as PrInit | undefined)?.title ?? this.h.findPr(slug, number)?.title ?? "").trim();
  }

  /** The pull request of a detail that was read, also one that no list has. */
  known(slug: string, number: number): PrInit | undefined {
    return this.details.get(key(slug, number))?.pullRequest as PrInit | undefined;
  }

  /** The pull request's head and base commits as its detail has them (mock/prDiff.ts); null when it has no detail. */
  shas(slug: string, number: number): { head: string; base: string } | null {
    try {
      const of = this.detailOf(slug, number).pullRequest as PrInit | undefined;
      const pr = of && this.told(slug, of);
      return { head: pr?.headSha ?? "", base: pr?.baseSha ?? "" };
    } catch {
      return null;
    }
  }

  /** GetPullRequestDetail's wait (readDelayMs). */
  async delayed<T>(read: () => T): Promise<T> {
    if (this.readDelayMs > 0) await new Promise((r) => setTimeout(r, this.readDelayMs));
    return read();
  }

  get(slug: string, number: number, refresh: boolean): DetailInit {
    this.h.count("GetPullRequestDetail");
    const d = this.detailOf(slug, number);
    if (refresh) d.fetchedAt = timestampFromDate(new Date());
    const now = closeFields(this.staleFirst(slug, number, d), this.h.viewer, this.missingBranch(d));
    // A copy: the fixture's own pull request stays the one its lists hold.
    const out = { ...now, checks: withCheckIds(now.checks) } as DetailInit;
    const told = now.pullRequest ? ({ ...out, pullRequest: this.told(slug, now.pullRequest as PrInit) } as DetailInit) : out;
    return { ...told, mergeability: mergeabilityInit(told) } as DetailInit;
  }

  /** The pull request of a detail: told as everything tells it, but with the commit that the detail is of (records.show). */
  private told(slug: string, pr: PrInit): PrInit {
    const own = this.stale.get(key(slug, pr.number))?.own;
    return own ? behind(this.h.told(pr), own) : this.h.told(pr);
  }

  /** The daemon's stale-first read: the copy as it was, marked refreshing, and the fetch behind it starts (pr-stale). */
  private staleFirst(slug: string, number: number, d: DetailInit): DetailInit {
    const k = key(slug, number);
    const stale = this.stale.get(k);
    if (!stale) return d;
    if (stale.timer === null) {
      stale.timer = setTimeout(() => {
        this.stale.delete(k);
        const now = this.details.get(k);
        if (!now) return;
        stale.apply?.(now);
        now.fetchedAt = timestampFromDate(new Date());
        this.h.publishGh({ event: { case: "pullRequestDetailUpdated", value: { repoSlug: slug.toLowerCase(), number } } });
      }, stale.ms);
    }
    return { ...d, refreshing: true };
  }

  /**
   * fetchFullJob before a write decides (pr_merge.go, pr_draft.go freshFor): a fresh look at
   * GitHub, which the fixture stands for. A stale copy's pending change lands now, and is
   * announced (fetchFull: a change, or a read waiting on it); the copy is fetched now.
   */
  private fetchFresh(slug: string, number: number): DetailInit {
    const k = key(slug, number);
    const d = this.detailOf(slug, number);
    const stale = this.stale.get(k);
    this.stale.delete(k);
    if (stale?.timer) clearTimeout(stale.timer);
    stale?.apply?.(d);
    d.fetchedAt = timestampFromDate(new Date());
    if (stale && (stale.apply !== null || stale.timer !== null)) this.h.publishGh({ event: { case: "pullRequestDetailUpdated", value: { repoSlug: slug.toLowerCase(), number } } });
    return d;
  }

  /** invalidateFull: after GitHub refused a write in the pull request's state, clients re-read. */
  private invalidate(slug: string, number: number): void {
    this.h.publishGh({ event: { case: "pullRequestDetailUpdated", value: { repoSlug: slug.toLowerCase(), number } } });
  }

  /**
   * The next read answers from the copy with refreshing set, and the refresh lands ms after
   * that read (never, with a negative ms: the panel keeps saying so), adding body to the
   * description as a change GitHub had. With a head, a poll has just seen a push: the lists
   * have the new head and this says so, while the copy keeps its commit until the refresh
   * lands. Used for stale-first reads: e2e/pull-request-page.spec.ts.
   */
  markStale(slug: string, number: number, ms: number, body: string, head = ""): boolean {
    const d = this.details.get(key(slug, number));
    if (!d) return false;
    const apply =
      body || head
        ? (now: DetailInit) => {
            if (body) now.body = `${now.body ?? ""}\n\n${body}`;
            if (!head) return;
            now.commits = [...(now.commits ?? []), { sha: head, headline: "pushed while the panel showed the commits before it", authorLogin: this.h.viewer, authorName: "Alex", committedAt: timestampFromDate(new Date()) }];
            now.commitCount = (now.commitCount ?? 0) + 1;
          }
        : null;
    const pr = d.pullRequest as PrInit | undefined;
    this.stale.set(key(slug, number), { ms: ms < 0 ? 2 ** 31 - 1 : ms, timer: null, apply, own: head && pr ? ofCommit(pr) : null });
    if (head && pr) {
      const pushed = { headSha: head, updatedAt: timestampFromDate(new Date()) };
      Object.assign(pr, pushed); // also one that no list has
      this.h.mark(slug, number, pushed);
      this.invalidate(slug, number);
    }
    return true;
  }

  /**
   * The pending requests, then (for a non-empty query) up to 20 people matching it as
   * the daemon does (searchRank: one word is a substring of the login or name, several
   * must all be there, best matches first); a requested match is listed once.
   */
  listCandidates(slug: string, number: number, query: string) {
    const q = query.trim();
    this.h.count("ListReviewerCandidates");
    if (q) this.h.count("ListReviewerCandidates query");
    const list = this.candidateList(slug, number);
    const byLogin = (a: CandidateInit, b: CandidateInit) => (a.login ?? "").localeCompare(b.login ?? "");
    const requested = list.filter((c) => c.isRequested).sort(byLogin);
    const matches =
      q === ""
        ? []
        : list
            .filter((c) => c.kind !== ReviewerKind.TEAM)
            .map((c) => ({ c, rank: searchRank(c, q) }))
            .filter((x): x is { c: CandidateInit; rank: number } => x.rank !== null);
    const found = matches
            .slice(0, CANDIDATE_SEARCH_LIMIT)
            .filter((x) => !x.c.isRequested)
            .sort((a, b) => a.rank - b.rank || byLogin(a.c, b.c))
            .map((x) => x.c);
    return { candidates: [...requested, ...found], more: matches.length > CANDIDATE_SEARCH_LIMIT };
  }

  /** The candidates (stored, mutable), made up from teammates when none are set. */
  private candidateList(slug: string, number: number): CandidateInit[] {
    const d = this.detailOf(slug, number);
    const k = key(slug, number);
    let list = this.candidates.get(k);
    if (!list) {
      const author = d.pullRequest?.author ?? "";
      list = ["teammate-ana", "teammate-kim", "teammate-lee", this.h.viewer]
        .filter((l) => l !== author)
        .map((login): CandidateInit => ({ id: `U_${login}`, kind: ReviewerKind.USER, login, name: "", avatarUrl: avatar(login), isRequested: false }))
        .concat(ORG_MEMBERS.map((m) => ({ ...m })));
      this.candidates.set(k, list);
    }
    return list;
  }

  /**
   * Requests or withdraws a review (SetReviewRequest), as the daemon: a user login or a team
   * slug ("org/" dropped) checked against GitHub's rules, matched case-insensitively. The
   * candidates, the detail's reviewers and its pending requests are updated and announced.
   * Returns the pending requests afterwards (logins and "org/team").
   */
  setReviewRequest(slug: string, number: number, login: string, kind: ReviewerKind, requested: boolean): string[] {
    this.h.count("SetReviewRequest");
    const [owner = ""] = fullKeyOf(slug, number).split("/");
    const isTeam = kind === ReviewerKind.TEAM;
    let name = login.trim();
    if (isTeam) {
      const cut = name.indexOf("/");
      if (cut >= 0) name = name.slice(cut + 1);
      if (!TEAM_SLUG_RE.test(name)) throw new PrDetailError("invalid_argument", `invalid argument: team ${goQuote(login)}`);
    } else if (!REVIEWER_LOGIN_RE.test(name)) {
      throw new PrDetailError("invalid_argument", `invalid argument: login ${goQuote(login)}`);
    }
    const d = this.detailOf(slug, number);
    const pr = d.pullRequest;
    const list = this.candidateList(slug, number);
    const same = (a: string | undefined, b: string) => (a ?? "").toLowerCase() === b.toLowerCase();
    if (requested && NO_ACCESS.has(name.toLowerCase())) {
      // GitHub answered without adding them; the daemon checks and refuses (SetReviewRequest).
      throw new PrDetailError("failed_precondition", `failed precondition: GitHub did not add ${name} as a reviewer (they may lack access to the repository)`);
    }
    let cand = isTeam ? list.find((c) => c.kind === ReviewerKind.TEAM && (same(c.login, name) || (c.login ?? "").toLowerCase().endsWith(`/${name.toLowerCase()}`))) : list.find((c) => c.kind !== ReviewerKind.TEAM && same(c.login, name));
    if (!cand) {
      const full = isTeam ? `${owner}/${name}` : name;
      cand = { id: `${isTeam ? "T" : "U"}_${full}`, kind: isTeam ? ReviewerKind.TEAM : ReviewerKind.USER, login: full, name: "", avatarUrl: avatar(full) };
      list.push(cand);
    }
    const who = cand.login ?? name;
    // The pending requests GitHub answers with: the pull request's and the candidates' before, this one moved.
    const pending = new Map<string, string>();
    for (const l of [...(pr?.reviewRequests ?? []), ...list.filter((c) => c.isRequested).map((c) => c.login ?? "")]) if (l) pending.set(l.toLowerCase(), l);
    if (requested) pending.set(who.toLowerCase(), who);
    else pending.delete(who.toLowerCase());
    cand.isRequested = requested;
    const reviewers = d.reviewers ?? [];
    const cur = reviewers.find((r) => same(r.login, who));
    if (cur) {
      cur.requested = requested;
    } else if (requested) {
      reviewers.unshift({ login: who, isTeam, requested: true, avatarUrl: avatar(who) });
    }
    // A reviewer who never reviewed leaves the list with their request.
    d.reviewers = reviewers.filter((r) => r.requested || r.state);
    const reviewRequests = [...pending.values()];
    if (pr) pr.reviewRequests = reviewRequests;
    const now = timestampFromDate(new Date());
    this.touch(d, now);
    this.h.mark(slug, number, { reviewRequests, updatedAt: now }, true);
    return reviewRequests;
  }

  /** Opens a revert PR for a merged one (repeats within gh's writeMemoTTL return the same) and announces it. */
  revert(slug: string, number: number): { number: number; url: string } {
    this.h.count("RevertPullRequest");
    fullKeyOf(slug, number);
    const k = key(slug, number);
    const done = this.reverts.get(k);
    if (done && Date.now() - done.at < WRITE_MEMO_TTL_MS) return done.res;
    const state = this.detailOf(slug, number).pullRequest?.state;
    const pr = this.h.findPr(slug, number);
    if (state !== PullRequestState.MERGED || !pr) {
      const was = state === PullRequestState.CLOSED ? "closed" : "open";
      throw new PrDetailError("failed_precondition", `failed precondition: pull request #${String(number)} is ${was}, not merged`);
    }
    const n = this.nextNumber++;
    const res = { number: n, url: `https://github.com/${slug}/pull/${String(n)}` };
    this.reverts.set(k, { at: Date.now(), res });
    this.h.addAuthored({
      ...pr,
      number: n,
      title: `Revert "${pr.title}"`,
      author: this.h.viewer,
      url: res.url,
      state: PullRequestState.OPEN,
      headRef: `revert-${String(number)}-${pr.headRef}`,
      mergedAt: undefined,
      createdAt: timestampFromDate(new Date()),
      updatedAt: timestampFromDate(new Date()),
    });
    this.h.publishGh({ event: { case: "pullRequestDetailUpdated", value: { repoSlug: slug.toLowerCase(), number } } });
    return res;
  }

  /**
   * Merges an open pull request (repeats within gh's writeMemoTTL return the first's
   * outcome, saying when only the repeat asked for the branch), like the daemon: refused
   * when it is not open, a draft, conflicting, blocked, the method is not allowed, the
   * viewer cannot write, or expectedHeadSha is not a full SHA or not its head. A success
   * marks it merged (auto-merge off), moves it to the dashboard's recently merged and
   * announces it. The branch (origin/<head>) is deleted when asked, except a fork's, the
   * default branch and the base branch; the open pull requests based on it get the base that
   * this one was merged into first.
   */
  merge(slug: string, number: number, method: PullRequestMergeMethod, deleteBranch: boolean, expectedHeadSha = ""): MergeOut {
    this.h.count("MergePullRequest");
    fullKeyOf(slug, number);
    if (method === PullRequestMergeMethod.UNSPECIFIED) throw new PrDetailError("invalid_argument", "method is required: merge, squash, or rebase");
    if (expectedHeadSha && !isCommitSha(expectedHeadSha)) throw new PrDetailError("invalid_argument", `invalid argument: expected head ${goQuote(expectedHeadSha)} is not a full commit SHA`);
    const k = key(slug, number);
    const done = this.merges.get(k);
    if (done && Date.now() - done.at < WRITE_MEMO_TTL_MS) {
      if (deleteBranch && !done.deleteAsked) return { ...done.res, message: `${done.res.message}; branch not deleted: the first merge did not ask` };
      return done.res;
    }
    const refuse = (why: string, said?: PageErrorCode) => new PrDetailError("failed_precondition", `failed precondition: ${why}`, said);
    // The detail's mergeability (mergeRefusal), then the method.
    const refusal = (x: DetailInit): string => {
      const why = mergeRefusalOf(mergeabilityWord(x));
      if (why) return why;
      if ((x.mergeMethodsAllowed ?? []).length > 0 && !(x.mergeMethodsAllowed ?? []).includes(method)) return `The repository does not allow merging with ${methodWords[PullRequestMergeMethod[method].toLowerCase()] ?? "it"}`;
      return "";
    };
    const headDiffers = (x: DetailInit) => expectedHeadSha !== "" && expectedHeadSha.toLowerCase() !== (x.pullRequest?.headSha ?? "").toLowerCase();
    let d = this.detailOf(slug, number);
    if (!d.pullRequest) throw prNotFound(number);
    // The cached copy may be behind: only a fresh look may refuse (pr_merge.go).
    if (refusal(d) !== "" || headDiffers(d) || (deleteBranch && !d.defaultBranch)) d = this.fetchFresh(slug, number);
    const pr = d.pullRequest;
    if (!pr) throw prNotFound(number);
    const why = refusal(d);
    // Required checks may still run, or a review may come: it may pass (pr_merge.go).
    if (why) throw refuse(`pull request #${String(number)}: ${why}`, mergeabilityWord(d).blocker === "blocked" ? "unavailable" : undefined);
    const head = pr.headSha ?? "";
    if (headDiffers(d)) {
      // The client shows other commits than GitHub has: it must re-read first (invalidateFull).
      this.invalidate(slug, number);
      throw refuse(`pull request #${String(number)} has new commits since it was shown (head ${head.slice(0, 7)}, shown ${expectedHeadSha.slice(0, 7)}), so nothing was merged; look at them before you merge it`, "changed");
    }
    // GitHub's answer to the mutation: a refusal in the pull request's state lets clients re-read (invalidateFull).
    if (!d.viewerCanUpdate) throw new PrDetailError("permission_denied", "permission denied on github: Resource not accessible by integration");
    const githubRefusal = (): string => {
      if (this.failNext.delete("pr.merge")) return `pull request #${String(number)} has new commits on ${pr.headRef ?? ""} since it was shown, so nothing was merged; look at them before you merge it`;
      return "";
    };
    const refused = githubRefusal();
    if (refused) {
      this.invalidate(slug, number);
      throw refuse(refused, "changed");
    }
    const now = timestampFromDate(new Date());
    const sha = `e2e${String(number).padStart(4, "0")}${"0".repeat(33)}`;
    pr.state = PullRequestState.MERGED;
    pr.mergedAt = now;
    pr.updatedAt = now;
    pr.mergeable = Mergeable.UNSPECIFIED;
    pr.mergeStateStatus = MergeStateStatus.UNSPECIFIED;
    d.mergeCommitSha = sha;
    d.mergedBy = this.h.viewer;
    d.closedAt = now;
    d.fetchedAt = now;
    // pr_merge.go: a merged pull request has no auto-merge and cannot be reopened.
    d.autoMergeEnabled = false;
    d.autoMergeMethod = PullRequestMergeMethod.UNSPECIFIED;
    let message = `Merged #${String(number)} (${sha.slice(0, 7)})`;
    let branchDeleted = false;
    const branch = pr.headRef ?? "";
    if (deleteBranch && branch) {
      const why = keepBranch(pr, d.defaultBranch ?? "");
      if (pr.isCrossRepository) message += `; kept ${branch}: ${why}`;
      else if (why) message += `; kept origin/${branch}: ${why}`;
      else {
        const moved = this.moveStacked(slug, branch, pr, now);
        if (moved.length > 0) message += `; moved ${moved.map((n) => `#${String(n)}`).join(", ")} to ${pr.baseRef ?? ""}`;
        this.goneBranches.add(branchKey(slug, branch));
        branchDeleted = true;
        message += `; deleted origin/${branch}`;
      }
    }
    const res: MergeOut = { merged: true, sha, message, branchDeleted };
    this.merges.set(k, { at: Date.now(), res, deleteAsked: deleteBranch });
    this.h.mark(slug, number, { state: PullRequestState.MERGED, mergedAt: now, updatedAt: now }, true);
    this.h.landed?.(slug, pr.isCrossRepository ? "" : branch, pr.baseRef ?? "");
    return res;
  }

  /**
   * origin's branch is deleted without a merge (git.branch.delete --remote): the open pull
   * requests based on it get the base into first or, forced, GitHub closes them. Their numbers.
   */
  branchDeleted(slug: string, branch: string, into: string, force: boolean): number[] {
    const now = timestampFromDate(new Date());
    this.goneBranches.add(branchKey(slug, branch));
    if (!force) return this.moveStacked(slug, branch, { baseRef: into, baseSha: this.h.basedOn?.(slug, into)[0]?.baseSha ?? "" }, now);
    const numbers = this.stacked(slug, branch);
    for (const number of numbers) {
      const d = this.detailOf(slug, number);
      Object.assign(d.pullRequest ?? {}, { state: PullRequestState.CLOSED });
      d.closedAt = now;
      this.touch(d, now);
      this.h.mark(slug, number, { state: PullRequestState.CLOSED, updatedAt: now }, true);
    }
    return numbers;
  }

  private stacked(slug: string, branch: string): number[] {
    return (this.h.basedOn?.(slug, branch) ?? []).map((p) => p.number).sort((a, b) => a - b);
  }

  /** pr_stacked.go moveStacked: the open pull requests based on branch get the base of merged; their numbers. */
  private moveStacked(slug: string, branch: string, merged: { baseRef?: string; baseSha?: string }, now: Timestamp): number[] {
    const numbers = this.stacked(slug, branch);
    for (const number of numbers) {
      const d = this.detailOf(slug, number);
      const base = { baseRef: merged.baseRef ?? "", baseSha: merged.baseSha ?? "" };
      Object.assign(d.pullRequest ?? {}, base);
      this.touch(d, now);
      this.h.mark(slug, number, { ...base, updatedAt: now }, true);
    }
    return numbers;
  }

  /** pr_stacked.go missingBranch: the branch that GitHub needs to reopen d and that is gone, or "". */
  private missingBranch(d: DetailInit): string {
    const { repoSlug = "", baseRef = "", headRef = "" } = d.pullRequest ?? {};
    const [base, head] = [baseRef, headRef].map((b) => this.goneBranches.has(branchKey(repoSlug, b)));
    if (base && head) return `its base branch ${baseRef} and its own branch ${headRef} were deleted on GitHub; restore both first`;
    if (base) return `its base branch ${baseRef} was deleted on GitHub; restore that branch first`;
    return head ? `its branch ${headRef} was deleted on GitHub; restore that branch first` : "";
  }

  /**
   * Marks a draft ready for review or converts an open pull request to a draft
   * (SetPullRequestDraft, pr.draft), refused like the daemon: not open, already
   * so, no write access. A draft takes GitHub's DRAFT merge state and loses auto-merge
   * (pr_draft.go); marked ready it gets its merge state back. The fixture flips, the
   * listed rows follow, and it is announced.
   */
  setDraft(slug: string, number: number, draft: boolean): { draft: boolean; message: string } {
    this.h.count("SetPullRequestDraft");
    const d = this.detailOf(slug, number);
    const pr = d.pullRequest;
    if (!pr) throw prNotFound(number);
    const refuse = (why: string) => new PrDetailError("failed_precondition", `failed precondition: pull request #${String(number)} ${why}`);
    if (pr.state !== PullRequestState.OPEN) throw refuse(`is ${stateWord(pr.state)}, not open`);
    if (draft && pr.draft) throw refuse("is already a draft");
    if (!draft && !pr.draft) throw refuse("is already ready for review");
    if (!d.viewerCanUpdate) throw new PrDetailError("permission_denied", "permission denied on github: Resource not accessible by integration");
    const k = key(slug, number);
    let mergeStateStatus: MergeStateStatus;
    if (draft) {
      this.beforeDraft.set(k, pr.mergeStateStatus ?? MergeStateStatus.UNSPECIFIED);
      mergeStateStatus = MergeStateStatus.DRAFT;
      d.autoMergeEnabled = false;
      d.autoMergeMethod = PullRequestMergeMethod.UNSPECIFIED;
    } else {
      const was = this.beforeDraft.get(k) ?? pr.mergeStateStatus ?? MergeStateStatus.UNSPECIFIED;
      this.beforeDraft.delete(k);
      mergeStateStatus = was === MergeStateStatus.DRAFT || was === MergeStateStatus.UNSPECIFIED ? MergeStateStatus.BLOCKED : was;
    }
    pr.draft = draft;
    pr.mergeStateStatus = mergeStateStatus;
    const now = timestampFromDate(new Date());
    this.touch(d, now);
    this.h.mark(slug, number, { draft, mergeStateStatus, updatedAt: now }, true);
    return { draft, message: draft ? `Converted #${String(number)} to a draft` : `Marked #${String(number)} ready for review` };
  }

  /** pr.close's question: "Close #N “title” in owner/name without merging it? …"; "" (the static question) when the detail cannot be read. */
  closeConfirm(slug: string, number: number): string {
    let title: string;
    try {
      title = (this.get(slug, number, false).pullRequest?.title ?? "").trim();
    } catch {
      return "";
    }
    const what = title ? `#${String(number)} “${cutTitle(title)}”` : `#${String(number)}`;
    return `Close ${what} in ${slug} without merging it? It can be reopened later.`;
  }

  /**
   * pr.merge's question (commands_pr_merge.go mergeConfirm): the title, the commits and head
   * when no head pins it, the base and repository, the method, and the branch it deletes
   * (origin's; not a fork's, the default or base). "" (the static question) when the detail
   * cannot be read or has no base.
   */
  mergeConfirm(slug: string, number: number, method: string, deleteBranch: boolean, headSha: string): string {
    const words = methodWords[method];
    if (!words) return "";
    let d: DetailInit;
    try {
      d = this.get(slug, number, headSha === "");
    } catch {
      return "";
    }
    const pr = d.pullRequest;
    if (!pr?.baseRef) return "";
    let what = `#${String(number)}`;
    const title = (pr.title ?? "").trim();
    if (title) what += ` “${cutTitle(title)}”`;
    if (!headSha && pr.headSha) {
      const c = d.commitCount ?? 0;
      what += ` (${c === 1 ? "1 commit" : `${String(c)} commits`}, head ${pr.headSha.slice(0, 7)})`;
    }
    let msg = `Merge ${what} into ${pr.baseRef} in ${slug} with ${words}?`;
    const head = pr.headRef ?? "";
    if (deleteBranch && head !== "" && !pr.isCrossRepository && head !== d.defaultBranch && head !== pr.baseRef) msg += ` Branch origin/${head} is deleted afterwards.`;
    return msg;
  }

  /**
   * Closes an open pull request or reopens a closed one (SetPullRequestClosed, pr.close,
   * pr.close --closed=false), refused like the daemon: closing what is not open, reopening what is open
   * or merged, or without its base or head branch (missingBranch), and a viewer who may not
   * (closeFields). The fixture's state flips (a closed
   * one loses auto-merge, pr_close.go), the listed rows follow (a closed one leaves the
   * open lists, a reopened one comes back), and it is announced.
   */
  setClosed(slug: string, number: number, closed: boolean): { state: PullRequestState; message: string } {
    this.h.count("SetPullRequestClosed");
    const d = this.detailOf(slug, number);
    const missing = this.missingBranch(d);
    closeFields(d, this.h.viewer, missing);
    const pr = d.pullRequest;
    if (!pr) throw prNotFound(number);
    const refuse = (why: string) => new PrDetailError("failed_precondition", `failed precondition: pull request #${String(number)} ${why}`);
    if (closed && pr.state !== PullRequestState.OPEN) throw refuse(`is ${stateWord(pr.state)}, not open`);
    if (!closed && pr.state === PullRequestState.MERGED) throw refuse("is merged; a merged pull request cannot be reopened");
    if (!closed && pr.state !== PullRequestState.CLOSED) throw refuse("is already open");
    if (!closed && missing) throw refuse(`cannot be reopened: ${missing}`);
    if (!(closed ? d.viewerCanClose : d.viewerCanReopen)) {
      throw new PrDetailError("permission_denied", `permission denied on github: GitHub does not let you ${closed ? "close" : "reopen"} pull request #${String(number)} in ${slug} (it takes the author, or triage access or more)`);
    }
    const now = timestampFromDate(new Date());
    const state = closed ? PullRequestState.CLOSED : PullRequestState.OPEN;
    pr.state = state;
    d.closedAt = closed ? now : undefined;
    if (closed) {
      d.autoMergeEnabled = false;
      d.autoMergeMethod = PullRequestMergeMethod.UNSPECIFIED;
    }
    this.touch(d, now);
    this.h.mark(slug, number, { state, updatedAt: now }, true);
    return { state, message: `${closed ? "Closed" : "Reopened"} #${String(number)}` };
  }

  /**
   * Ticks or unticks a task of the description (SetPullRequestCheckbox, pr.checkbox), in any
   * state, as the daemon: a negative index is refused, then the item is checked against the
   * description (gone or reading differently: refused; already so: nothing is written), and
   * only a write meets GitHub's permission (#140 refuses). POST
   * /__mock/gh/pr-fail?command=pr.checkbox refuses the next one as edited on GitHub. A change
   * edits the fixture's body and is announced.
   */
  setCheckbox(slug: string, number: number, index: number, text: string, checked: boolean): { changed: boolean; message: string } {
    this.h.count("SetPullRequestCheckbox");
    fullKeyOf(slug, number);
    if (index < 0) throw new PrDetailError("invalid_argument", `invalid argument: task index ${String(index)}`);
    const d = this.detailOf(slug, number);
    if (!d.pullRequest) throw prNotFound(number);
    const announce = () => {
      this.h.publishGh({ event: { case: "pullRequestDetailUpdated", value: { repoSlug: slug.toLowerCase(), number } } });
    };
    const refuse = (why: string) => {
      // GitHub's description is not the client's: it must re-read (invalidateFull).
      announce();
      return new PrDetailError("failed_precondition", `failed precondition: pull request #${String(number)} ${why}, so no box was changed; look at the description again`, "changed");
    };
    if (this.failNext.delete("pr.checkbox")) throw refuse(`has a different task ${String(index + 1)} in its description now ("edited on GitHub", was "${text}")`);
    const r = setTaskLine(d.body ?? "", index, text, checked);
    if ("refusal" in r) throw refuse(r.refusal);
    if (!r.changed) {
      announce();
      return { changed: false, message: `Task ${String(index + 1)} on #${String(number)} was already ${checked ? "checked" : "unchecked"}` };
    }
    if (!d.viewerCanUpdate) throw new PrDetailError("permission_denied", "permission denied on github: Resource not accessible by integration");
    d.body = r.body;
    const now = timestampFromDate(new Date());
    this.touch(d, now);
    this.h.mark(slug, number, { updatedAt: now }, true);
    return { changed: true, message: taskMessage(number, index, checked) };
  }

  /**
   * Turns GitHub's auto-merge on with a method, or off (SetPullRequestAutoMerge,
   * pr.auto-merge), refused like the daemon: a method missing or a head that is not a full
   * SHA, not open, already so (or on with another method), a draft, the repository
   * disallowing auto-merge or the method, another head than expectedHeadSha, a clean pull
   * request (GitHub's "clean status"), no write access.
   */
  setAutoMerge(slug: string, number: number, enabled: boolean, method: PullRequestMergeMethod, expectedHeadSha = "") {
    this.h.count("SetPullRequestAutoMerge");
    fullKeyOf(slug, number);
    if (enabled && method === PullRequestMergeMethod.UNSPECIFIED) throw new PrDetailError("invalid_argument", "method is required to enable auto-merge: merge, squash, or rebase");
    if (enabled && expectedHeadSha && !isCommitSha(expectedHeadSha)) throw new PrDetailError("invalid_argument", `invalid argument: expected head ${goQuote(expectedHeadSha)} is not a full commit SHA`);
    const n = String(number);
    const refuse = (why: string, said?: PageErrorCode) => new PrDetailError("failed_precondition", `failed precondition: pull request #${n} ${why}`, said);
    const words = (m: PullRequestMergeMethod | undefined) => methodWords[PullRequestMergeMethod[m ?? PullRequestMergeMethod.MERGE].toLowerCase()] ?? "a merge commit";
    // autoMergeRefusal (pr_draft.go).
    const refusal = (x: DetailInit): string => {
      const p = x.pullRequest;
      if (p?.state !== PullRequestState.OPEN) return `is ${stateWord(p?.state)}, not open`;
      if (!enabled) return x.autoMergeEnabled ? "" : "does not have auto-merge on";
      if (x.autoMergeEnabled) return x.autoMergeMethod === method ? `already has auto-merge on with ${words(method)}` : `already has auto-merge on with ${words(x.autoMergeMethod)}; turn it off first to merge with ${words(method)}`;
      if (p.draft) return "is a draft; mark it ready for review first";
      if (!x.autoMergeAllowed) return "cannot use auto-merge: the repository does not allow it (its settings' Allow auto-merge)";
      if ((x.mergeMethodsAllowed ?? []).length > 0 && !(x.mergeMethodsAllowed ?? []).includes(method)) return `cannot be merged with ${words(method)}: the repository does not allow it`;
      return "";
    };
    const headDiffers = (x: DetailInit) => enabled && expectedHeadSha !== "" && expectedHeadSha.toLowerCase() !== (x.pullRequest?.headSha ?? "").toLowerCase();
    let d = this.detailOf(slug, number);
    if (!d.pullRequest) throw prNotFound(number);
    // freshFor: the cached copy unless it would refuse or the client saw another head; then a fresh look decides.
    if (refusal(d) !== "" || headDiffers(d)) d = this.fetchFresh(slug, number);
    const pr = d.pullRequest;
    if (!pr) throw prNotFound(number);
    const why = refusal(d);
    if (why) throw refuse(why);
    if (headDiffers(d)) {
      const head = pr.headSha ?? "";
      this.invalidate(slug, number);
      throw refuse(`has new commits since it was shown (head ${head.slice(0, 7)}, shown ${expectedHeadSha.slice(0, 7)}), so auto-merge was not turned on; look at them before you turn it on`, "changed");
    }
    // GitHub's answer to the mutation (stateWrite): a refusal in the pull request's state lets clients re-read.
    if (!d.viewerCanUpdate) throw new PrDetailError("permission_denied", "permission denied on github: Resource not accessible by integration");
    if (enabled && pr.mergeStateStatus === MergeStateStatus.CLEAN) {
      this.invalidate(slug, number);
      throw refuse(`can be merged now, so GitHub will not wait to auto-merge it (Pull request Pull request is in clean status); merge it instead`);
    }
    d.autoMergeEnabled = enabled;
    d.autoMergeMethod = enabled ? method : PullRequestMergeMethod.UNSPECIFIED;
    const now = timestampFromDate(new Date());
    this.touch(d, now);
    this.h.mark(slug, number, { updatedAt: now }, true);
    const message = enabled ? `Auto-merge on for #${n}: GitHub merges it with ${words(method)} once its requirements pass` : `Auto-merge off for #${n}`;
    return { enabled, method: d.autoMergeMethod, message };
  }

  /**
   * Submits a review as the viewer (SubmitPullRequestReview, pr.review): the body is
   * checked like the daemon's; approving or requesting changes on the viewer's own pull
   * request is refused with GitHub's message. The review joins the comments and patches
   * the detail as the daemon's patchPullRequestReview does, and it is announced. With
   * expectedHeadSha (the head the reviewer was shown) the review is of that commit, and
   * refused once the pull request is known to have another. A repeat is the same review only
   * of the same commit by the same viewer (pr_review.go reviewOp).
   */
  submitReview(slug: string, number: number, event: PullRequestReviewEvent, body: string, expectedHeadSha = "", unconfirmed = false) {
    this.h.count("SubmitPullRequestReview");
    fullKeyOf(slug, number);
    const state = reviewStates[event];
    if (state === undefined) throw new PrDetailError("invalid_argument", "event is required: approve, request changes, or comment");
    const b = normalizeBody(body, event !== PullRequestReviewEvent.APPROVE);
    if (expectedHeadSha && !isCommitSha(expectedHeadSha)) throw new PrDetailError("invalid_argument", `invalid argument: expected head ${goQuote(expectedHeadSha)} is not a full commit SHA`);
    const head = (d = this.detailOf(slug, number)) => (d.pullRequest?.headSha ?? "").toLowerCase();
    const commit = expectedHeadSha.toLowerCase() || head();
    // checkReviewHead: only a fresh look may refuse.
    const check = () => {
      if (head() === "" || head() === commit) return;
      const now = head(this.fetchFresh(slug, number));
      if (now === commit) return;
      throw new PrDetailError("failed_precondition", `failed precondition: pull request #${String(number)} has new commits since it was shown (head ${now.slice(0, 7)}, shown ${commit.slice(0, 7)}), so nothing was posted; look at them before you review it`, "changed");
    };
    const op = `review|${PullRequestReviewEvent[event]}|${this.h.viewer.toLowerCase()}|${commit}`;
    return this.once(`${key(slug, number)}|${op}|${b}`, "review", number, unconfirmed, () => this.postReview(slug, number, event, state, b, commit), check);
  }

  /**
   * The review written, as patchPullRequestReview: the viewer's reviewer entry and latest
   * review take its state, except that a COMMENTED one never replaces an APPROVED or
   * CHANGES_REQUESTED, and one of the author's own pull request makes no reviewer of them;
   * its pending request is answered; the review count rises; and the
   * decision moves with an approval or a change request (GitHub's, here worked out from
   * the reviewers). The listed rows follow.
   */
  private postReview(slug: string, number: number, event: PullRequestReviewEvent, state: PullRequestReviewState, b: string, commitSha: string) {
    const d = this.detailOf(slug, number);
    const pr = d.pullRequest;
    const refusal = ownRefusals[event];
    // Logins compare case-insensitively, as the daemon (and GitHub) do.
    const viewer = this.h.viewer.toLowerCase();
    if (refusal && (pr?.author ?? "").toLowerCase() === viewer) {
      // GitHub refused: the daemon invalidates the detail anyway (it may have changed).
      this.h.publishGh({ event: { case: "pullRequestDetailUpdated", value: { repoSlug: slug.toLowerCase(), number } } });
      throw new PrDetailError("failed_precondition", `failed precondition: ${refusal}`);
    }
    const now = timestampFromDate(new Date());
    const id = `PRR_mock_${String(number)}_${String((d.comments ?? []).length + 1)}`;
    const url = `https://github.com/${slug}/pull/${String(number)}#pullrequestreview-${id}`;
    d.comments = [...(d.comments ?? []), { id, kind: PullRequestCommentKind.REVIEW, author: this.h.viewer, authorAvatarUrl: avatar(this.h.viewer), body: b, createdAt: now, url, reviewState: state }];
    const opinionated = (s: PullRequestReviewState | undefined) => s === PullRequestReviewState.APPROVED || s === PullRequestReviewState.CHANGES_REQUESTED;
    const keeps = (s: PullRequestReviewState | undefined) => state === PullRequestReviewState.COMMENTED && opinionated(s);
    // Requested first, then the most recent review first: the viewer leads the reviewed.
    const isViewer = (r: { login?: string; isTeam?: boolean }) => !r.isTeam && (r.login ?? "").toLowerCase() === viewer;
    const mine = (d.reviewers ?? []).find(isViewer);
    const rest = (d.reviewers ?? []).filter((r) => !isViewer(r));
    const requested = rest.filter((r) => r.requested);
    const reviewed = rest.filter((r) => !r.requested);
    const entry = mine && keeps(mine.state) ? { ...mine, requested: false } : { login: this.h.viewer, state, submittedAt: now, requested: false, stale: false, avatarUrl: avatar(this.h.viewer) };
    const own = (pr?.author ?? "").toLowerCase() === viewer;
    if (!own) d.reviewers = [...requested, entry, ...reviewed];
    const cand = this.candidates.get(key(slug, number))?.find((c) => (c.login ?? "").toLowerCase() === viewer);
    if (cand) cand.isRequested = false;
    const patch: Partial<PrInit> = { updatedAt: now };
    if (pr) {
      const latest = [...(pr.latestReviews ?? [])];
      const rev = { author: this.h.viewer, state, submittedAt: now, commitSha };
      const at = latest.findIndex((r) => (r.author ?? "").toLowerCase() === viewer);
      if (own) {
        // GitHub's latestReviews leave the author out (pr_review.go reviewerOf).
      } else if (at < 0) latest.push(rev);
      else if (!keeps(latest[at]?.state)) latest[at] = rev;
      patch.latestReviews = latest.map((r) => ({ author: r.author ?? "", state: r.state ?? PullRequestReviewState.UNSPECIFIED, submittedAt: r.submittedAt as Timestamp | undefined, commitSha: r.commitSha ?? "" }));
      patch.reviewRequests = (pr.reviewRequests ?? []).filter((l) => l.includes("/") || l.toLowerCase() !== viewer);
      patch.reviewCount = (pr.reviewCount ?? 0) + 1;
      if (opinionated(state) && pr.reviewDecision !== undefined && pr.reviewDecision !== ReviewDecision.UNSPECIFIED) {
        const states = (d.reviewers ?? []).filter((r) => !r.isTeam).map((r) => r.state);
        patch.reviewDecision = states.includes(PullRequestReviewState.CHANGES_REQUESTED) ? ReviewDecision.CHANGES_REQUESTED : ReviewDecision.APPROVED;
      }
      Object.assign(pr, patch);
    }
    d.fetchedAt = now;
    this.h.mark(slug, number, patch, true);
    return { id, url, state, author: this.h.viewer, submittedAt: now, commitSha };
  }

  /** Posts an issue comment as the viewer (AddPullRequestComment, pr.comment) and announces it. */
  postComment(slug: string, number: number, body: string) {
    this.h.count("AddPullRequestComment");
    fullKeyOf(slug, number);
    const b = normalizeBody(body, true);
    return this.once(`${key(slug, number)}|comment|${b}`, "comment", number, false, () => this.appendComment(slug, number, b));
  }

  /**
   * The daemon's write memo: the same write (pull request, kind, trimmed text) within 2
   * minutes answers with the first one's result, or its error when GitHub never
   * confirmed it (unconfirmed: POST /__mock/gh/pr-fail?command=pr.review). Refusals
   * are not remembered: nothing was posted. check may refuse what is not a repeat.
   */
  private once<T>(k: string, what: string, number: number, unconfirmed: boolean, post: () => T, check?: () => void): T {
    const now = Date.now();
    const m = this.writeMemos.get(k);
    if (m && now - m.at < WRITE_MEMO_TTL_MS) {
      if (m.error) throw m.error;
      return m.result as T;
    }
    check?.();
    if (unconfirmed) {
      const until = new Date(now + WRITE_MEMO_TTL_MS).toTimeString().slice(0, 8);
      const error = new ConnectError(
        `pull request #${String(number)}: GitHub did not confirm the ${what}, and it may have been posted; check GitHub before trying again (until ${until} the same ${what} returns this error): github graphql: 502 Bad Gateway`,
        Code.Unavailable,
      );
      this.writeMemos.set(k, { at: now, error });
      throw error;
    }
    const result = post();
    this.writeMemos.set(k, { at: now, result });
    return result;
  }

  private appendComment(slug: string, number: number, b: string) {
    const d = this.detailOf(slug, number);
    const now = timestampFromDate(new Date());
    const id = `IC_mock_${String(number)}_${String((d.comments ?? []).length + 1)}`;
    const url = `https://github.com/${slug}/pull/${String(number)}#issuecomment-${id}`;
    d.comments = [...(d.comments ?? []), { id, kind: PullRequestCommentKind.ISSUE_COMMENT, author: this.h.viewer, authorAvatarUrl: avatar(this.h.viewer), body: b, createdAt: now, url }];
    this.touch(d, now);
    const commentCount = (d.pullRequest?.commentCount ?? 0) + 1;
    if (d.pullRequest) d.pullRequest.commentCount = commentCount;
    this.h.mark(slug, number, { commentCount, updatedAt: now }, true);
    return { id, url, createdAt: now };
  }

  /** The pull request moved on GitHub: updated_at, and the detail was fetched just now. */
  private touch(d: DetailInit, now: Timestamp): void {
    // In place, like merge: a summary-built detail shares the dashboards' row.
    if (d.pullRequest) d.pullRequest.updatedAt = now;
    d.fetchedAt = now;
  }

  /** A poll saw the pull request change: a new comment, announced like the daemon does (detail, then the change). */
  addComment(slug: string, number: number, body: string): boolean {
    const d = this.details.get(key(slug, number));
    if (!d) return false;
    const now = timestampFromDate(new Date());
    const id = `IC_mock_${String((d.comments ?? []).length + 1)}`;
    d.comments = [...(d.comments ?? []), { id, kind: PullRequestCommentKind.ISSUE_COMMENT, author: "teammate-kim", authorAvatarUrl: avatar("teammate-kim"), body, createdAt: now, url: `https://github.com/${slug}/pull/${String(number)}#${id}` }];
    d.fetchedAt = now;
    const commentCount = (d.pullRequest?.commentCount ?? 0) + 1;
    if (d.pullRequest) {
      d.pullRequest.commentCount = commentCount;
      d.pullRequest.updatedAt = now;
    }
    this.h.mark(slug, number, { commentCount, updatedAt: now }, true);
    return true;
  }

  /** What every list would show of it: the head of now, also while the detail is behind a push. */
  record(slug: string, number: number): Partial<PrInit> {
    const { pullRequest } = this.pullRequest(slug, number); // refuses what is not there
    const now = this.detailOf(slug, number).pullRequest as PrInit | undefined;
    return now ? this.h.told(now) : pullRequest;
  }

  /** GetPullRequest (gh.Store.PullRequest): the summary and its head's checks, from the detail. */
  pullRequest(slug: string, number: number) {
    this.h.count("GetPullRequest");
    let d: DetailInit;
    try {
      d = this.detailOf(slug, number);
    } catch (e) {
      // Store.PullRequest passes GitHub's answer on as is: a null part beside its error is a PartialError.
      if (e instanceof PrDetailError && e.message.startsWith("not found on github: ")) throw new PrDetailError(e.code, `partial result: ${e.message}`);
      throw e;
    }
    const pr: Partial<PrInit> = { ...(d.pullRequest ? this.told(slug, d.pullRequest as PrInit) : undefined), repoSlug: d.pullRequest?.repoSlug || slug.trim().toLowerCase() };
    return { pullRequest: pr, checks: withCheckIds(d.checks), fetchedAt: d.fetchedAt, lastError: "", checksTruncated: d.checksTruncated ?? false };
  }
}

/** truncateRunes at mergeTitleMax (80): cut and trimmed, with an ellipsis. */
function cutTitle(t: string): string {
  const r = Array.from(t);
  return r.length <= 80 ? t : `${r.slice(0, 79).join("").trim()}…`;
}
