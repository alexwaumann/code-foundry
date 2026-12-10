/**
 * pr.task (internal/command/commands_prtask.go): the pull request panel's "have the
 * thread handle it" actions. With thread the task goes into that thread as a message
 * (thread.send's path: a user message, then a short reply) and nothing is focused;
 * without, a thread starts on the pull request's head branch, its worktree reused or
 * created, after cloning the repository as a project when none is a clone of it
 * (into ~/.code-foundry/projects/<owner>/<name>, as ProjectService.Clone). The result
 * JSON is the daemon's PRTaskResult. The prompt is a one-line stand-in for the daemon's
 * (prtaskprompt.go); the mock's threads never read it.
 *
 * With thread, a link the thread has through a thread it created (a child copy: `via`)
 * is forwarded as the daemon does (docs/notes/pr-task-forward.md): the task goes to the
 * owner (via hop by hop, a gone hop or a cycle sends to the thread itself), the thread
 * gets a "Sent to <owner>: <task> (#N)" note, and the result names it (viaThreadId). The
 * thread is subscribed, one-shot, to the owner settling from the task, before the send
 * (unarmed: it waits for the send's turn); when it cannot be, the note and the result say
 * why it will not be woken. POST /__mock/link-pr?…&up=1 copies a link up
 * the creator chain with via. A project whose origin is not a github.com URL is never
 * refused as a clone (unrecognisedClone): the mock's projects carry no origin path.
 *
 * Kept apart from world.ts's pr.ask/pr.explain/pr.fix.findings so a change to those does
 * not touch this. POST /__mock/gh/pr-fail?command=pr.task fails the next run with the
 * daemon's fork refusal; POST /__mock/gh/pr-delay?ms=… delays it too.
 */
import { Code, ConnectError } from "@connectrpc/connect";
import { verb, type CommandEntry } from "./command";
import { CommandError } from "./errors";
import { PROJECTS, cloneExists } from "./clone";
import { callerThread, given } from "./invoke";

/** pr.task's kinds, as the daemon's PRTaskKinds. */
export const PR_TASK_KINDS = ["checks", "review", "conversations", "conflicts", "behind", "review-request"] as const;

/** The task in a few words, for a forward's note (the daemon's prTask.title). */
const TITLES: Readonly<Record<(typeof PR_TASK_KINDS)[number], string>> = {
  checks: "Fix the failing checks",
  review: "Address the requested changes",
  conversations: "Address the unresolved conversations",
  conflicts: "Resolve the conflicts",
  behind: "Bring the branch up to date",
  "review-request": "Review it (read-only)",
};

/** The stand-in prompt's lead per kind (the daemon's prTaskHeader leads). */
const LEADS: Readonly<Record<(typeof PR_TASK_KINDS)[number], string>> = {
  checks: "Fix the failing checks on",
  review: "Address the requested changes on",
  conversations: "Address the unresolved review conversations on",
  conflicts: "Resolve the merge conflicts on",
  behind: "Bring the branch up to date with its base on",
  "review-request": "Review",
};

/** pr.task's args that only a new thread uses (the daemon's prTaskNewThreadArgs). */
const NEW_THREAD_ARGS = ["worktree", "model", "effort", "focus"] as const;

/** The worktree shape pr.task reads (world.ts's MockWorktree). */
export interface TaskWorktree {
  path: string;
  branch: string;
  head: string;
  isMain: boolean;
  status: { upstream: string };
}

/** The project shape pr.task reads (world.ts's MockProject). */
interface TaskProject {
  id: string;
  path: string;
  githubSlug: string;
  worktrees: TaskWorktree[];
}

/** The pull request fields pr.task reads. */
interface TaskPullRequest {
  /** GitHub's current name for the repository. */
  repoSlug?: string;
  title?: string;
  url?: string;
  baseRef?: string;
  headRef?: string;
  headSha?: string;
  isCrossRepository?: boolean;
}

