/**
 * Thread.setup for the mock (docs/notes/instant-threads-3-gui.md): POST
 * /__mock/thread/setup?id=…&state=… puts a thread where the daemon's setup would have it.
 * Each state is a script: the steps, relative to now, and what the row reads then. Adding
 * one is adding an entry to SETUP_SCRIPTS; World.scriptSetup applies it.
 *
 * The composer's side (docs/notes/instant-threads-4-composer.md): POST
 * /__mock/thread-setup?state=… makes the next thread.new with background-setup stop in that
 * state, and thread.setup.retry, .cancel and .discard (World's next to scriptSetup) move a
 * thread on as the daemon would. thread.send holds a message while a setup has not finished.
 * A setup with no state scripted ends before the thread is seen, as a fast one does.
 */
import type { MessageInitShape } from "@bufbuild/protobuf";
import { timestampFromDate } from "@bufbuild/protobuf/wkt";
import { ThreadSetupPhase, ThreadSetupStepKind, ThreadSetupStepStatus, ThreadState, ThreadStatus, type ThreadSetupSchema, type ThreadSetupStepSchema } from "../src/gen/codefoundry/v1/thread_lifecycle_pb";
import { CommandError } from "./errors";

type SetupInit = MessageInitShape<typeof ThreadSetupSchema>;
type StepInit = MessageInitShape<typeof ThreadSetupStepSchema>;

/** The branch the scripts name. */
export const SETUP_BRANCH = "cf/fix-stale-pr-badge";
/** Git's text of the failed scripts. */
export const SETUP_GIT_ERROR = "fatal: cannot lock ref 'refs/heads/cf/fix-stale-pr-badge': 'refs/heads/cf' exists; cannot create 'refs/heads/cf/fix-stale-pr-badge'";
/** The first message of a thread put in a setup. */
export const SETUP_PROMPT = "The PR badge in the sidebar stays green after a force-push. Fix it and keep the fingerprint check-count based.";

const { NAME, FETCH, WORKTREE, START } = ThreadSetupStepKind;
const { PENDING, RUNNING, DONE, WARNING, FAILED } = ThreadSetupStepStatus;

/** A message a setup holds, as thread.send and thread.new take it (DiscardThreadSetupResponse's first and queued). */
export interface SetupMessage {
  text: string;
  attachments: string[];
  composerText: string;
}

/** What a setup keeps to undo a send: the composer's snapshot and the messages, on the mock's thread. */
export interface SetupHold {
  draftJson: string;
  first: SetupMessage | null;
  queued: SetupMessage[];
}

/** A step as a script writes it: started and ended are ms before now, unset when it has not. */
type ScriptStep = Omit<StepInit, "startedAt" | "endedAt" | "refAt"> & { started?: number; ended?: number; refAgo?: number };

interface SetupScript {
  phase: ThreadSetupPhase;
  /** Ms before now the setup started, and ended. */
  started: number;
  ended?: number;
  steps: ScriptStep[];
  error?: string;
  /** Whether a worktree landed: the thread has its cwd again (a setup done, or failed after placing). */
  placed?: boolean;
}

const cf = { projectId: "repo-cf", projectName: "code-foundry" };
const gp = { projectId: "repo-gp", projectName: "ghostty-playground" };
const dot = { projectId: "repo-dot", projectName: "dotfiles" };
const REF = "origin/main";

const named = { kind: NAME, branch: SETUP_BRANCH, status: DONE, started: 3000, ended: 1800 };
const allDone: ScriptStep[] = [
  { kind: NAME, branch: SETUP_BRANCH, status: DONE, started: 6800, ended: 5600 },
  { kind: FETCH, ...cf, ref: REF, status: DONE, started: 6800, ended: 3400 },
  { kind: WORKTREE, ...cf, branch: SETUP_BRANCH, ref: REF, status: DONE, started: 3400, ended: 1000 },
  { kind: START, status: DONE, started: 1000, ended: 0 },
];

