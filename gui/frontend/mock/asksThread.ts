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
import { DENY_LABEL, heldCall, type MockAsk } from "./requests";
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

/** newThreadAsk: thread.new's question. */
export function newThreadAsk(w: World, ctx: CallContext, a: Record<string, string>): MockAsk | null {
  return looserAsk(w, ctx, a, MODES[a.permission ?? ""] ?? PermissionMode.UNSPECIFIED, "thread.new", "Start a thread", "Start thread");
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
  const rest = ["model", "effort", "budget", "add-label", "remove-label", "workspace"].filter((n) => ctx.given?.has(n));
  if (rest.length > 0) ask.note += ` The same call also changes its ${rest.join(", ")}.`;
  return ask;
}
