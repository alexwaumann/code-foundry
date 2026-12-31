/**
 * pr.task (internal/command/commands_prtask.go): the pull request panel's "have the
 * thread handle it" actions. ask, explain and findings start a thread of their own
 * (mock/prThreads.ts). With thread the other kinds go into that thread as a message
 * (thread.send's path: a user message, then a short reply) and nothing is focused;
 * without, a thread starts on the pull request's head branch, its worktree reused or
 * created, after cloning the repository as a project when none is a clone of it
 * (into ~/.code-foundry/projects/<owner>/<name>, as ProjectService.Clone). The result
 * JSON is the daemon's PRTaskResult. The prompt is the daemon's (prtaskprompt.go, in
 * mock/prPrompts.ts); a worktree made for the head is preceded by a fetch of
 * origin/<head> in the main worktree, a git op the client sees (createPRWorktree).
 *
 * With thread, a link the thread has through a thread it created (a child copy: `via`)
 * is forwarded as the daemon does: the task goes to the owner (via hop by hop, a gone hop
 * or a cycle sends to the thread itself), the thread gets a "Sent to <owner>: <task>
 * (#N)" note, and the result names it (viaThreadId). The thread is subscribed, one-shot,
 * to the owner settling from the task, before the send (unarmed: it waits for the send's
 * turn); when it cannot be, the note and the result say why it will not be woken. POST
 * /__mock/link-pr?…&up=1 copies a link up the creator chain with via. A project whose
 * origin names the repository on a host that is not github.com refuses a clone
 * (unrecognisedClone).
 *
 * Without thread or new the task goes where pr.get's work says for the caller (mock/prWork.ts):
 * the thread that asks (the window's selection, a thread's agent's --context-thread) when it
 * links the pull request, never an agent's own, the review thread for a review, else a new
 * thread. A review that a thread already has of this head is sent nowhere: the result names
 * it (opened).
 *
 * review links the pull request to the thread the task reaches (new, --thread, or
 * the forward's owner) as a review of its head (commands_prtask_review.go): a thread that
 * reviewed an earlier head gets the re-review scoped to the change since. With --clone=false (the
 * bell's Review in new thread, commands_prtask_noclone.go) a repository no project is a clone
 * of gets a thread with no project, in the home directory, rather than a clone.
 *
 * POST /__mock/gh/pr-fail?command=pr.task fails the next run with the daemon's fork
 * refusal; POST /__mock/gh/pr-delay?ms=… delays it too.
 */
import { create, type MessageInitShape } from "@bufbuild/protobuf";
import { Code, ConnectError } from "@connectrpc/connect";
import { PullRequestDetailSchema, type PullRequest } from "../src/gen/codefoundry/v1/gh_pb";
import type { RemovedThread } from "../src/gen/codefoundry/v1/thread_lifecycle_pb";
import { removedWaitResult } from "./areas/lifecycleWords";
import { originPathOf } from "./areas/projectRules";
import { verb, type CommandEntry } from "./command";
import { CommandError } from "./errors";
import { PROJECTS, cloneExists } from "./clone";
import { afterClick, callerThread, given, givenArg } from "./invoke";
import { appDialog } from "./appDialogs";
import { CallOrigin, type UiContext } from "../src/gen/codefoundry/v1/command_pb";
import { COMMIT_SHA, PR_TASK_PROMPTS, WORST_CHECKOUT, type PrCheckout, type PromptDetail } from "./prPrompts";
import { OWN_KINDS, startOwnPrThread } from "./prThreads";
import { routeOf } from "./prWork";
import type { Work } from "../src/pagelib/operations";

/** pr.task's kinds, as the daemon's PRTaskKinds. */
export const PR_TASK_KINDS = ["ask", "explain", "review", "findings", "checks", "changes", "conversations", "conflicts", "behind"] as const;

/** The kinds that can go into a thread that is there. */
type SentKind = Exclude<(typeof PR_TASK_KINDS)[number], (typeof OWN_KINDS)[number]>;

/** The task in a few words, for a forward's note (the daemon's prTask.title). */
const TITLES: Readonly<Record<SentKind, string>> = {
  review: "Review it (read-only)",
  checks: "Fix the failing checks",
  changes: "Address the requested changes",
  conversations: "Address the unresolved conversations",
  conflicts: "Resolve the conflicts",
  behind: "Bring the branch up to date",
};

