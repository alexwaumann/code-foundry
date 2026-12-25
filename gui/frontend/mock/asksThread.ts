/**
 * internal/command/asks_thread.go: a sandboxed thread's thread.new or thread.edit that leaves a
 * thread in a looser permission mode than the caller's own asks the user, the default mode
 * included, and the whole call waits. A page counts with its thread's mode, and a thread that
 * cannot be read as supervised. A page of no thread has no mode to be looser than.
 */
import { CallOrigin } from "../src/gen/codefoundry/v1/command_pb";
import { PermissionMode } from "../src/gen/codefoundry/v1/thread_lifecycle_pb";
import { declaredCommand } from "./gen";
import { callerThread, type CallContext } from "./invoke";
import { EFFORT_LEVELS, MODELS } from "./models";
import { DENY_LABEL, heldCall, shown, tildePath, type MockAsk } from "./requests";
import type { World } from "./world";

/** permissionWords: a mode's name in the composer, what it asks before (as the caller's), what it lets run (as the looser one). */
const WORDS: Partial<Record<PermissionMode, { name: string; asks: string; lets: string }>> = {
  [PermissionMode.SUPERVISED]: { name: "Supervised", asks: "edits and commands", lets: "" },
  [PermissionMode.ACCEPT_EDITS]: { name: "Accept Edits", asks: "commands", lets: "edits run without asking" },
  [PermissionMode.AUTO]: { name: "Auto", asks: "", lets: "Claude decides what runs and what asks" },
};

/** threadPermissionModes. */
const MODES: Record<string, PermissionMode> = { supervised: PermissionMode.SUPERVISED, "accept-edits": PermissionMode.ACCEPT_EDITS, auto: PermissionMode.AUTO };

const orAuto = (m: PermissionMode | undefined) => (m === undefined || m === PermissionMode.UNSPECIFIED ? PermissionMode.AUTO : m);
const nameOf = (m: PermissionMode) => Object.keys(MODES).find((k) => MODES[k] === m) ?? "";

/** callerMode: the mode of the thread that calls, a page's thread for a page. */
function callerMode(w: World, ctx: CallContext): PermissionMode {
  const t = w.threads.get(callerThread(ctx));
  return t ? orAuto(t.permissionMode) : PermissionMode.SUPERVISED;
}

/** looserAsk: the question before a call that leaves a thread in mode; null when mode is not looser than the caller's. */
function looserAsk(w: World, ctx: CallContext, a: Record<string, string>, mode: PermissionMode, command: string, what: string, allow: string): MockAsk | null {
  if (!callerThread(ctx)) return null; // a page of no thread
  const own = callerMode(w, ctx);
  const to = orAuto(mode);
  if (to <= own) return null; // the modes go from the strictest up
  const i = WORDS[own], t = WORDS[to];
  const who = ctx.origin === CallOrigin.PAGE ? "The thread of this page is in " : "This thread is in ";
  return {
    title: `${what} in ${t?.name ?? ""}?`, summary: `${what} in ${t?.name ?? ""}`, command: "",
    note: `${who}${i?.name ?? ""}, which asks before ${i?.asks ?? ""}. In ${t?.name ?? ""}, ${t?.lets ?? ""}.`,
    allow, deny: DENY_LABEL, inThread: false,
    call: { command, args: { ...heldCall(declaredCommand(command), a, ctx.given, ctx.blank), permission: nameOf(to) } },
  };
}

/** model.Label and model.EffortLabel: a value's name in the app, the value itself when it offers none. */
const modelLabel = (v: string) => MODELS.find((m) => m.value === v)?.label ?? v;
const effortLabel = (v: string) => EFFORT_LEVELS.find((e) => e.value === v)?.label ?? v;

/** splitList: a list given with commas or newlines, trimmed. */
const splitList = (v: string | undefined) => (v ?? "").split(/[,\n]/).map((p) => p.trim()).filter(Boolean);

