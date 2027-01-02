/**
 * A thread's undo (internal/store/thread/undo.go): one part for each field a call changed of what
 * the user edits, put back by the verb that changes it while it stands as the call left it, and
 * left as it is where it changed since (internal/command/commands_thread_undo.go).
 */
import { PermissionMode } from "../../src/gen/codefoundry/v1/thread_lifecycle_pb";
import type { UiContext } from "../../src/gen/codefoundry/v1/command_pb";
import { andList } from "../asksThread";
import type { InvokeOut } from "../gitops";
import { undoPrincipal } from "../undoCaller";
import type { World } from "../world";
import * as B from "./lifecycleBackend";
import { setBudget } from "./conversation/metadata";
import { modelLabel } from "./conversation/messages";

/** The thread's permission as thread.edit's arg says it (permissionWord). */
const PERMISSION_WORDS: Partial<Record<PermissionMode, string>> = {
  [PermissionMode.SUPERVISED]: "supervised",
  [PermissionMode.ACCEPT_EDITS]: "accept-edits",
  [PermissionMode.AUTO]: "auto",
};

type Field = "name" | "model" | "effort" | "permission" | "budget" | "label" | "project" | "workspace";

/** What a thread is, of what the user edits. */
interface Shot {
  name: string;
  autoNamed: boolean;
  model: string;
  effort: string;
  permission: string;
  budget: string;
  labels: readonly string[];
  projects: readonly string[];
  workspace: string;
}

/** One part: the field, the label or project it is about, and its value before and after. */
interface Part {
  id: string;
  field: Field;
  key: string;
  before: string;
  after: string;
  autoNamed: boolean;
}

/** What thread id is now, of what the user edits. */
export function threadShot(w: World, id: string): Shot {
  const s = w.thread(id);
  return {
    name: s.name,
    autoNamed: s.autoNamed,
    model: s.model,
    effort: s.effort,
    permission: PERMISSION_WORDS[s.permissionMode] ?? "",
    budget: String(s.budgetUsd ?? 0),
    labels: [...s.labels],
    projects: w.projectIdsOf(s),
    workspace: s.workspaceId,
  };
}

/** Changes, in the daemon's order: the fields, labels out then in, projects out then in, the workspace last. */
function changes(a: Shot, b: Shot): Part[] {
  const out: Part[] = [];
  const add = (field: Field, id: string, key: string, before: string, after: string) => {
    if (before !== after) out.push({ id, field, key, before, after, autoNamed: a.autoNamed });
  };
  add("name", "name", "", a.name, b.name);
  add("model", "model", "", a.model, b.model);
  add("effort", "effort", "", a.effort, b.effort);
  add("permission", "permission", "", a.permission, b.permission);
  add("budget", "budget", "", a.budget, b.budget);
  const inOut = (field: "label" | "project", before: readonly string[], after: readonly string[], id: (k: string) => string) => {
    for (const k of before) if (!after.includes(k)) add(field, id(k), k, "in", "out");
    for (const k of after) if (!before.includes(k)) add(field, id(k), k, "out", "in");
  };
  inOut("label", a.labels, b.labels, (k) => `label:${k}`);
  inOut("project", a.projects, b.projects, (k) => k);
  add("workspace", "workspace", "", a.workspace, b.workspace);
  return out;
}

function current(shot: Shot, p: Part): string {
  switch (p.field) {
    case "label": return shot.labels.includes(p.key) ? "in" : "out";
    case "project": return shot.projects.includes(p.key) ? "in" : "out";
    default: return shot[p.field];
  }
}

/** Puts p back on thread id (threadWayBack: the verb that changes the field). */
function putBack(w: World, id: string, p: Part): void {
  switch (p.field) {
    case "name": {
      const s = B.rename(w, id, p.before);
      s.autoNamed = p.autoNamed;
      w.publishThread(s);
      return;
    }
    case "model": w.logs.setModel(id, p.before); return;
    case "effort": w.logs.setEffort(id, p.before); return;
    case "permission": w.logs.setPermission(id, p.before); return;
    case "budget": setBudget(w, { id, budgetUsd: Number(p.before) }); return;
    case "label": B.label(w, id, p.before === "in" ? [p.key] : [], p.before === "in" ? [] : [p.key], false); return;
    case "project": if (p.before === "in") B.addProject(w, id, p.key); else B.removeProject(w, id, p.key); return;
    case "workspace": B.setWorkspace(w, id, p.before); return;
  }
}