/** pr.task's args that only a new thread uses (the daemon's prTaskNewThreadArgs): given, the task starts one. */
const NEW_THREAD_ARGS = ["new", "worktree", "model", "effort", "focus", "clone"] as const;

/** The worktree shape pr.task reads (world.ts's MockWorktree). */
export interface TaskWorktree {
  path: string;
  branch: string;
  head: string;
  isMain: boolean;
  detached?: boolean;
  status: { upstream: string; behind: number; dirty: boolean };
}

/** prCheckoutOf: what a prompt says of the worktree a thread starts in. */
export function checkoutOf(w: TaskWorktree | undefined): PrCheckout {
  return { behind: w?.status.behind ?? 0, dirty: w?.status.dirty ?? false };
}

/** The project shape pr.task reads (world.ts's MockProject). */
interface TaskProject {
  id: string;
  path: string;
  name: string;
  githubSlug: string;
  /** origin's URL (Project.origin_path is read from it). */
  origin?: string;
  worktrees: TaskWorktree[];
}

/** The pull request detail pr.task reads (its pull_request always set, naming its repository). */
type TaskDetail = PromptDetail & { pullRequest: PullRequest };

/** What pr.task needs from the world. */
export interface PrTaskDeps {
  /** The pull request's detail (GetPullRequestDetail; refreshed for the tasks that push). */
  pullRequest(slug: string, n: number, refresh: boolean): MessageInitShape<typeof PullRequestDetailSchema> | undefined;
  /** git.fetch of origin/<branch> in a main worktree, waited for (a failed op throws gitOpResult's error). */
  fetch(mainPath: string, branch: string): Promise<void>;
  /** A thread removed in the last day (its tombstone), for thread.send's removed answer. */
  removed(id: string): RemovedThread | undefined;
  projects(): TaskProject[];
  /** Registers a clone (world.addClone). */
  addClone(owner: string, name: string, path: string): TaskProject;
  /** Creates the head branch's worktree in project, tracking origin/<head>. */
  addWorktree(project: TaskProject, branch: string, head: string): TaskWorktree;
  thread(id: string): { id: string; name: string; linkedPullRequests: readonly TaskLink[] } | undefined;
  /** pr.get's work for slug#n (canon GitHub's name, head its head) for the thread that asks and the agent's own (self). */
  work(slug: string, canon: string, n: number, head: string, asker: string, self: string): Work;
  /** thread.pr.link with review: links ref ("owner/name#N") to thread id as a review of headSha. */
  linkReview(id: string, ref: string, headSha: string): void;
  /** A note in the thread's conversation (no turn). */
  addNote(id: string, text: string): void;
  /** The home directory: where a thread with no project runs. */
  home(): string;
  /** Starts a thread with prompt as its first message (no focus). */
  startThread(projectId: string, path: string, model: string, effort: string, prompt: string): { id: string; name: string; createdBy: string };
  /** thread.send's path, from thread by ("" for the user); the message item's ordinal. */
  send(id: string, text: string, by: string): number;
  /** A forward's wake (SubscribeThreadParams with BeforeSend): the subscription made ("" when one existed), or why there is none. */
  forwardWake(subscriber: string, target: string, note: string): { made: string } | { refused: string };
  /** Unsubscribe by id. */
  dropWake(id: string): void;
  /** sendNext: what the caller does next about message ordinal of thread id. */
  sendNext(caller: string, id: string, ordinal: number): string;
  focusThread(id: string): void;
  defaults(): { model: string; effort: string };
  /** POST /__mock/gh/pr-fail and pr-delay. */
  failNext: Set<string>;
  delayMs(): number;
}

/** The daemon's MaxPRPromptBytes. */
const MAX_PR_PROMPT_BYTES = 200 << 10;

/** checkPRPromptSize: a prompt over MaxPRPromptBytes is refused (InvalidArgument). */
export function checkPrPromptSize(n: number, prompt: string): void {
  const size = new TextEncoder().encode(prompt).length;
  if (size <= MAX_PR_PROMPT_BYTES) return;
  throw new ConnectError(`the prompt for #${String(n)} would be ${String((size + 1023) >> 10)} KiB, over the ${String(MAX_PR_PROMPT_BYTES >> 10)} KiB a thread can start with`, Code.InvalidArgument);
}