export const SETUP_SCRIPTS: Readonly<Record<string, SetupScript>> = {
  // The name done, the fetch running: A-loading.
  running: {
    phase: ThreadSetupPhase.RUNNING,
    started: 3000,
    steps: [named, { kind: FETCH, ...cf, ref: REF, status: RUNNING, started: 3000 }, { kind: WORKTREE, ...cf, status: PENDING }, { kind: START, status: PENDING }],
  },
  // Just started: nothing shows until a step has run 300ms.
  fresh: {
    phase: ThreadSetupPhase.RUNNING,
    started: 0,
    steps: [{ kind: NAME, status: RUNNING, started: 0 }, { kind: FETCH, ...cf, ref: REF, status: RUNNING, started: 0 }, { kind: WORKTREE, ...cf, status: PENDING }, { kind: START, status: PENDING }],
  },
  // The fetch could not reach origin; the setup goes on: A-warn.
  warn: {
    phase: ThreadSetupPhase.RUNNING,
    started: 21_000,
    steps: [
      { kind: NAME, branch: SETUP_BRANCH, status: DONE, started: 21_000, ended: 19_800 },
      { kind: FETCH, ...cf, ref: REF, status: WARNING, started: 21_000, ended: 1000, warning: "Could not reach origin", error: "fatal: unable to access origin", refAgo: 2 * 3_600_000 + 60_000 },
      { kind: WORKTREE, ...cf, branch: SETUP_BRANCH, status: RUNNING, started: 1000 },
      { kind: START, status: PENDING },
    ],
  },
  // Three projects, each on its own step: A-multi.
  multi: {
    phase: ThreadSetupPhase.RUNNING,
    started: 4000,
    steps: [
      { kind: NAME, branch: SETUP_BRANCH, status: DONE, started: 4000, ended: 2800 },
      { kind: FETCH, ...gp, ref: REF, status: DONE, started: 4000, ended: 2800 },
      { kind: FETCH, ...cf, ref: REF, status: DONE, started: 4000, ended: 1000 },
      { kind: FETCH, ...dot, ref: REF, status: RUNNING, started: 4000 },
      { kind: WORKTREE, ...gp, branch: SETUP_BRANCH, ref: REF, status: DONE, started: 2800, ended: 1900 },
      { kind: WORKTREE, ...cf, branch: SETUP_BRANCH, status: RUNNING, started: 1000 },
      { kind: WORKTREE, ...dot, branch: SETUP_BRANCH, status: PENDING },
      { kind: START, status: PENDING },
    ],
  },
  // The worktree step failed: A-failed.
  failed: {
    phase: ThreadSetupPhase.FAILED,
    started: 5000,
    ended: 0,
    error: SETUP_GIT_ERROR,
    steps: [
      { kind: NAME, branch: SETUP_BRANCH, status: DONE, started: 5000, ended: 3800 },
      { kind: FETCH, ...cf, ref: REF, status: DONE, started: 3800, ended: 400 },
      { kind: WORKTREE, ...cf, branch: SETUP_BRANCH, status: FAILED, started: 300, ended: 0, error: SETUP_GIT_ERROR },
      { kind: START, status: PENDING },
    ],
  },
  // The user stopped it after 4s: A-cancelled. What was under way is pending again.
  cancelled: {
    phase: ThreadSetupPhase.CANCELLED,
    started: 4000,
    ended: 0,
    steps: [{ ...named, started: 4000, ended: 2800 }, { kind: FETCH, ...cf, ref: REF, status: PENDING }, { kind: WORKTREE, ...cf, status: PENDING }, { kind: START, status: PENDING }],
  },
  // Spawn's commit: Claude runs in the worktree. A-done.
  done: { phase: ThreadSetupPhase.DONE, started: 6800, ended: 0, steps: allDone, placed: true },
  // Done with a stale base: the fold line keeps saying so.
  "done-warn": {
    phase: ThreadSetupPhase.DONE,
    started: 6800,
    ended: 0,
    placed: true,
    steps: allDone.map((st) =>
      st.kind === FETCH ? { ...st, status: WARNING, warning: "Could not reach origin", error: "fatal: unable to access origin", refAgo: 2 * 3_600_000 + 60_000 } : st,
    ),
  },
};

