/**
 * A faked daemon for component tests: the command invokes the GUI makes (what the mock's
 * `invocations()` records in e2e), the confirmations it asks for, and the GitHub and worktree
 * detail reads the Projects pages watch. Wire it in with vi.mock, spreading the fakes over the
 * real module:
 *
 *   vi.mock("@/api/command", async (orig) => ({ ...(await orig<typeof import("@/api/command")>()), ...(await import("@/test/daemonFakes")).commandFakes }));
 *
 * Nothing here imports a store or a mocked module, so the factories may import it.
 */
import { Code, ConnectError } from "@connectrpc/connect";
import type { CommandView, InvokeResultView, UiContextView } from "@/api/command";
import { confirmationRequiredError } from "@/api/commandErrors";
import type { BranchPullRequestsQuery, BranchPullRequestsView, RepoActivityView } from "@/api/gh";
import type { WorktreeDetailView } from "@/api/worktreeDetail";
import { commands as declared } from "../../mock/gen/commands-declared.json";
import { commands as listed } from "../../mock/gen/commands.json";
import renamed from "../../mock/gen/renamed.json";

/** One CommandService.Invoke the GUI made. */
export interface Invocation {
  name: string;
  args: Record<string, string>;
  context: UiContextView;
  confirmed: boolean;
}

/** What a faked command does: return a result, or throw (needsConfirm, a refusal). */
type Handler = (inv: Invocation) => InvokeResultView | Promise<InvokeResultView>;

const OK: InvokeResultView = { message: "", resultJson: "" };

export const daemon = {
  invocations: [] as Invocation[],
  handlers: new Map<string, Handler>(),
  commands: [] as CommandView[],
  /** By project id. */
  repoActivity: new Map<string, RepoActivityView>(),
  branchPullRequests: new Map<string, BranchPullRequestsView>(),
  worktreeDetail: new Map<string, WorktreeDetailView>(),
  /** While set, every worktree detail read waits for it (a read still on its way). */
  detailGate: null as Promise<void> | null,
};

/** Forgets every invocation and handler (call in beforeEach). */
export function resetDaemon(): void {
  daemon.invocations.length = 0;
  daemon.handlers.clear();
  daemon.commands = [];
  daemon.repoActivity.clear();
  daemon.branchPullRequests.clear();
  daemon.worktreeDetail.clear();
  daemon.detailGate = null;
}

/** The invocations of one command, in order. */
export function invocationsOf(name: string): Invocation[] {
  return daemon.invocations.filter((i) => i.name === name);
}

/** A plugin menu's groups, as the GUI draws them, as the items command.list gives for the menu. */
export function menuItems(groups: readonly { plugin: string; displayName: string; commands: readonly { name: string; title: string; confirm: boolean; arg: string; available: boolean; reason?: string }[] }[]): unknown[] {
  return groups.flatMap((g) =>
    g.commands.map(({ available, reason, ...c }) => ({ ...c, kind: "action", category: g.displayName, args: [], result: [], plugin: g.plugin, ...(!available && { unavailable: reason ?? "not known yet" }) })),
  );
}

/** The last invocation of a command, or undefined. */
export function lastInvocation(name: string): Invocation | undefined {
  return invocationsOf(name).at(-1);
}

/** How the daemon asks for a confirmation: FailedPrecondition with a ConfirmationRequired detail. */
export function needsConfirm(c: { command: string; title?: string; message: string; detail?: string; args?: Record<string, string>; confirmLabel?: string; tone?: string }): ConnectError {
  return confirmationRequiredError(c);
}

/** A command that asks once (the daemon's confirm: the question, or the question and the text under it), then runs `after` once confirmed. */
export function confirmFirst(command: string, asked: string | readonly [question: string, detail: string], after: Handler = () => OK): void {
  const [message, detail] = typeof asked === "string" ? [asked, ""] : asked;
  daemon.handlers.set(command, (inv) => {
    if (!inv.confirmed) throw needsConfirm({ command, message, detail });
    return after(inv);
  });
}

/** A refusal the daemon answers with (the message shows in place or as a toast). */
export function refuse(message: string, code = Code.FailedPrecondition): ConnectError {
  return new ConnectError(message, code);
}

const declaredArgs = new Map(Object.entries(declared).map(([name, c]) => [name, "args" in c ? Object.keys(c.args) : []]));
/** What each built-in command takes; the arguments only the app's window gives are in the declared ones. */
const taken = new Map(listed.map((c) => [c.name, new Set([...(c.args ?? []).map((a) => a.name), ...(declaredArgs.get(c.name) ?? [])])]));
const whyGone = new Map(Object.entries(renamed));

/**
 * An argument a built-in command does not take is refused, as the daemon refuses it, and the call
 * is not recorded: a test that expects it then fails, rather than agreeing with an old name.
 */
function refuseUnknownArgs(name: string, args: Record<string, string>): void {
  const takes = taken.get(name);
  if (!takes) return;
  for (const arg of Object.keys(args)) {
    if (!takes.has(arg)) throw refuse(whyGone.get(`${name} --${arg}`) ?? `${name}: unknown argument "${arg}"`, Code.InvalidArgument);
  }
}

export const commandFakes = {
  invokeCommand: async (name: string, ctx: UiContextView, args: Record<string, string>, _conn?: unknown, opts: { confirmed?: boolean } = {}): Promise<InvokeResultView> => {
    refuseUnknownArgs(name, args);
    const inv: Invocation = { name, args: { ...args }, context: ctx, confirmed: opts.confirmed ?? false };
    daemon.invocations.push(inv);
    const h = daemon.handlers.get(name);
    return h ? await h(inv) : OK;
  },
  listCommands: (): Promise<CommandView[]> => Promise.resolve(daemon.commands),
};

const notFound = (what: string) => Promise.reject(new ConnectError(`${what} not faked`, Code.NotFound));

export const ghFakes = {
  getRepoActivity: (projectId: string): Promise<RepoActivityView> => Promise.resolve(daemon.repoActivity.get(projectId) ?? { repoSlug: "", defaultBranch: null }),
  getBranchPullRequests: (repoSlug: string, branch: string): Promise<BranchPullRequestsView> =>
    Promise.resolve(daemon.branchPullRequests.get(`${repoSlug.toLowerCase()}\u0000${branch}`) ?? { pullRequests: [], fetchedAtMs: null, lastError: "" }),
  getBranchesPullRequests: (branches: readonly BranchPullRequestsQuery[]): Promise<BranchPullRequestsView[]> =>
    Promise.resolve(
      branches.map((b) => daemon.branchPullRequests.get(`${b.repoSlug.toLowerCase()}\u0000${b.headRef}`) ?? { pullRequests: [], fetchedAtMs: null, lastError: "" }),
    ),
  getViewer: () => notFound("viewer"),
};

export const detailFakes = {
  getWorktreeDetail: async (projectId: string, path: string): Promise<WorktreeDetailView> => {
    await daemon.detailGate;
    const d = daemon.worktreeDetail.get(`${projectId}\u0000${path}`);
    return d ?? notFound("worktree detail");
  },
};