/** andList: "a", "a and b", "a, b and c". */
export function andList(parts: readonly string[]): string {
  return parts.length <= 1 ? (parts[0] ?? "") : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1] ?? ""}`;
}

/** sentences: those that are not empty, joined. */
const sentences = (...s: string[]) => s.filter(Boolean).join(" ");

/** The thread's name, else its id (threadNameOrID). */
const nameOrId = (t: { name: string; id: string }) => t.name || t.id;

/**
 * newThreadAsk: thread.new's question. Its card shows all that the yes starts: the first message in
 * the box, as it is; where the thread runs, the model and reasoning that the call names, the files
 * it attaches and the rest that the call gives, in the note.
 */
export function newThreadAsk(w: World, ctx: CallContext, a: Record<string, string>): MockAsk | null {
  const ask = looserAsk(w, ctx, a, MODES[a.permission ?? ""] ?? PermissionMode.UNSPECIFIED, "thread.new", "Start a thread", "Start thread");
  if (!ask) return null;
  for (const name of ["prompt", "name", "brief", "labels", "branch", "base", "projects", "notify-group", "attachments"]) shown(name, a[name] ?? "");
  ask.text = a.prompt ?? "";
  ask.note = sentences(ask.note, newThreadPlace(w, ctx, a), newThreadDetails(ctx, a));
  return ask;
}

/** newThreadPlace: where thread.new's thread runs, as its card says it: the folder, the projects, and a new worktree. */
function newThreadPlace(w: World, ctx: CallContext, a: Record<string, string>): string {
  const on = (v: string | undefined) => v === "true";
  let where: string;
  if (on(a["no-project"])) return "It runs in your home folder, with no project.";
  if (a.like) {
    const t = w.thread(a.like);
    where = `where the thread ${nameOrId(t)} runs, in ${tildePath(t.worktreePath)} with its projects`;
  } else if (a.worktree) {
    where = `in ${tildePath(a.worktree)}`;
  } else if (a.workspace) {
    where = `in the workspace ${a.workspace}`;
  } else if (a.project || a.projects) {
    const names: string[] = [];
    for (const r of [a.project ?? "", ...splitList(a.projects)]) {
      const [ref = "", base = ""] = r.split(/:(.*)/s);
      if (!ref) continue;
      const own = w.projects.get(ref)?.name;
      // A path, or a project the registry does not name.
      const n = (own || tildePath(ref)) + (base ? ` (from ${base})` : "");
      if (!names.includes(n)) names.push(n);
    }
    where = `in ${andList(names)}`;
  } else {
    if (!ctx.activeThreadId || ctx.blank?.has("created-by")) return ""; // the call says what is missing
    const t = w.thread(ctx.activeThreadId);
    if (t.projectIds.length === 0 && !t.projectId && !t.workspaceId) return "It runs in your home folder, with no project, as this thread does.";
    where = `where this thread runs, in ${tildePath(t.worktreePath)}`;
  }
  if (on(a["new-worktree"]) || on(a["new-branch"])) {
    where += `, in a new worktree on ${a.branch ? `the branch ${a.branch}` : "a new branch"}${a.base ? ` from ${a.base}` : ""}`;
  } else if (ctx.given?.has("new-worktree")) {
    where += ", in each project's own checkout";
  }
  return `It runs ${where}.`;
}

/** newThreadDetails: the rest of what thread.new's yes starts the thread with, that the call gives. */
function newThreadDetails(ctx: CallContext, a: Record<string, string>): string {
  const out: string[] = [];
  // What the call names: not the defaults that fill the rest.
  const given = (n: string) => ctx.given?.has(n) ?? false;
  const runs = [...(given("model") ? [`the model ${modelLabel(a.model ?? "")}`] : []), ...(given("effort") ? [`reasoning ${effortLabel(a.effort ?? "")}`] : [])];
  if (runs.length > 0) out.push(`It runs with ${andList(runs)}.`);
  if (a.attachments) out.push(`Attached: ${a.attachments.split("\n").map(tildePath).join(", ")}.`);
  if (a.name) out.push(`Its name: ${a.name}.`);
  if (a.brief) out.push(`Its brief: ${a.brief}`);
  const labels = splitList(a.labels);
  if (labels.length > 0) out.push(`Labels: ${labels.join(", ")}.`);
  if (a.budget) out.push(`Budget: $${a.budget.replace(/^\$/, "")}.`);
  if (a["notify-group"]) out.push(`It wakes the thread that starts it when the group ${a["notify-group"]} settles.`);
  else if (a["notify-repeat"] === "true") out.push("It wakes the thread that starts it each time it settles.");
  else if (a.notify === "true") out.push("It wakes the thread that starts it when it settles.");
  return out.join(" ");
}

/** editedAlso: what a thread.edit that asks changes beside the permission mode, with the values. */
function editedAlso(ctx: CallContext, a: Record<string, string>): string[] {
  const given = (n: string) => ctx.given?.has(n) ?? false;
  const out: string[] = [];
  if (given("model")) out.push(`sets its model to ${modelLabel(a.model ?? "")}`);
  if (given("effort")) out.push(`sets its reasoning to ${effortLabel(a.effort ?? "")}`);
  if (given("budget")) {
    const v = (a.budget ?? "").replace(/^\$/, "");
    out.push(v.replace(/[0.]/g, "") === "" ? "removes its budget" : `sets its budget to $${v}`);
  }
  const dropped = splitList(a["remove-label"]);
  if (dropped.length > 0) out.push(`removes the labels ${dropped.join(", ")}`);
  const added = splitList(a["add-label"]);
  if (added.length > 0) out.push(`adds the labels ${added.join(", ")}`);
  if (given("workspace")) out.push(!a.workspace || a.workspace === "none" ? "takes it out of its workspace" : `puts it in the workspace ${a.workspace}`);
  return out;
}

/** editThreadAsk: thread.edit's question before a change of mode; the rest of the call waits with it. */
export function editThreadAsk(w: World, ctx: CallContext, a: Record<string, string>): MockAsk | null {
  if (a.permission === undefined) return null;
  const t = w.threads.get(a.thread ?? "");
  const mode = MODES[a.permission] ?? PermissionMode.UNSPECIFIED;
  if (!t || orAuto(t.permissionMode) === mode) return null;
  const what = t.id === callerThread(ctx) ? "Put this thread" : `Put the thread ${t.name || t.id}`;
  const ask = looserAsk(w, ctx, a, mode, "thread.edit", what, "Change permissions");
  if (!ask?.call) return null;
  ask.call.args.thread = t.id;
  for (const name of ["add-label", "remove-label", "workspace", "budget"]) shown(name, a[name] ?? "");
  const rest = editedAlso(ctx, a);
  if (rest.length > 0) ask.note += ` The same call also ${andList(rest)}.`;
  return ask;
}