/** A script as Thread.setup, its times taken from `now`. */
export function setupMessage(script: SetupScript, now: Date): SetupInit {
  const at = (field: string, ago: number | undefined) => (ago === undefined ? {} : { [field]: timestampFromDate(new Date(now.getTime() - ago)) });
  return {
    phase: script.phase,
    ...at("startedAt", script.started),
    ...at("endedAt", script.ended),
    error: script.error ?? "",
    background: true,
    steps: script.steps.map(({ started, ended, refAgo, ...st }) => ({ ...st, ...at("startedAt", started), ...at("endedAt", ended), ...at("refAt", refAgo) }) as StepInit),
  };
}

/** A step of a setup that ran, as setupDone takes it: what it did and when. */
export interface RanStep {
  kind: ThreadSetupStepKind;
  projectId?: string;
  projectName?: string;
  ref?: string;
  branch?: string;
  existing?: boolean;
  startedAt: Date;
  endedAt: Date;
}

/**
 * Thread.setup of a thread whose setup ended with Claude started (spawn's commit,
 * internal/store/thread/setup.go done): every Create records one, a thread that only starts
 * Claude with just its start step. A fork, a resident thread and the seeded fixtures (made
 * before setups were recorded) have none.
 */
export function setupDone(startedAt: Date, endedAt: Date, steps: readonly RanStep[], background: boolean): SetupInit {
  return {
    phase: ThreadSetupPhase.DONE,
    startedAt: timestampFromDate(startedAt),
    endedAt: timestampFromDate(endedAt),
    error: "",
    background,
    steps: [...steps, { kind: START, startedAt: steps.at(-1)?.endedAt ?? startedAt, endedAt }].map(({ startedAt: s, endedAt: e, ...st }) => ({ ...st, status: DONE, startedAt: timestampFromDate(s), endedAt: timestampFromDate(e) })),
  };
}

/** A setup and a step as the mock builds them: plain inits, never messages. */
type PlainSetup = Exclude<SetupInit, { $typeName: string }>;
type PlainStep = Exclude<StepInit, { $typeName: string }>;

/** A step Create plans (setup_run.go setupSteps): pending until the run reaches it. */
export type PlannedStep = Pick<PlainStep, "kind" | "projectId" | "projectName" | "ref" | "branch">;

/** Thread.setup as Create commits it (beginSetup): running, every planned step pending, the start step last. */
export function setupPlanned(startedAt: Date, plan: readonly PlannedStep[], background: boolean): SetupInit {
  return { phase: ThreadSetupPhase.RUNNING, startedAt: timestampFromDate(startedAt), error: "", background, steps: [...plan, { kind: START }].map((st) => ({ ...st, status: PENDING })) };
}

/** What the tracker does to a step: begin (a pending one runs), end (one that never ran took no time), drop. */
export type StepEdit = { do: "begin" } | { do: "end"; status: ThreadSetupStepStatus; fields?: Partial<PlainStep> } | { do: "drop" };

/** setup with the steps of kind (for project id) edited as Setup.edit does: a copy, each step its own. */
export function setupStep(setup: SetupInit, kind: ThreadSetupStepKind, projectId: string, edit: StepEdit): SetupInit {
  const now = timestampFromDate(new Date());
  const mine = (st: PlainStep) => st.kind === kind && (st.projectId ?? "") === projectId;
  const plain = setup as PlainSetup;
  const steps = ((plain.steps ?? []) as PlainStep[]).filter((st) => !(edit.do === "drop" && mine(st))).map((st): PlainStep => {
    if (!mine(st)) return { ...st };
    if (edit.do === "drop") return { ...st };
    if (edit.do === "begin") return st.status === PENDING ? { ...st, status: RUNNING, startedAt: now } : { ...st };
    return { ...st, ...edit.fields, status: edit.status, startedAt: st.startedAt ?? now, endedAt: now };
  });
  return { ...plain, steps };
}

/** setup with every worktree step on branch (Setup.name's other half). */
export function setupOnBranch(setup: SetupInit, branch: string): SetupInit {
  const plain = setup as PlainSetup;
  return { ...plain, steps: ((plain.steps ?? []) as PlainStep[]).map((st) => (st.kind === WORKTREE ? { ...st, branch } : { ...st })) };
}