/** wrapStep: a step's failure keeps its code, its message prefixed with the step. */
export function wrapStep(step: string, err: unknown): ConnectError {
  const ce = ConnectError.from(err);
  return new ConnectError(`${step}: ${ce.rawMessage}`, ce.code, undefined, ce.details.flatMap((x) => ("desc" in x ? [x] : [])));
}

/** readPR: a failed read keeps its code under "read #N"; no pull request is NotFound; the pull request names its repository. */
export function readPr(d: PrTaskDeps, slug: string, n: number, refresh: boolean): TaskDetail {
  let init: MessageInitShape<typeof PullRequestDetailSchema> | undefined;
  try {
    init = d.pullRequest(slug, n, refresh);
  } catch (err) {
    throw wrapStep(`read #${String(n)}`, err);
  }
  const detail = init ? create(PullRequestDetailSchema, init) : undefined;
  const pr = detail?.pullRequest;
  if (!detail || !pr) throw new ConnectError(`pull request ${slug}#${String(n)} was not returned`, Code.NotFound);
  if (pr.repoSlug === "") pr.repoSlug = slug;
  return Object.assign(detail, { pullRequest: pr });
}

/**
 * createPRWorktree: fetch origin/<head> in the clone's main worktree, then the worktree
 * for the head from origin/<head>; a failed fetch is the step "fetch origin/<head>".
 */
export async function createPrWorktree(d: PrTaskDeps, project: TaskProject, head: string, headSha: string): Promise<TaskWorktree> {
  const main = project.worktrees.find((w) => w.isMain)?.path ?? project.path;
  try {
    await d.fetch(main, head);
  } catch (err) {
    throw wrapStep(`fetch origin/${head}`, err);
  }
  try {
    return d.addWorktree(project, head, headSha || "c0ffee00");
  } catch (err) {
    throw wrapStep(`create a worktree for ${head}`, err);
  }
}

/** originNames: origin's URL path is <owner>/<repo> or ends in /<owner>/<repo>, case aside, with or without .git. */
function originNames(origin: string, slug: string): boolean {
  const o = origin.toLowerCase().replace(/^\/+|\/+$/g, "").replace(/\.git$/, "");
  const s = slug.trim().toLowerCase();
  if (o === "" || s.split("/").length !== 2) return false;
  return o === s || o.endsWith(`/${s}`);
}

/**
 * unrecognisedClone: a project whose origin path names one of slugs though its GitHub slug
 * does not (an SSH host alias, another host) is most likely a clone: refused rather than
 * cloned again.
 */
function unrecognisedClone(projects: readonly TaskProject[], slugs: readonly string[]): void {
  for (const p of projects) {
    const origin = originPathOf(p.origin ?? "");
    for (const slug of slugs) {
      if (!originNames(origin, slug)) continue;
      throw new ConnectError(
        `project ${p.name || p.path} looks like a clone of ${slug} (its origin is …/${origin.replace(/^\/+/, "")}) but its origin is not a github.com URL, so it is not used and no second clone is made: ` +
          `pass --worktree with one of its worktrees, or point its origin at github.com (\`git remote set-url origin git@github.com:${slug}.git\`)`,
        Code.FailedPrecondition,
      );
    }
  }
}

/** A thread's link as pr.task's forward reads it: via is the direct child a copy came through. */
export interface TaskLink {
  slug: string;
  number: number;
  via?: string;
  review?: { headSha: string };
}

/** reviewedSince: the head t last reviewed slug#n at, when known and not the head now (both commit ids); "" otherwise. */
export function reviewedSince(t: { linkedPullRequests: readonly TaskLink[] }, slugs: readonly string[], n: number, head: string): string {
  const want = new Set(slugs.filter(Boolean).map((x) => x.toLowerCase()));
  if (!COMMIT_SHA.test(head)) return "";
  const old = t.linkedPullRequests.find((l) => l.number === n && l.review && want.has(l.slug.toLowerCase()))?.review?.headSha ?? "";
  return COMMIT_SHA.test(old) && old.toLowerCase() !== head.toLowerCase() ? old : "";
}

/**
 * The daemon's thread.LinkOwner: the thread whose own link start's link to slug#n is,
 * following child copies' via hop by hop; start itself when its link is its own, it has
 * none, or the chain breaks (a hop gone or without the link, a cycle, more than 8 hops).
 */