/** What a part that moved on says (Change.StandsIn). */
function since(w: World, p: Part, now: string): string {
  switch (p.field) {
    case "name": return `it is called ${now} since`;
    case "model": return `it uses ${modelLabel(now)} since`;
    case "effort": return `its reasoning is ${now} since`;
    case "permission": return `it runs ${now} since`;
    case "budget": return now === "0" ? "it has no budget since" : `its budget is $${now} since`;
    case "workspace": return now ? `it follows workspace ${w.workspaces.get(now)?.name ?? now} since` : "it follows no workspace since";
    default: return `it is ${now} since`;
  }
}

/**
 * out with the undo of what the call did to thread id since `before`, recorded for the caller
 * (Command.Undo), labelled as its toast says it. Nothing changed, no undo.
 */
export function withThreadUndo(w: World, ctx: UiContext | undefined, command: string, id: string, before: Shot, label: string, out: InvokeOut): InvokeOut {
  const parts = changes(before, threadShot(w, id));
  if (parts.length === 0) return out;
  const undoJson = w.undos.record(undoPrincipal(ctx), command, label, () => {
    const done: string[] = [], refused: { part: string; code: string; error: string }[] = [];
    for (const p of parts) {
      if (!w.threads.has(id)) {
        refused.push({ part: p.id, code: "not-found", error: "the thread was removed since" });
        continue;
      }
      const now = current(threadShot(w, id), p);
      if (now === p.before) done.push(p.id);
      else if (now !== p.after) refused.push({ part: p.id, code: "changed", error: since(w, p, now) });
      else {
        try {
          putBack(w, id, p);
          done.push(p.id);
        } catch (err) {
          refused.push({ part: p.id, code: "failed", error: err instanceof Error ? err.message : String(err) });
        }
      }
    }
    return Promise.resolve({ done, refused });
  });
  return undoJson ? { ...out, undoJson } : out;
}

/** The thread as a label names it. */
export function threadNamed(w: World, id: string): string {
  const s = w.thread(id);
  return `“${s.name || s.id}”`;
}

/** editUndoLabel: what thread.edit's call does, as its undo's toast says it. */
export function editUndoLabel(w: World, id: string, a: Record<string, string>): string {
  const of = threadNamed(w, id);
  const list = (s: string | undefined) => (s ?? "").split(/[,\n]/).map((x) => x.trim()).filter(Boolean);
  const add = list(a["add-label"]), remove = list(a["remove-label"]);
  const given = ["model", "effort", "permission", "budget", "workspace"].filter((f) => a[f] !== undefined);
  if (add.length + remove.length > 0) given.push("labels");
  if (given.length !== 1) return `Edited ${of}`;
  switch (given[0]) {
    case "model": return `Set ${of} to ${modelLabel(a.model ?? "")}`;
    case "effort": return `Set the reasoning of ${of} to ${a.effort ?? ""}`;
    case "permission": return `Set ${of} to run ${a.permission ?? ""}`;
    case "budget": {
      const usd = (a.budget ?? "").trim().replace(/^\$/, "");
      return Number(usd) === 0 ? `Removed the budget of ${of}` : `Set the budget of ${of} to $${usd}`;
    }
    case "workspace": {
      const ws = a.workspace ?? "";
      if (ws === "none") return `Made ${of} follow no workspace`;
      const named = w.workspaces.get(ws) ?? [...w.workspaces.values()].find((x) => x.name.toLowerCase() === ws.toLowerCase());
      return `Made ${of} follow workspace “${named?.name ?? ws}”`;
    }
  }
  if (remove.length === 0) return `Labelled ${of} ${andList(add)}`;
  if (add.length === 0) return `Took ${andList(remove)} off ${of}`;
  return `Changed the labels of ${of}`;
}