/** Spawn's commit (Setup.done): the start step and the setup end now. */
export function setupEnded(setup: SetupInit): SetupInit {
  return { ...(setupStep(setup, START, "", { do: "end", status: DONE }) as PlainSetup), phase: ThreadSetupPhase.DONE, endedAt: timestampFromDate(new Date()) };
}

/**
 * Setup.failed: each running step fails with why, else the first pending one, so the list
 * shows where it stopped. ended false: only the step fails (setupTracker.worktreeFailed), as
 * a waited setup's does before its thread goes.
 */
export function setupFailed(setup: SetupInit, why: string, ended = true): SetupInit {
  const now = timestampFromDate(new Date());
  const plain = setup as PlainSetup;
  const steps = ((plain.steps ?? []) as PlainStep[]).map((st): PlainStep => (st.status === RUNNING ? { ...st, error: why, status: FAILED, startedAt: st.startedAt ?? now, endedAt: now } : { ...st }));
  const first = steps.some((st) => st.status === FAILED) ? undefined : steps.find((st) => st.status === PENDING);
  if (first) Object.assign(first, { error: why, status: FAILED, startedAt: now, endedAt: now });
  return ended ? { ...plain, steps, phase: ThreadSetupPhase.FAILED, endedAt: now, error: why } : { ...plain, steps };
}

/** SetupStep.reset: pending again, with what the plan said and nothing of the run. */
function resetStep(st: PlainStep): PlainStep {
  return { kind: st.kind, projectId: st.projectId, projectName: st.projectName, ref: st.ref, branch: st.branch, status: PENDING };
}

/** Setup.cancelled: the steps under way (or failed) go back to pending; it ends with no error. */
export function setupCancelled(setup: SetupInit): SetupInit {
  const plain = setup as PlainSetup;
  const steps = ((plain.steps ?? []) as PlainStep[]).map((st) => (st.status === RUNNING || st.status === FAILED ? resetStep(st) : { ...st }));
  return { ...plain, steps, phase: ThreadSetupPhase.CANCELLED, endedAt: timestampFromDate(new Date()), error: "" };
}

/** Setup.retried: running again from now, in the background; after a failure it goes on at the failed step, after a cancel from the start. */
export function setupRetried(setup: SetupInit): SetupInit {
  const plain = setup as PlainSetup;
  const fromStart = plain.phase === ThreadSetupPhase.CANCELLED;
  const steps = ((plain.steps ?? []) as PlainStep[]).map((st) => (fromStart || st.status === FAILED || st.status === RUNNING ? resetStep(st) : { ...st }));
  return { ...plain, steps, phase: ThreadSetupPhase.RUNNING, startedAt: timestampFromDate(new Date()), endedAt: undefined, error: "", background: true };
}

/** The script of a state; POST /__mock/thread/setup's refusal otherwise. */
export function setupScript(state: string): SetupScript {
  const script = SETUP_SCRIPTS[state];
  if (!script) throw new CommandError("invalid", `state must be one of ${Object.keys(SETUP_SCRIPTS).join(", ")}`);
  return script;
}

/** A setup that failed or was cancelled: what Try again and Edit act on. */
export function isSetupStopped(phase: ThreadSetupPhase | undefined): boolean {
  return phase === ThreadSetupPhase.FAILED || phase === ThreadSetupPhase.CANCELLED;
}

/** Where the row stands in a phase, as the daemon leaves it (internal/store/thread/setup.go). */
export function setupRowState(phase: ThreadSetupPhase): { state: ThreadState; status: ThreadStatus; reason: string } {
  switch (phase) {
    case ThreadSetupPhase.FAILED:
      return { state: ThreadState.DISCONNECTED, status: ThreadStatus.ERROR, reason: "setup failed" };
    case ThreadSetupPhase.CANCELLED:
      return { state: ThreadState.DISCONNECTED, status: ThreadStatus.IDLE, reason: "setup cancelled" };
    case ThreadSetupPhase.DONE:
      return { state: ThreadState.CONNECTED, status: ThreadStatus.BUSY, reason: "working" };
    default:
      return { state: ThreadState.STARTING, status: ThreadStatus.BUSY, reason: "setting up" };
  }
}