export function linkOwner(start: string, slugs: readonly string[], n: number, links: (id: string) => readonly TaskLink[] | undefined): string {
  const want = new Set(slugs.filter(Boolean).map((x) => x.toLowerCase()));
  const seen = new Set([start]);
  for (let cur = start, hops = 0; ; hops++) {
    const l = links(cur)?.find((x) => x.number === n && want.has(x.slug.toLowerCase()));
    if (!l) return start;
    if (!l.via) return cur;
    if (seen.has(l.via) || hops >= 8) return start;
    seen.add(l.via);
    cur = l.via;
  }
}

/** The daemon's PRTaskResult (protojson-style names). */
export interface PrTaskResult {
  threadId: string;
  viaThreadId?: string;
  sent: boolean;
  ordinal?: number;
  projectId?: string;
  worktreePath?: string;
  createdWorktree?: boolean;
  cloned?: boolean;
  reviewHeadSha?: string;
  reviewLinkError?: string;
  reviewedSince?: string;
  /** A review routed to a thread that has this head already: nothing was sent. */
  opened?: boolean;
}

const label = (t: { id: string; name: string }): string => (t.name ? `${t.name} (${t.id})` : t.id);

const forkRefusal = (n: number, slug: string): ConnectError =>
  new ConnectError(
    `#${String(n)} comes from a fork and no worktree of ${slug} has its head checked out: check it out (for example \`gh pr checkout ${String(n)}\` in a worktree) and pass --worktree`,
    Code.FailedPrecondition,
  );

/** The daemon's refusal of a push task without a head branch (pickPRWorktree). */
const noHeadRefusal = (n: number): ConnectError => new ConnectError(`#${String(n)} has no head branch to check out: pass --worktree`, Code.FailedPrecondition);

/** pr.task's dialog, for ask alone: its question (Guarded: a page asks). */
appDialog("pr.task", {
  view: "pr.task",
  name: "the dialog of the pull request's question",
  shows: "thread.list",
  guarded: true,
  params: (_w, c, a) => {
    for (const name of ["thread", "text", ...NEW_THREAD_ARGS]) {
      if (givenArg(c, name)) throw new CommandError("invalid", `argument "${name}": the dialog of the pull request's question does not ask for ${name}: give it without ask`);
    }
    if (a.kind !== "ask") throw new CommandError("invalid", `argument "kind": with ask, pr.task asks for the question of ask alone; give the other kinds without ask: into thread, a new thread with new, or neither for where pr.get's work says`);
    const n = Number(a.number ?? "0");
    if (!(n > 0)) throw new CommandError("invalid", "number must be a positive pull request number");
    if ((a.repo ?? "").trim() === "") throw new CommandError("invalid", "repo is required");
    const p: Record<string, string> = { repo: (a.repo ?? "").trim(), number: String(n), kind: a.kind };
    if (c.activeThreadId) p.thread = c.activeThreadId;
    return p;
  },
});

/**
 * A page's call (commands_prtask_page.go): only the one that the user's click started, a thread by
 * its whole id, and no focus: the page stays and says where the task went. It clones nothing.
 */
function pageCall(ctx: UiContext | undefined, args: Record<string, string>): Record<string, string> {
  if (!afterClick(ctx)) throw new CommandError("unavailable", "pr.task from a page takes the user's click: a plugin's backend does not call it", true, { why: "gesture" });
  const id = args.thread ?? "";
  if (given(ctx, "thread", args) && (id.length < 3 || !id.startsWith("s-") || /[ ,\t\r\n]/.test(id))) throw new CommandError("invalid", `argument "thread": expected a thread's whole id`);
  return { ...args, focus: "false" };
}

