/**
 * The readiness box's thread tasks (pr.task, internal/command/commands_prtask.go): hands
 * one of a pull request's issues to a thread, sent into it (--thread, mid-turn like any
 * send) or to a new thread on the head branch that the daemon starts and focuses (--new), or
 * where the daemon says without either (pr.get's work). A review that a thread already has of
 * this head is not sent again: the daemon names that thread (opened), which is opened. One run
 * per pull request and kind at a time; the row's button shows it (`running`). A task sent
 * to a parent goes to the thread whose own link it is (the daemon's forward,
 * viaThreadId): "Sent to <owner> for this thread", with Open selecting the owner.
 */
import { notify } from "@/lib/notify";
import { create } from "zustand";
import type { TaskKind } from "@/lib/pr/readiness";
import { prTaskArgs, type TaskTarget } from "@/lib/pr/taskRouting";
import type { PrRef } from "@/surfaces/pullrequestTarget";
import { askedArgs } from "./askedDialog";
import { runCommandForResult } from "./commands";
import { askedOptions, type AskedRun } from "./prThreadDialog";
import { pullRequestKey } from "./gh";
import { openThread } from "./openThread";
import { openStartedThread } from "./prThreads";
import { useThreadsStore } from "./threads";
import { useUiStore } from "./ui";

interface PrTasksState {
  /** taskKey(ref, kind) → pr.task is in flight for it. */
  running: Readonly<Record<string, boolean>>;
}

export const usePrTasksStore = create<PrTasksState>()(() => ({ running: {} }));

export const taskKey = (ref: PrRef, kind: TaskKind): string => `${pullRequestKey(ref.slug, ref.number)}\u0000${kind}`;

/**
 * What pr.task's result says: the thread the task went to (empty when none), whether it was sent
 * into it, the thread it was forwarded from (empty when none), and whether nothing was sent
 * because that thread has the review already (opened).
 */
export interface TaskResult {
  threadId: string;
  sent: boolean;
  viaThreadId: string;
  opened: boolean;
}

/** pr.task's result JSON (PRTaskResult). */
export function parseTaskResult(resultJson: string): TaskResult {
  try {
    const v = JSON.parse(resultJson) as { threadId?: unknown; sent?: unknown; viaThreadId?: unknown; opened?: unknown } | null;
    const str = (x: unknown) => (typeof x === "string" ? x : "");
    return { threadId: str(v?.threadId), sent: v?.sent === true, viaThreadId: str(v?.viaThreadId), opened: v?.opened === true };
  } catch {
    return { threadId: "", sent: false, viaThreadId: "", opened: false };
  }
}

/**
 * A forwarded task's toast: "Sent to <owner> for this thread" when it was sent from the
 * selected thread, else "… for <sender>". Names as the threads store has them (the id
 * when unnamed or unknown).
 */
export function forwardToast(owner: string, via: string, selected: string | null): string {
  const byId = useThreadsStore.getState().byId;
  const name = (id: string) => byId[id]?.name.trim() || id;
  return `Sent to ${name(owner)} for ${via === selected ? "this thread" : name(via)}`;
}

/**
 * The toast's text: the daemon's message, without a send's "; <next>" (thread.send's
 * "wait with: code-foundry thread wait <id> --after N" or "you are subscribed …", for an
 * agent on the CLI, not for the window).
 */
export function taskToast(message: string, sent: boolean): string {
  // "Sent to <label> (#N); <next>": cut at the ordinal followed by one of the two hints,
  // so a thread name holding "(#N); " is kept.
  const m = sent ? /^(.*\(#\d+\)); (?:wait with:|you are subscribed)/s.exec(message) : null;
  return m?.[1] ?? message;
}

/**
 * Whether a result is the daemon's answer for a removed thread (removedWaitResult, exit
 * 1): no thread id and nothing sent. The task went nowhere.
 */
export const taskWentNowhere = (out: Pick<TaskResult, "threadId" | "sent" | "opened">): boolean => out.threadId === "" && !out.sent && !out.opened;

const selectedThread = (): string | null => {
  const sel = useUiStore.getState().selection;
  return sel.kind === "thread" ? sel.id : null;
};

/**
 * Runs pr.task for kind into target, or where the daemon says when target is null (pr.get's
 * work for the selected thread). Resolves the thread's id, or null when it failed
 * (toasted by runCommandForResult with the daemon's error), went nowhere (the target
 * thread was removed: the daemon's message toasts as an error, without Open), or the same
 * task for this pull request is already running (a second press sends nothing). Otherwise
 * the daemon's message toasts with an Open action that selects the thread. When that
 * thread is already selected (a send into this thread, or a new thread the daemon's
 * FocusThread has selected already) nothing is toasted: the thread shows the task. A forwarded task's toast names the owner and the
 * sender (forwardToast; "this thread" is the one selected when the task was run, not
 * when the answer came); Open selects the owner (a child thread opens like one picked in
 * the thread info card's lineage group). A review the daemon did not send, as the thread has it
 * already (opened), opens that thread and says so.
 */
export async function runPrTask(ref: PrRef, kind: TaskKind, target: TaskTarget | null, run?: AskedRun): Promise<string | null> {
  const key = taskKey(ref, kind);
  if (usePrTasksStore.getState().running[key]) return null;
  // The thread the button was pressed in: "for this thread" means it, whatever is
  // selected by the time the daemon answers.
  const pressedIn = selectedThread();
  usePrTasksStore.setState((s) => ({ running: { ...s.running, [key]: true } }));
  try {
    const res = await runCommandForResult("pr.task", { ...prTaskArgs(ref, kind, target), ...askedArgs(run?.asked ?? null) }, { quiet: true, ...askedOptions(run) });
    if (!res) return null;
    const out = parseTaskResult(res.resultJson);
    if (taskWentNowhere(out)) {
      notify({ level: "error", title: "Nothing was sent", description: res.message || "The thread was removed." });
      return null;
    }
    const id = out.threadId || (target?.threadId ?? "");
    if (out.opened) {
      openThread(id);
      if (res.message) notify({ level: "neutral", title: "Already reviewed", description: res.message });
      return id;
    }
    const open = id !== "" && selectedThread() !== id;
    if (res.message && open) {
      const action = {
        label: "Open",
        onClick: () => {
          openStartedThread(id);
        },
      };
      const text = out.viaThreadId && id ? forwardToast(id, out.viaThreadId, pressedIn) : taskToast(res.message, out.sent);
      notify({ level: "success", title: "Task sent", description: text, action });
    }
    return id;
  } finally {
    usePrTasksStore.setState((s) => {
      const { [key]: _done, ...rest } = s.running;
      return { running: rest };
    });
  }
}
