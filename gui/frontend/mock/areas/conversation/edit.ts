/**
 * thread.edit (internal/command/commands_thread_edit.go): what a thread runs with, in one call:
 * its workspace, labels, budget, model, permission and reasoning, made in that order. One that
 * fails puts back what the call changed before it, the last first, so a call applies all or none.
 */
import { PermissionMode } from "../../../src/gen/codefoundry/v1/thread_lifecycle_pb";
import { editThreadAsk } from "../../asksThread";
import { verb, type CommandEntry } from "../../command";
import { CommandError } from "../../errors";
import type { World } from "../../world";
import { cleanLabels, label, setWorkspace } from "../lifecycleBackend";
import { threadLabel, type ThreadInit } from "./format";
import { liveSetting, modelLabel, notRunning, onTurn } from "./messages";
import { formatBudget, formatUSD, parseUSD, setBudget } from "./metadata";
import { plainResult } from "./rpc";
import { threadRecord } from "../../publicRecords";
import { trimSpace } from "../../goStrings";
import { editUndoLabel, threadShot, withThreadUndo } from "../threadUndo";

const hasThread = (ctx: { activeThreadId?: string } | undefined) => Boolean(ctx?.activeThreadId);
const splitList = (s: string | undefined) => (s ?? "").split(/[,\n]/).map((x) => trimSpace(x)).filter(Boolean);

/** thread.edit's word for no workspace. */
const NO_WORKSPACE = "none";

/** threadPermissionModes, the other way: the thread's mode as the arg says it. */
const PERMISSION_WORDS: Partial<Record<PermissionMode, string>> = {
  [PermissionMode.SUPERVISED]: "supervised",
  [PermissionMode.ACCEPT_EDITS]: "accept-edits",
  [PermissionMode.AUTO]: "auto",
};

/** One change: how to make it, how to undo it, and how the message says it. */
interface Edit {
  field: string;
  apply: () => Promise<void> | void;
  undo: () => Promise<void> | void;
  said: (t: ThreadInit) => string;
}

/** The store's invalid argument as the command's own (InvalidArg with the sentinel's words taken off). */
function asArgError(err: unknown): unknown {
  if (err instanceof CommandError && err.kind === "invalid") return new CommandError("invalid", err.message.replace(/^invalid argument: /, ""));
  return err;
}

/** checkLabels: labels no thread can have (cleanLabels over what is added and removed). */
function checkLabels(a: Record<string, string>): void {
  if (a["add-label"] === undefined && a["remove-label"] === undefined) return;
  try {
    cleanLabels(splitList(a["add-label"]));
    cleanLabels(splitList(a["remove-label"]));
  } catch (err) {
    throw asArgError(err);
  }
}

/** effortSaid: when the new reasoning applies. */
function effortSaid(world: World, t: ThreadInit): string {
  const id = t.id ?? "";
  if (t.effortPending && onTurn(world, id)) return `reasoning ${t.effort ?? ""} after this turn`;
  if (notRunning(world, id)) return `reasoning ${t.effort ?? ""} from its next message`;
  return `restarts with reasoning ${t.effort ?? ""}`;
}

