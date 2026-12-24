/**
 * pr.task ask, explain and findings (internal/command/commands_prthread.go startPRThread):
 * start a thread of their own about a pull request, with its first prompt (the daemon's,
 * prprompt.go, in mock/prPrompts.ts), so it starts on that turn. The worktree rules follow
 * the daemon's pickPRWorktree; a worktree made for a same-repository head is preceded by a
 * fetch of origin/<head> in the main worktree (createPRWorktree), a git op the client sees.
 * The thread is focused unless --focus=false (focusCreated); the result JSON is the daemon's
 * PRTaskResult. POST /__mock/gh/pr-fail?command=pr.task fails the next run: findings with the
 * fork refusal, ask and explain with GitHub's 502 while reading the pull request.
 */
import { Code, ConnectError } from "@connectrpc/connect";
import type { UiContext } from "../src/gen/codefoundry/v1/command_pb";
import { CommandError } from "./errors";
import type { InvokeOut } from "./gitops";
import { askPrompt, explainPrompt, fixFindingsPrompt, prOf, sanitizeQuestion, WORST_CHECKOUT, type PrCheckout, type PromptDetail } from "./prPrompts";
import { checkoutOf, checkPrPromptSize, createPrWorktree, readPr, type PrTaskDeps, type PrTaskResult, type TaskWorktree } from "./prTask";

type Kind = "read" | "fix";

/** The kinds of pr.task that start a thread of their own. */
export const OWN_KINDS = ["ask", "explain", "findings"] as const;

/** startPRThread: the thread of one of OWN_KINDS, the arguments already checked (pr.task's verb, mock/prTask.ts). */
export function startOwnPrThread(d: PrTaskDeps, ctx: UiContext | undefined, a: Record<string, string>, own: (typeof OWN_KINDS)[number]): Promise<InvokeOut> {
  if (own === "ask") {
    const q = sanitizeQuestion(a.text ?? "");
    if (q === "") throw new CommandError("invalid", "ask needs the question as text");
    return start(d, ctx, a, "read", (det) => askPrompt(prOf(det), q));
  }
  if (own === "explain") return start(d, ctx, a, "read", (det) => explainPrompt(prOf(det)));
  return start(d, ctx, a, "fix", fixFindingsPrompt);
}

async function start(d: PrTaskDeps, ctx: UiContext | undefined, a: Record<string, string>, kind: Kind, prompt: (d: PromptDetail, co: PrCheckout) => string): Promise<InvokeOut> {
    const n = Number(a.number ?? "0");
    const slug = (a.repo ?? "").trim();
    // POST /__mock/gh/pr-fail?command=pr.task: the next run fails, codes as the daemon's: the
    // fork is a FailedPrecondition, a GitHub 502 while reading the pull request Unavailable.
    if (d.failNext.delete("pr.task")) {
      throw kind === "fix"
        ? new ConnectError(`#${String(n)} comes from a fork and no worktree of ${slug} has its head checked out: check it out (for example \`gh pr checkout ${String(n)}\` in a worktree) and pass --worktree`, Code.FailedPrecondition)
        : new ConnectError(`read #${String(n)}: github graphql: 502 Bad Gateway`, Code.Unavailable);
    }
    const detail = readPr(d, slug, n, kind === "fix");
    const pr = detail.pullRequest;
    // Checked before anything changes on disk, against the worst-case checkout.
    checkPrPromptSize(n, prompt(detail, WORST_CHECKOUT));
    const head = pr.headRef;
    const headSha = pr.headSha;
    const cross = pr.isCrossRepository;
    // checkedOutIn: a same-repository head by branch name; a fork's head by commit, or
    // by an upstream <remote>/<head> on a remote other than origin.
    const onHead = (w: TaskWorktree): boolean => {
      if (!cross) return head !== "" && !w.detached && w.branch === head;
      if (headSha && w.head.toLowerCase() === headSha.toLowerCase()) return true;
      if (!head || !w.status.upstream.endsWith(`/${head}`)) return false;
      const remote = w.status.upstream.slice(0, -head.length - 1);
      return remote !== "" && remote !== "origin";
    };
    const clones = d.projects().filter((r) => r.githubSlug !== "" && r.githubSlug.toLowerCase() === slug.toLowerCase());
    const find = (pred: (w: TaskWorktree) => boolean): { projectId: string; path: string; wt: TaskWorktree } | null => {
      for (const r of clones) {
        const w = r.worktrees.find(pred);
        if (w) return { projectId: r.id, path: w.path, wt: w };
      }
      return null;
    };
    let target: { projectId: string; path: string; wt?: TaskWorktree } | null = null;
    let created = false;
    if (a.worktree) {
      const owner = d.projects().find((r) => r.worktrees.some((w) => w.path === a.worktree));
      target = { projectId: owner?.id ?? "", path: a.worktree, wt: owner?.worktrees.find((w) => w.path === a.worktree) };
    } else {
      const first = clones[0];
      if (!first) throw new CommandError("unavailable", `no registered project is a clone of ${slug}: add one with \`code-foundry project add <folder>\`, or pass --worktree`);
      const active = ctx?.activeWorktreePath;
      if (kind !== "fix" && active) target = find((w) => w.path === active);
      if (!target) target = find(onHead);
      if (!target && kind !== "fix") {
        const main = first.worktrees.find((w) => w.isMain);
        target = { projectId: first.id, path: main?.path ?? first.path, wt: main };
      }
      if (!target) {
        if (!head) throw new CommandError("unavailable", `#${String(n)} has no head branch to check out: pass --worktree`);
        if (cross) throw new CommandError("unavailable", `#${String(n)} comes from a fork and no worktree of ${slug} has its head checked out: check it out (for example \`gh pr checkout ${String(n)}\` in a worktree) and pass --worktree`);
        // createPRWorktree: fetch origin/<head>, then the branch tracking it.
        const w = await createPrWorktree(d, first, head, headSha);
        target = { projectId: first.id, path: w.path, wt: w };
        created = true;
      }
    }
    const defaults = d.defaults();
    const t = d.startThread(target.projectId, target.path, a.model ?? defaults.model, a.effort ?? defaults.effort, prompt(detail, checkoutOf(target.wt)));
    // focusCreated: --focus (default true), never a thread another thread created.
    if (a.focus !== "false" && !t.createdBy) d.focusThread(t.id);
    const label = t.name ? `${t.name} (${t.id})` : t.id;
    const result: PrTaskResult = { threadId: t.id, sent: false, ...(target.projectId ? { projectId: target.projectId } : {}), worktreePath: target.path, ...(created ? { createdWorktree: true } : {}) };
    return { message: `Started thread ${label} for PR #${String(n)}`, resultJson: JSON.stringify(result) };
}
