/**
 * The mock's operations (internal/store/gitops and internal/store/desktop, recorded in one
 * journal, internal/store/operation): fake Git operations, one at a time per worktree like
 * the real ones, and app launches, which wait for no Git operation; publishing queued (only when it waits),
 * started and finished GitOpsEvents that the mock's EventService carries. The commands
 * that submit them are in mock/areas/projectGitOps.ts. Test control:
 * POST /__mock/gitops/fail?command=git.push makes that kind's next op finish FAILED.
 */
import { clone, create, type MessageInitShape } from "@bufbuild/protobuf";
import { timestampFromDate } from "@bufbuild/protobuf/wkt";
import { GitOpKind, GitOpSchema, GitOpState, type GitOp, type GitOpsEventSchema } from "../src/gen/codefoundry/v1/gitops_pb";

export type GitOpsEventInit = MessageInitShape<typeof GitOpsEventSchema>;
export interface InvokeOut {
  message: string;
  resultJson: string;
  /** InvokeCommandResponse.warnings (thread.new's collision hints). */
  warnings?: string[];
  /** InvokeCommandResponse.layout_revision: the layout's with the command's change. */
  layoutRevision?: bigint;
  /** InvokeCommandResponse.layout_tab: the tab of that change, for a command whose JSON is not the layout's. */
  layoutTab?: string;
  /** InvokeCommandResponse.exit_code, when not 0. */
  exitCode?: number;
  /** InvokeCommandResponse.undo_json: how the change can be taken back (mock/undos.ts). */
  undoJson?: string;
}

/** What linking pr.create's pull request to the calling thread did ("threadLink" in its JSON). */
export interface ThreadLinkOut {
  line: string;
  link: { threadId: string; linked: boolean; repo?: string; number?: number; url: string; error?: string };
}

/** What an op did: its summary, its output, and a URL (a pull request, a page). */
export interface Outcome {
  summary: string;
  output: string;
  url?: string;
}

/** Where an op runs (the store's target): the path asked for, and the worktree's project and branch when it is in one. */
export interface OpTarget {
  path: string;
  projectId: string;
  branch: string;
}

/** How long an op runs. */
const OP_MS = 900;

/** file.apps in the mock: the editor apps "installed". */
export const EDITOR_APPS = [
  { name: "VS Code", bundleId: "com.microsoft.VSCode", path: "/Applications/Visual Studio Code.app" },
  { name: "Zed", bundleId: "dev.zed.Zed", path: "/Applications/Zed.app" },
  { name: "Xcode", bundleId: "com.apple.dt.Xcode", path: "/Applications/Xcode.app" },
];

/** The kind each command's op is, for the fail control (POST /__mock/gitops/fail?command=…). */
export const OP_KIND_OF: Readonly<Record<string, GitOpKind>> = {
  "git.fetch": GitOpKind.FETCH,
  "git.pull": GitOpKind.PULL,
  "git.push": GitOpKind.PUSH,
  "pr.create": GitOpKind.PR_CREATE,
  "pr.open": GitOpKind.PR_OPEN,
  "file.open-in": GitOpKind.OPEN_EDITOR,
  "file.open-in --app com.apple.finder": GitOpKind.REVEAL,
  "url.open": GitOpKind.OPEN_URL,
};

/** The kinds that only open another app (the desktop store's). */
const LAUNCHES: ReadonlySet<GitOpKind> = new Set([GitOpKind.OPEN_EDITOR, GitOpKind.REVEAL, GitOpKind.OPEN_URL]);

export class MockGitOps {
  /** Finished ops newest first, after active ones (like the real snapshot). */
  private active: GitOp[] = [];
  private finished: GitOp[] = [];
  /** The last finished Git op of each worktree, newest first (the snapshot's Last). */
  private last: GitOp[] = [];
  private lanes = new Map<string, Promise<unknown>>();
  private seq = 0;
  /** An id is unique across restarts (internal/store/operation journal.go). */
  private readonly run = Math.random().toString(16).slice(2, 10);
  /** Kinds whose next op fails (the fail control). */
  readonly failNext = new Set<GitOpKind>();

  constructor(private readonly publish: (e: GitOpsEventInit) => void) {}

  reset(): void {
    this.active = [];
    this.finished = [];
    this.last = [];
    this.lanes.clear();
    this.failNext.clear();
  }

  snapshot(): GitOpsEventInit {
    return { event: { case: "snapshot", value: { ops: [...this.active, ...this.finished] } } };
  }

  /** The Git ops without the launches: those that run or wait, the last of each worktree, and the recent ones. */
  git(): { active: GitOp[]; last: GitOp[]; recent: GitOp[] } {
    const git = (ops: GitOp[]) => ops.filter((o) => !LAUNCHES.has(o.kind));
    return { active: git(this.active), last: this.last, recent: git(this.finished) };
  }

  /**
   * The executor's submit: the op is recorded queued, runs after its lane is free,
   * and resolves finished (SUCCEEDED with `work`'s outcome, or FAILED with `failure`'s when
   * the fail control asked for this kind).
   */
  submit(kind: GitOpKind, title: string, t: OpTarget, work: () => Outcome, failure: () => Outcome): Promise<GitOp> {
    const now = new Date();
    const op = create(GitOpSchema, {
      id: `op-${this.run}-${String(++this.seq)}`,
      kind,
      state: GitOpState.QUEUED,
      title,
      worktreePath: t.path,
      projectId: t.projectId,
      branch: t.branch,
      queuedAt: timestampFromDate(now),
    });
    const fail = this.failNext.delete(kind);
    // Launches take turns per folder, apart from its Git operations; a URL, which has none, with nothing.
    const key = LAUNCHES.has(kind) ? `launch:${t.path || op.id}` : t.path;
    const prev = this.lanes.get(key);
    this.active.push(op);
    if (prev) this.publish({ event: { case: "queued", value: clone(GitOpSchema, op) } });
    const job = (prev ?? Promise.resolve())
      .catch(() => undefined)
      .then(async () => {
        const started = new Date();
        op.state = GitOpState.RUNNING;
        op.startedAt = timestampFromDate(started);
        this.publish({ event: { case: "started", value: clone(GitOpSchema, op) } });
        await new Promise((r) => setTimeout(r, OP_MS));
        const out = fail ? failure() : work();
        const end = new Date();
        Object.assign(op, {
          state: fail ? GitOpState.FAILED : GitOpState.SUCCEEDED,
          summary: out.summary,
          output: out.output,
          url: out.url ?? "",
          finishedAt: timestampFromDate(end),
          durationMs: BigInt(end.getTime() - started.getTime()),
        });
        this.active = this.active.filter((o) => o !== op);
        this.finished = [op, ...this.finished].slice(0, 20);
        if (!LAUNCHES.has(kind)) this.last = [op, ...this.last.filter((o) => o.worktreePath !== op.worktreePath)].slice(0, 100);
        this.publish({ event: { case: "finished", value: clone(GitOpSchema, op) } });
        return clone(GitOpSchema, op);
      });
    this.lanes.set(key, job);
    void job
      .catch(() => undefined)
      .finally(() => {
        if (this.lanes.get(key) === job) this.lanes.delete(key);
      });
    return job;
  }
}