function threadEdits(world: World, id: string, a: Record<string, string>, budget: number): Edit[] {
  const s = world.thread(id);
  const logs = world.logs;
  const out: Edit[] = [];
  if (a.workspace !== undefined) {
    const was = s.workspaceId;
    const ws = a.workspace === NO_WORKSPACE ? "" : a.workspace;
    out.push({
      field: "workspace",
      apply: () => {
        setWorkspace(world, id, ws);
      },
      undo: () => {
        setWorkspace(world, id, was);
      },
      said: (t) => (t.workspaceId ? `references workspace ${t.workspaceId} from its next start` : "references no workspace from its next start"),
    });
  }
  if (a["add-label"] !== undefined || a["remove-label"] !== undefined) {
    const was = [...s.labels];
    const add = splitList(a["add-label"]), remove = splitList(a["remove-label"]);
    try {
      cleanLabels([...s.labels.filter((l) => !remove.includes(l)), ...add]);
    } catch (err) {
      throw asArgError(err);
    }
    out.push({
      field: "labels",
      apply: () => {
        label(world, id, add, remove, false);
      },
      undo: () => {
        label(world, id, was, [], true);
      },
      said: (t) => `labels ${(t.labels ?? []).length === 0 ? "none" : (t.labels ?? []).join(", ")}`,
    });
  }
  if (a.budget !== undefined) {
    const was = s.budgetUsd ?? 0;
    out.push({
      field: "budget",
      apply: () => {
        setBudget(world, { id, budgetUsd: budget });
      },
      undo: () => {
        setBudget(world, { id, budgetUsd: was });
      },
      said: (t) => {
        const spent = `spent ${formatUSD(t.costUsd ?? 0)}`;
        return t.budgetUsd ? `budget ${formatBudget(t.budgetUsd)} (${spent})` : `no budget (${spent})`;
      },
    });
  }
  if (a.model !== undefined) {
    const was = s.model, m = a.model;
    out.push({
      field: "model",
      apply: () => liveSetting(world, id, () => {
        logs.setModel(id, m);
      }),
      undo: () => {
        logs.setModel(id, was);
      },
      said: (t) => `uses ${modelLabel(t.model ?? "")}`,
    });
  }
  if (a.permission !== undefined) {
    const was = PERMISSION_WORDS[s.permissionMode] ?? "", p = a.permission;
    out.push({
      field: "permission",
      apply: () => liveSetting(world, id, () => {
        logs.setPermission(id, p);
      }),
      undo: () => {
        if (was) logs.setPermission(id, was);
      },
      said: () => `runs ${p}`,
    });
  }
  if (a.effort !== undefined) {
    const was = s.effort, e = a.effort;
    out.push({
      field: "effort",
      apply: () => {
        logs.setEffort(id, e);
      },
      undo: () => {
        logs.setEffort(id, was);
      },
      said: (t) => effortSaid(world, t),
    });
  }
  return out;
}

/** undoEdits: what done changed put back, the last first; err says what stayed changed. */
async function undoEdits(done: readonly Edit[], err: CommandError): Promise<CommandError> {
  const stayed: string[] = [];
  for (const e of [...done].reverse()) {
    try {
      await e.undo();
    } catch {
      stayed.push(e.field);
    }
  }
  if (stayed.length > 0) return new CommandError(err.kind, `${err.message}; ${stayed.join(" and ")} stayed changed`, err.failed, err.detail);
  if (done.length > 0) return new CommandError(err.kind, `${err.message}; nothing changed`, err.failed, err.detail);
  return err;
}

async function editThread(world: World, a: Record<string, string>): Promise<{ message: string; resultJson: string }> {
  const budget = a.budget !== undefined ? parseUSD(a.budget) : 0;
  checkLabels(a);
  const id = a.thread ?? "";
  world.thread(id);
  const edits = threadEdits(world, id, a, budget);
  if (edits.length === 0) throw new CommandError("invalid", "give what to change: model, effort, permission, budget, add-label, remove-label or workspace");
  const done: Edit[] = [];
  for (const e of edits) {
    try {
      await e.apply();
    } catch (err) {
      const why = err instanceof CommandError ? err : new CommandError("refused", String(err));
      throw await undoEdits(done, new CommandError(why.kind, `${e.field}: ${why.message}`, why.failed, why.detail));
    }
    done.push(e);
  }
  const s = world.threadMsg(world.thread(id));
  return plainResult(`thread ${threadLabel(s)}: ${done.map((e) => e.said(s)).join("; ")}`, threadRecord(s));
}

export function editCommands(world: World): CommandEntry[] {
  return [
    verb("thread.edit", {
      when: hasThread,
      asks: (ctx, a) => editThreadAsk(world, ctx, a),
      run: async (ctx, a) => {
        const id = a.thread ?? "";
        const before = threadShot(world, id), label = editUndoLabel(world, id, a);
        return withThreadUndo(world, ctx, "thread.edit", id, before, label, await editThread(world, a));
      },
    }),
  ];
}