export function prTaskCommand(d: PrTaskDeps): CommandEntry {
  return verb("pr.task", {
    run: async (ctx, raw) => {
      const fromPage = ctx?.origin === CallOrigin.PAGE || ctx?.origin === CallOrigin.PLUGIN;
      const args = fromPage ? pageCall(ctx, raw) : raw;
      if (d.delayMs() > 0) await new Promise((r) => setTimeout(r, d.delayMs()));
      const slug = (args.repo ?? "").trim();
      const n = Number(args.number);
      const asked = args.kind as (typeof PR_TASK_KINDS)[number];
      // checkPullRequestArgs: the number first, then the slug (the kind is the registry's enum check).
      if (!Number.isInteger(n) || n <= 0) throw new CommandError("invalid", "number must be a positive pull request number");
      if (!slug) throw new CommandError("invalid", "repo is required");
      if (given(ctx, "text", args) && asked !== "ask") throw new CommandError("invalid", "text is the question of ask");
      const own = OWN_KINDS.find((k) => k === asked);
      if (own) {
        const extra = (["thread", "clone"] as const).find((a) => given(ctx, a, args));
        if (extra) throw new CommandError("invalid", `${own} starts a thread of its own, so it takes no ${extra}: to ask a thread that is there, thread.send`);
        return startOwnPrThread(d, ctx, args, own);
      }
      const kind = asked as SentKind;
      // Args only a new thread uses are refused with thread before anything is read
      // (Args.Given: the declaration's focus default does not count).
      let threadId = args.thread ?? "";
      // --new=false is no new thread: the rule chooses.
      const fresh = args.new === "true" || NEW_THREAD_ARGS.some((a) => a !== "new" && given(ctx, a, args));
      if (threadId) {
        const extra = NEW_THREAD_ARGS.find((a) => given(ctx, a, args));
        if (extra) throw new CommandError("invalid", `${extra} is for a new thread; with thread the task goes into that thread as it is`);
      }
      const push = kind !== "review";
      // checkPRTaskNoClone: a push task needs a checkout.
      if (args.clone === "false" && push) throw new CommandError("invalid", "--clone=false is for review: the other tasks push, which needs a checkout");
      if (d.failNext.delete("pr.task")) throw forkRefusal(n, slug);
      const detail = readPr(d, slug, n, push);
      const pr = detail.pullRequest;
      const head = pr.headRef;
      const cross = pr.isCrossRepository;
      // GitHub's current name for the repository; clones match it too.
      const canon = pr.repoSlug || slug;
      // prTaskBy: from a thread's CLI, the message is that thread's.
      const by = ctx?.activeView ? "" : callerThread(ctx);
      const taskPrompt = PR_TASK_PROMPTS[kind] ?? (() => "");
      // markReview: a review links the pull request to the thread it reached as a
      // review of the head; a failed link is a line and a field, never a failure.
      const markReview = (id: string, label: string, result: PrTaskResult, message: string, since: string): { message: string; resultJson: string } => {
        if (kind !== "review") return { message, resultJson: JSON.stringify(result) };
        const ref = `${canon}#${String(n)}`;
        const out: PrTaskResult = { ...result, ...(since ? { reviewedSince: since } : {}) };
        try {
          d.linkReview(id, ref, pr.headSha);
          if (pr.headSha) out.reviewHeadSha = pr.headSha;
          return { message, resultJson: JSON.stringify(out) };
        } catch (err) {
          const why = err instanceof Error ? err.message : String(err);
          out.reviewLinkError = why;
          return { message: `${message}\ncould not link ${ref} to thread ${label} as a review: ${why}`, resultJson: JSON.stringify(out) };
        }
      };

      // Neither --thread nor --new: where pr.get's work says for this caller.
      if (!threadId && !fresh) {
        const goes = routeOf(d.work(slug, canon, n, pr.headSha, ctx?.activeThreadId ?? "", callerThread(ctx)), kind === "review").goes;
        const t = goes.threadId ? d.thread(goes.threadId) : undefined;
        if (t && goes.opens) {
          const at = pr.headSha ? `this head (${pr.headSha.slice(0, 7)})` : "this head";
          const result: PrTaskResult = { threadId: t.id, sent: false, opened: true };
          return { message: `Already reviewed at ${at} in ${label(t)}: nothing was sent`, resultJson: JSON.stringify(result) };
        }
        if (t) threadId = t.id;
      }

      // --thread: a follow-up message, no focus; forwarded to the link's owner.
      if (threadId) {
        checkPrPromptSize(n, taskPrompt(detail, { followUp: true }));
        const t = d.thread(threadId);
        if (!t) {
          // A removed thread answers as thread.send does (exit 1).
          const r = d.removed(threadId);
          // Nothing was sent, so there is no PRTaskResult.
          if (r) return { ...removedWaitResult(r, ""), resultJson: "" };
          throw new ConnectError(`find thread ${threadId}: thread not found: ${threadId}`, Code.NotFound);
        }
        const ownerId = linkOwner(t.id, [slug, canon], n, (id) => d.thread(id)?.linkedPullRequests);
        const owner = ownerId === t.id ? undefined : d.thread(ownerId);
        const to = owner ?? t;
        const since = kind === "review" ? reviewedSince(to, [slug, canon], n, pr.headSha) : "";
        const forwarded = { followUp: true, forwardedFrom: label(t), forwardedByUser: Boolean(ctx?.activeView), reviewedSince: since };
        // The prompt that promises the wake is the longer one: it bounds both.
        if (owner) checkPrPromptSize(n, taskPrompt(detail, forwarded));
        // forwardPRTask: the sender subscribed to the owner settling from the task, before the send.
        let noWake = "";
        let made = "";
        if (owner) {
          const w = d.forwardWake(t.id, owner.id, `pr.task forwarded from you: ${TITLES[kind]} on ${canon}#${String(n)}`);
          if ("refused" in w) noWake = w.refused;
          else made = w.made;
        }
        let ordinal: number;
        try {
          ordinal = d.send(to.id, taskPrompt(detail, owner ? { ...forwarded, forwardedNoWake: noWake !== "" } : { followUp: true, reviewedSince: since }), by);
        } catch (err) {
          if (made) d.dropWake(made);
          throw err;
        }
        if (owner && !noWake && ordinal <= 0) {
          if (made) d.dropWake(made);
          noWake = "the send did not say which message to wait for";
        }
        if (owner) d.addNote(t.id, `Sent to ${label(owner)}: ${TITLES[kind]} (#${String(n)})${noWake ? `; it will not wake this thread: ${noWake}` : ""}`);
        const result: PrTaskResult = { threadId: to.id, ...(owner ? { viaThreadId: t.id } : {}), sent: true, ...(ordinal > 0 ? { ordinal } : {}) };
        const next = ordinal > 0 ? ` (#${String(ordinal)}); ${d.sendNext(callerThread(ctx), to.id, ordinal)}` : "";
        const why = noWake ? `; ${label(t)} will not be woken: ${noWake}` : "";
        return markReview(to.id, label(to), result, `Sent to ${label(to)}${owner ? ` for ${label(t)}` : ""}${next}${why}`, since);
      }

      // A new thread on the head (checkedOutIn: a same-repository head by branch name, a
      // fork's by commit or by an upstream on a remote other than origin).
      const onHead = (w: TaskWorktree): boolean => {
        if (!cross) return head !== "" && !w.detached && w.branch === head;
        if (pr.headSha && w.head.toLowerCase() === pr.headSha.toLowerCase()) return true;
        if (!head || !w.status.upstream.endsWith(`/${head}`)) return false;
        const remote = w.status.upstream.slice(0, -head.length - 1);
        return remote !== "" && remote !== "origin";
      };
      // The worst-case checkout bounds the prompt, whatever the worktree turns out to be.
      for (const offHead of [false, true]) checkPrPromptSize(n, taskPrompt(detail, { checkout: WORST_CHECKOUT, offHead }));
      const all = d.projects();
      const worktreeAt = (path: string): TaskWorktree | undefined => {
        for (const p of all) {
          const w = p.worktrees.find((x) => x.path === path);
          if (w) return w;
        }
        return undefined;
      };
      const defaults = d.defaults();
      // An explicit worktree is used as is (the daemon resolves its project); a review
      // there reads off the head unless the worktree is known to be on it.
      if (args.worktree) {
        const owner = all.find((p) => p.worktrees.some((w) => w.path === args.worktree));
        const wt = worktreeAt(args.worktree);
        const offHead = wt === undefined || !onHead(wt);
        const t = d.startThread(owner?.id ?? "", args.worktree, args.model ?? defaults.model, args.effort ?? defaults.effort, taskPrompt(detail, { checkout: checkoutOf(wt), offHead }));
        if (args.focus !== "false" && !t.createdBy) d.focusThread(t.id);
        // As the daemon's PRTaskResult, empty and false fields are left out.
        const result: PrTaskResult = { threadId: t.id, sent: false, ...(owner ? { projectId: owner.id } : {}), worktreePath: args.worktree };
        return markReview(t.id, label(t), result, `Started thread ${label(t)} for PR #${String(n)}`, "");
      }
      // Clones match the argument or GitHub's current name (a renamed repository).
      const clonesOf = (s: string) => all.filter((p) => p.githubSlug !== "" && p.githubSlug.toLowerCase() === s.toLowerCase());
      let clones = clonesOf(slug).length > 0 ? clonesOf(slug) : clonesOf(canon);
      let cloned = false;
      let match = clonesOf(slug).length > 0 ? slug : canon;
      let clonedAt = "";
      if (clones.length === 0 && fromPage && push) {
        // pagePRTaskNoClone: a task that pushes needs a checkout that only the user's Add Project makes.
        throw new CommandError("unavailable", `no project is a clone of ${canon}, and a page clones nothing: add it as a project first (project.add with ask, from github, repo ${canon}), then hand #${String(n)} over again`, true);
      }
      if (clones.length === 0 && (args.clone === "false" || fromPage)) {
        // startPRTaskNoProject: no clone, no project; read through gh.
        const prompt = taskPrompt(detail, { noCheckout: true });
        checkPrPromptSize(n, prompt);
        const t = d.startThread("", d.home(), args.model ?? defaults.model, args.effort ?? defaults.effort, prompt);
        if (args.focus !== "false" && !t.createdBy) d.focusThread(t.id);
        return markReview(t.id, label(t), { threadId: t.id, sent: false }, `Started thread ${label(t)} for PR #${String(n)} with no project (no project is a clone of ${slug})`, "");
      }
      if (clones.length === 0) {
        // A project whose origin names the repository on another host is most likely a clone.
        unrecognisedClone(all, [slug, canon]);
        // Refused before cloning when a fresh clone could not place it either.
        if (push && head === "") throw noHeadRefusal(n);
        if (push && cross) {
          throw new ConnectError(
            `#${String(n)} comes from a fork and ${canon} is not a project yet: clone it (\`code-foundry project add --repo ${canon}\`), check out the head in a worktree there (\`gh pr checkout ${String(n)}\`), and pass --worktree`,
            Code.FailedPrecondition,
          );
        }
        const [owner = "", name = ""] = canon.split("/");
        const path = `${PROJECTS}/${owner}/${name}`;
        if (cloneExists(path) || all.some((p) => p.path.toLowerCase() === path.toLowerCase())) {
          throw new ConnectError(`clone ${canon}: ${path} already exists`, Code.AlreadyExists);
        }
        const p = d.addClone(owner, name, path);
        clones = [p];
        cloned = true;
        match = p.githubSlug || canon;
        clonedAt = p.path || "the projects folder";
      }
      // A step that fails after a clone says the clone stays a project: a retry finds it.
      const afterClone = (err: unknown): unknown => (cloned ? wrapStep(`cloned ${match} into ${clonedAt}, which stays a project`, err) : err);
      let target: { projectId: string; path: string; wt?: TaskWorktree; offHead?: boolean } | null = null;
      for (const p of clones) {
        const w = p.worktrees.find(onHead);
        if (w) {
          target = { projectId: p.id, path: w.path, wt: w };
          break;
        }
      }
      const first = clones[0];
      let createdWorktree = false;
      if (!target && first) {
        const main = first.worktrees.find((w) => w.isMain);
        if (!push && (head === "" || cross)) {
          target = { projectId: first.id, path: main?.path ?? first.path, wt: main, offHead: true };
        } else if (head === "") {
          throw afterClone(noHeadRefusal(n));
        } else if (cross) {
          throw afterClone(forkRefusal(n, match));
        } else {
          try {
            const w = await createPrWorktree(d, first, head, pr.headSha);
            target = { projectId: first.id, path: w.path, wt: w };
          } catch (err) {
            throw afterClone(err);
          }
          createdWorktree = true;
        }
      }
      if (!target) throw new CommandError("unavailable", `no registered project is a clone of ${slug}`);
      const t = d.startThread(target.projectId, target.path, args.model ?? defaults.model, args.effort ?? defaults.effort, taskPrompt(detail, { checkout: checkoutOf(target.wt), offHead: target.offHead ?? false }));
      if (args.focus !== "false" && !t.createdBy) d.focusThread(t.id);
      const result: PrTaskResult = { threadId: t.id, sent: false, projectId: target.projectId, worktreePath: target.path, ...(createdWorktree ? { createdWorktree } : {}), ...(cloned ? { cloned } : {}) };
      const started = `started thread ${label(t)} for PR #${String(n)}`;
      return markReview(t.id, label(t), result, cloned ? `Cloned ${match} and ${started}` : `S${started.slice(1)}`, "");
    },
  });
}