/** What pr.task needs from the world. */
export interface PrTaskDeps {
  /** The pull request (GetPullRequestDetail; refreshed for the tasks that push). */
  pullRequest(slug: string, n: number, refresh: boolean): TaskPullRequest | undefined;
  projects(): TaskProject[];
  /** Registers a clone (world.addClone). */
  addClone(owner: string, name: string, path: string): TaskProject;
  /** Creates the head branch's worktree in project, tracking origin/<head>. */
  addWorktree(project: TaskProject, branch: string, head: string): TaskWorktree;
  thread(id: string): { id: string; name: string; linkedPullRequests: readonly TaskLink[] } | undefined;
  /** A note in the thread's conversation (no turn). */
  addNote(id: string, text: string): void;
  /** Starts a thread with prompt as its first message (no focus). */
  startThread(projectId: string, path: string, model: string, effort: string, prompt: string): { id: string; name: string; createdBy: string };
  /** thread.send's path, from thread by ("" for the user); the message item's ordinal. */
  send(id: string, text: string, by: string): number;
  /** A forward's wake (SubscribeThreadRequest with before_send): the subscription made ("" when one existed), or why there is none. */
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

/** What pr.ask, pr.explain and pr.fix.findings (mock/prThreads.ts) need besides: the Thread's protojson. */
export interface PrThreadDeps extends PrTaskDeps {
  threadJson(id: string): unknown;
}

/** The daemon's MaxPRPromptBytes. */
const MAX_PR_PROMPT_BYTES = 200 << 10;

/** checkPRPromptSize: a prompt over MaxPRPromptBytes is refused (InvalidArgument). */
export function checkPrPromptSize(n: number, prompt: string): void {
  const size = new TextEncoder().encode(prompt).length;
  if (size <= MAX_PR_PROMPT_BYTES) return;
  throw new ConnectError(`the prompt for #${String(n)} would be ${String((size + 1023) >> 10)} KiB, over the ${String(MAX_PR_PROMPT_BYTES >> 10)} KiB a thread can start with`, Code.InvalidArgument);
}

/** readPR: a failed read keeps its code under "read #N"; no pull request is NotFound. */
export function readPr(d: PrTaskDeps, slug: string, n: number, refresh: boolean): TaskPullRequest {
  let pr: TaskPullRequest | undefined;
  try {
    pr = d.pullRequest(slug, n, refresh);
  } catch (err) {
    const ce = ConnectError.from(err);
    throw new ConnectError(`read #${String(n)}: ${ce.rawMessage}`, ce.code);
  }
  if (!pr) throw new ConnectError(`pull request ${slug}#${String(n)} was not returned`, Code.NotFound);
  return pr;
}

/** A thread's link as pr.task's forward reads it: via is the direct child a copy came through. */
export interface TaskLink {
  slug: string;
  number: number;
  via?: string;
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
}

const label = (t: { id: string; name: string }): string => (t.name ? `${t.name} (${t.id})` : t.id);

const forkRefusal = (n: number, slug: string): ConnectError =>
  new ConnectError(
    `#${String(n)} comes from a fork and no worktree of ${slug} has its head checked out: check it out (for example \`gh pr checkout ${String(n)}\` in a worktree) and pass --worktree`,
    Code.FailedPrecondition,
  );

/** The daemon's refusal of a push task without a head branch (pickPRWorktree). */
const noHeadRefusal = (n: number): ConnectError => new ConnectError(`#${String(n)} has no head branch to check out: pass --worktree`, Code.FailedPrecondition);

export function prTaskCommand(d: PrTaskDeps): CommandEntry {
  return verb("pr.task", {
    run: async (ctx, args) => {
      if (d.delayMs() > 0) await new Promise((r) => setTimeout(r, d.delayMs()));
      const slug = (args["repo-slug"] ?? "").trim();
      const n = Number(args.number);
      const kind = args.kind as (typeof PR_TASK_KINDS)[number];
      // checkPullRequestArgs: the number first, then the slug (the kind is the registry's enum check).
      if (!Number.isInteger(n) || n <= 0) throw new CommandError("invalid", "number must be a positive pull request number");
      if (!slug) throw new CommandError("invalid", "repo-slug is required");
      // Args only a new thread uses are refused with thread before anything is read
      // (Args.Given: the declaration's focus default does not count).
      const threadId = args.thread ?? "";
      if (threadId) {
        const extra = NEW_THREAD_ARGS.find((a) => given(ctx, a, args));
        if (extra) throw new CommandError("invalid", `${extra} is for a new thread; with thread the task goes into that thread as it is`);
      }
      if (d.failNext.delete("pr.task")) throw forkRefusal(n, slug);
      const push = kind !== "review-request";
      const pr = readPr(d, slug, n, push);
      const head = pr.headRef ?? "";
      const cross = pr.isCrossRepository ?? false;
      // GitHub's current name for the repository; clones match it too.
      const canon = pr.repoSlug || slug;
      // prTaskBy: from a thread's CLI, the message is that thread's.
      const by = ctx?.activeView ? "" : callerThread(ctx);
      const prompt = (followUp: boolean, from = "", noWake = false): string => {
        const lead = followUp ? `Follow-up task: ${LEADS[kind].charAt(0).toLowerCase()}${LEADS[kind].slice(1)}` : LEADS[kind];
        // forwardedLine.
        const who = ctx?.activeView ? "The user sent this task" : "This task was sent";
        const forwarded = from ? ` ${who} from thread \`${from}\`, which has this PR through you${noWake ? "." : "; it is woken with your last message when you finish."}` : "";
        return `${lead} PR \`${canon}#${String(n)}\` (branch \`${head}\`).${forwarded}`;
      };

      // --thread: a follow-up message, no focus; forwarded to the link's owner.
      if (threadId) {
        checkPrPromptSize(n, prompt(true));
        const t = d.thread(threadId);
        if (!t) throw new ConnectError(`find thread ${threadId}: thread not found: ${threadId}`, Code.NotFound);
        const ownerId = linkOwner(t.id, [slug, canon], n, (id) => d.thread(id)?.linkedPullRequests);
        const owner = ownerId === t.id ? undefined : d.thread(ownerId);
        const to = owner ?? t;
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
          ordinal = d.send(to.id, prompt(true, owner ? label(t) : "", noWake !== ""), by);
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
        return { message: `Sent to ${label(to)}${owner ? ` for ${label(t)}` : ""}${next}${why}`, resultJson: JSON.stringify(result) };
      }

      // A new thread on the head (checkedOutIn: a same-repository head by branch name, a
      // fork's by commit or by an upstream on a remote other than origin).
      const onHead = (w: TaskWorktree): boolean => {
        if (!cross) return head !== "" && w.branch === head;
        if (pr.headSha && w.head.toLowerCase() === pr.headSha.toLowerCase()) return true;
        if (!head || !w.status.upstream.endsWith(`/${head}`)) return false;
        const remote = w.status.upstream.slice(0, -head.length - 1);
        return remote !== "" && remote !== "origin";
      };
      checkPrPromptSize(n, prompt(false));
      // An explicit worktree is used as is (the daemon resolves its project).
      if (args.worktree) {
        const owner = d.projects().find((p) => p.worktrees.some((w) => w.path === args.worktree));
        const defaults = d.defaults();
        const t = d.startThread(owner?.id ?? "", args.worktree, args.model ?? defaults.model, args.effort ?? defaults.effort, prompt(false));
        if (args.focus !== "false" && !t.createdBy) d.focusThread(t.id);
        // As the daemon's PRTaskResult, empty and false fields are left out.
        const result: PrTaskResult = { threadId: t.id, sent: false, ...(owner ? { projectId: owner.id } : {}), worktreePath: args.worktree };
        return { message: `Started thread ${label(t)} for PR #${String(n)}`, resultJson: JSON.stringify(result) };
      }
      // Clones match the argument or GitHub's current name (a renamed repository).
      const clonesOf = (s: string) => d.projects().filter((p) => p.githubSlug !== "" && p.githubSlug.toLowerCase() === s.toLowerCase());
      let clones = clonesOf(slug).length > 0 ? clonesOf(slug) : clonesOf(canon);
      let cloned = false;
      if (clones.length === 0) {
        // Refused before cloning when a fresh clone could not place it either.
        if (push && head === "") throw noHeadRefusal(n);
        if (push && cross) {
          throw new ConnectError(
            `#${String(n)} comes from a fork and ${canon} is not a project yet: clone it (\`code-foundry project clone ${canon}\`), check out the head in a worktree there (\`gh pr checkout ${String(n)}\`), and pass --worktree`,
            Code.FailedPrecondition,
          );
        }
        const [owner = "", name = ""] = canon.split("/");
        const path = `${PROJECTS}/${owner}/${name}`;
        if (cloneExists(path) || d.projects().some((p) => p.path.toLowerCase() === path.toLowerCase())) {
          throw new ConnectError(`clone ${canon}: ${path} already exists`, Code.AlreadyExists);
        }
        clones = [d.addClone(owner, name, path)];
        cloned = true;
      }
      let target: { projectId: string; path: string } | null = null;
      for (const p of clones) {
        const w = p.worktrees.find(onHead);
        if (w) {
          target = { projectId: p.id, path: w.path };
          break;
        }
      }
      const first = clones[0];
      let createdWorktree = false;
      if (!target && first) {
        if (head !== "" && !cross) {
          target = { projectId: first.id, path: d.addWorktree(first, head, pr.headSha ?? "c0ffee00").path };
          createdWorktree = true;
        } else if (push) {
          throw head === "" ? noHeadRefusal(n) : forkRefusal(n, first.githubSlug);
        } else {
          target = { projectId: first.id, path: first.worktrees.find((w) => w.isMain)?.path ?? first.path };
        }
      }
      if (!target) throw new CommandError("unavailable", `no registered project is a clone of ${slug}`);
      const defaults = d.defaults();
      const t = d.startThread(target.projectId, target.path, args.model ?? defaults.model, args.effort ?? defaults.effort, prompt(false));
      if (args.focus !== "false" && !t.createdBy) d.focusThread(t.id);
      const result: PrTaskResult = { threadId: t.id, sent: false, projectId: target.projectId, worktreePath: target.path, ...(createdWorktree ? { createdWorktree } : {}), ...(cloned ? { cloned } : {}) };
      const started = `started thread ${label(t)} for PR #${String(n)}`;
      return { message: cloned ? `Cloned ${canon} and ${started}` : `S${started.slice(1)}`, resultJson: JSON.stringify(result) };
    },
  });
}
