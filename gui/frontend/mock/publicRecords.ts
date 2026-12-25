/**
 * The records the reads and the commands give (internal/publicrecord): a thread, a removed one, a
 * wake subscription, a transcript item, from the app's messages. Imports no area, so that both the
 * reads and the areas' commands can use it.
 */
import type { DescMessage, MessageInitShape } from "@bufbuild/protobuf";
import { CleanupKindSchema } from "../src/gen/codefoundry/v1/project_pb";
import { RemovedThreadSchema, SnoozeEventsResponseSchema, ThreadSchema } from "../src/gen/codefoundry/v1/thread_lifecycle_pb";
import { ThreadItemSchema } from "../src/gen/codefoundry/v1/thread_pb";
import { ThreadSubscriptionSchema } from "../src/gen/codefoundry/v1/thread_subscriptions_pb";
import { WorkspaceSchema } from "../src/gen/codefoundry/v1/workspace_pb";
import { cleanAbs } from "./fsRules";
import { publicJson, publicValue } from "./publicValue";
import type { World } from "./world";

export type Json = Record<string, unknown>;

/** A message as Go's getters see it: what has no value is not there, also an enum's first one. */
export const message = <D extends DescMessage>(schema: D, init: MessageInitShape<D>) => publicJson(schema, init);

export const text = (v: unknown) => (typeof v === "string" ? v : "");
export const list = (v: unknown) => (Array.isArray(v) ? v as Json[] : []);
export const strings = (v: unknown) => (Array.isArray(v) ? v as string[] : []);
/** An int64 is a string in a message. */
export const number = (v: unknown) => Number(v ?? 0);
export const nameValues = (v: unknown) => Object.entries((v ?? {}) as Record<string, string>).sort(([a], [b]) => (a < b ? -1 : 1)).map(([name, value]) => ({ name, value }));

export function report(m: Json) {
  if (!m.reportStatus) return undefined;
  return { status: m.reportStatus, summary: m.reportSummary, data: reportData(text(m.reportData)), createdAt: m.reportAt, stale: m.reportStale };
}

/** What a thread reported beside its summary, as JSON: a text that does not parse is one (publicrecord.ReportData). */
function reportData(stored: string): unknown {
  if (!stored) return undefined;
  try { return JSON.parse(stored) as unknown; } catch { return stored; }
}

/** The sum of a thread's buckets (threadTokens). */
export function tokens(usage: Json[]) {
  if (!usage.length) return undefined;
  const sum = (...names: string[]) => usage.reduce((n, b) => n + names.reduce((m, name) => m + number(b[name]), 0), 0);
  return { requests: sum("requests"), input: sum("input"), output: sum("output"), cacheRead: sum("cacheRead"), cacheWrite: sum("cacheWrite5m", "cacheWrite1h") };
}

/** The app's thread with the names it has for a page (internal/pageop ThreadSummary). */
export function threadSummary(thread: unknown): Json {
  const { lastError: error, ...t } = thread as Json;
  const background = { agentCount: t.backgroundAgentsRunning, shellCount: t.backgroundShellsRunning, shells: t.backgroundShells, wakePending: t.backgroundWakePending };
  const snoozeEvent = t.snoozeEvent as Json | undefined;
  return {
    ...t, error, contextTokens: number(t.contextTokens), contextWindow: number(t.contextWindow),
    checkouts: list(t.checkoutPaths).filter((c) => c.path),
    linkedPullRequests: list(t.linkedPullRequests).map(({ slug, ...l }) => ({ ...l, repo: slug })),
    setup: t.setup && { ...(t.setup as Json), steps: list((t.setup as Json).steps).map(({ status, refAt, ...step }) => ({ ...step, state: status, refCommittedAt: refAt })) },
    report: report(t), usageTotal: tokens(list(t.usage)),
    autoSavedAfterSeconds: Math.floor(Number.parseFloat(text(t.autoSavedAfter) || "0")),
    snoozeEvent: snoozeEvent && { ...snoozeEvent, target: waitTarget(snoozeEvent.kind === "plugin" ? "plugin" : "pr", snoozeEvent.target), args: nameValues(snoozeEvent.args), snoozedAt: snoozeEvent.since },
    createdByThreadId: t.createdBy, plugin: text(t.owner).replace(/^plugin:/, ""),
    background: Object.values(background).some((v) => (Array.isArray(v) ? v.length : v)) ? background : undefined,
  };
}

/** A thread as a command's --json gives it: as thread.list reads it (publicrecord.Thread). */
export function threadRecord(t: MessageInitShape<typeof ThreadSchema>): Json {
  return threadSummary(message(ThreadSchema, t));
}

/** A workspace as workspace.list reads it (publicrecord.Workspace). */
export function workspaceRecord(w: MessageInitShape<typeof WorkspaceSchema>): Json {
  const { members, ...rest } = message(WorkspaceSchema, w);
  return { ...rest, projectIds: members };
}

/** What a thread waits for in its parts, from the app's kind and one text (internal/publicrecord/wait_target.go). */
export function waitTarget(kind: string, stored: unknown): Json {
  const id = text(stored);
  const parts = (at: string): [string, string] => (id.includes(at) ? [id.slice(0, id.indexOf(at)), id.slice(id.indexOf(at) + 1)] : [id, ""]);
  if (kind === "pr") return { kind, repo: parts("#")[0], number: Number(parts("#")[1]) };
  if (kind === "plugin") return { kind, plugin: parts("/")[0], event: parts("/")[1] };
  if (kind === "timer") return { kind, [parts(":")[0]]: parts(":")[1] };
  return kind === "action-run" ? { kind, runId: id } : { kind, threadId: id };
}

/** thread.snooze-options (publicrecord.SnoozeChoices). */
export function snoozeChoices(res: MessageInitShape<typeof SnoozeEventsResponseSchema>): Json {
  const m = message(SnoozeEventsResponseSchema, res);
  return {
    pullRequests: list(m.pullRequests).map((p) => ({ ...p, target: waitTarget("pr", p.target) })),
    plugins: list(m.plugins).map((p) => ({ ...p, target: waitTarget("plugin", p.target), args: nameValues(p.args) })),
    recentPlugins: strings(m.recentPlugins).map((id) => waitTarget("plugin", id)),
  };
}

/** A wake subscription as thread.subscriptions reads it (publicrecord.Subscriptions). */
export function subscriptionRecord(sub: MessageInitShape<typeof ThreadSubscriptionSchema>): Json {
  const m = message(ThreadSubscriptionSchema, sub);
  return { ...m, target: waitTarget(text(m.target), m.targetId), args: nameValues(m.args), firedCount: number(m.firedCount) };
}

/** A removed thread as thread.list has it among the others: what is kept of it (publicrecord.Removed). */
export function removedRecord(r: MessageInitShape<typeof RemovedThreadSchema>): Json {
  const m = message(RemovedThreadSchema, r);
  return {
    id: m.id, name: m.name, removedAt: m.removedAt, createdByThreadId: m.createdBy, labels: strings(m.labels), projectId: m.projectId,
    costUsd: m.costUsd, unpriced: m.unpriced, budgetUsd: m.budgetUsd,
    projectIds: m.projectId ? [m.projectId] : [], checkouts: [], linkedPullRequests: [], report: report(m),
  };
}

// The sizes of a page of a conversation (thread_read.go).
export const MAX_TEXT = 32 << 10, MAX_TOOL_TEXT = 4 << 10, MAX_PAGE = 1 << 20;

const KINDS: Readonly<Record<string, string>> = {
  userMessage: "user-message", assistantText: "assistant-text", thinking: "thinking", toolCall: "tool-call", permission: "permission", question: "question",
  turnEnd: "turn-end", error: "error", compaction: "compaction", commandOutput: "command-output", note: "note", html: "artifact", theme: "theme",
};

/** What a page calls the item, "" for one that it does not get. */
export function itemKind({ payload }: MessageInitShape<typeof ThreadItemSchema>): string {
  return payload?.case === "html" && payload.value.markup ? "visual" : (KINDS[payload?.case ?? ""] ?? "");
}
export const ITEM_KINDS: readonly string[] = Object.values(KINDS).flatMap((k) => (k === "artifact" ? [k, "visual"] : [k]));

/** The start of s, at most most bytes of it and no half character. */
export function cut(s: string, most: number): { text: string; cut: boolean } {
  const bytes = Buffer.from(s);
  if (bytes.length <= most) return { text: s, cut: false };
  return { text: bytes.subarray(0, most).toString().replace(/�+$/, ""), cut: true };
}

// Claude Code's names (sdk.d.ts PermissionUpdate) as the contract spells them (publicrecord.Suggestions).
const CHANGE_KINDS: Record<string, string> = { addRules: "add-rules", replaceRules: "replace-rules", removeRules: "remove-rules", setMode: "set-mode", addDirectories: "add-directories", removeDirectories: "remove-directories" };
const SUGGESTED_MODES: Record<string, string> = { default: "supervised", acceptEdits: "accept-edits", auto: "auto", plan: "plan", bypassPermissions: "bypass-permissions", dontAsk: "dont-ask" };
const DESTINATIONS: Record<string, string> = { session: "session", userSettings: "user-settings", projectSettings: "project-settings", localSettings: "local-settings", cliArg: "cli-arg" };

/** Claude's permission_suggestions as records; whatever a record cannot say all of is other. */
export function suggestionsOf(raw: string): Json[] {
  const other = () => ({ kind: "other", rules: [], directories: [] });
  if (!raw) return [];
  let list: unknown;
  try { list = JSON.parse(raw); } catch { return [other()]; }
  if (!Array.isArray(list)) return [other()];
  return list.map((one: unknown): Json => {
    if (typeof one !== "object" || one === null) return other();
    const s = one as Json;
    const kind = CHANGE_KINDS[text(s.type)];
    if (!kind) return other();
    const c: Json = { kind, rules: [], directories: [] };
    if (s.destination !== undefined) {
      const d = DESTINATIONS[text(s.destination)];
      if (!d) return other();
      c.destination = d;
    }
    if (kind === "set-mode") {
      const mode = SUGGESTED_MODES[text(s.mode)];
      if (!mode) return other();
      c.mode = mode;
    } else if (kind.endsWith("-directories")) {
      const dirs = Array.isArray(s.directories) ? (s.directories as unknown[]) : [];
      if (!dirs.length || dirs.some((d) => typeof d !== "string" || !d)) return other();
      c.directories = dirs;
    } else {
      const rules = Array.isArray(s.rules) ? (s.rules as unknown[]) : [];
      if (!["allow", "deny", "ask"].includes(text(s.behavior)) || !rules.length) return other();
      const out: Json[] = [];
      for (const r of rules) {
        const rule = (r ?? {}) as Json;
        if (!text(rule.toolName)) return other();
        out.push({ tool: rule.toolName, ...(typeof rule.ruleContent === "string" ? { content: rule.ruleContent } : {}) });
      }
      c.behavior = s.behavior;
      c.rules = out;
    }
    return c;
  });
}

/** What a permission or a question asks of the user (threadRequest). */
export function threadRequest(kind: string, r: Json, whole: boolean) {
  let given: { plan?: string; questions?: unknown } = {};
  try { given = (JSON.parse(text(r.inputJson)) ?? {}) as typeof given; } catch { /* of any other tool it can be anything */ }
  const plan = r.toolName === "ExitPlanMode" && kind === "permission";
  const input = cut(text(r.inputJson), whole ? Infinity : MAX_TOOL_TEXT), planned = cut(plan ? given.plan ?? "" : "", whole ? Infinity : MAX_TEXT);
  const up = r.passedUp as Json | undefined;
  return {
    ...r, kind: plan ? "plan" : kind, tool: r.toolName, input: input.text, plan: planned.text, inputTruncated: input.cut || planned.cut,
    allowForSession: !!r.suggestionsJson, suggestions: r.app ? [] : suggestionsOf(text(r.suggestionsJson)), questions: kind === "question" ? given.questions : undefined,
    passedUp: up && { ...up, threadId: up.fromThreadId, name: up.fromName },
  };
}

/** A request that waits for its answer, as pending of thread.list gives it (publicrecord.Pending); undefined for any other item. */
export function pendingRequest(thread: { id: string; name: string }, init: MessageInitShape<typeof ThreadItemSchema>, summary: string) {
  const kind = init.payload?.case;
  if (kind !== "permission" && kind !== "question") return undefined;
  const m = message(ThreadItemSchema, init), r = m[kind] as Json;
  if (r.state !== "pending") return undefined;
  return { ...threadRequest(kind, r, false), threadId: thread.id, threadName: thread.name, itemId: text(m.id), createdAt: text(m.createdAt), summary };
}

/** An item as a page gets it, whole or at the sizes of a page of the conversation (transcriptItem, publicrecord.Item). */
export function transcriptItem(init: MessageInitShape<typeof ThreadItemSchema>, whole: boolean): Json {
  const m = message(ThreadItemSchema, init);
  const name = Object.keys(KINDS).find((k) => m[k]) ?? "", p = (m[name] ?? {}) as Json;
  let shorter = false;
  const sized = (v: unknown, most: number) => {
    const s = cut(text(v), whole ? Infinity : most);
    shorter ||= s.cut;
    return s.text;
  };
  const out: Json = { ...m, kind: itemKind(init), ordinal: number(m.ordinal), text: sized(name === "compaction" ? p.summary : p.text, MAX_TEXT) };
  switch (name) {
    case "userMessage":
      out.message = { ...p, composerText: sized(p.composerText, MAX_TEXT), wake: sized(p.wakeJson, MAX_TOOL_TEXT), seedPrefix: sized(p.seedPrefix, MAX_TOOL_TEXT), origin: p.origin ?? "user" };
      break;
    case "assistantText":
      out.apiError = p.apiError;
      break;
    case "toolCall":
      out.tool = { ...p, state: p.status, input: sized(p.inputJson, MAX_TOOL_TEXT), output: sized(p.output, MAX_TOOL_TEXT), hasResult: !!p.resultJson, result: whole ? p.resultJson : undefined };
      break;
    case "permission":
    case "question": {
      const request = threadRequest(name, p, whole);
      shorter ||= request.inputTruncated;
      out.request = { ...request, answers: nameValues(p.answers).map(({ name: question, value: answer }) => ({ question, answer })) };
      break;
    }
    case "turnEnd":
      out.turn = {
        ...p, durationMs: number(p.durationMs), costUsd: p.turnCostUsd, sessionCostUsd: p.costUsd,
        usage: { input: number(p.inputTokens), output: number(p.outputTokens), cacheRead: number(p.cacheReadTokens), cacheWrite: number(p.cacheWriteTokens) },
      };
      break;
    case "compaction":
      out.compaction = { trigger: p.trigger, before: number(p.preTokens), after: number(p.postTokens) };
      break;
    case "note": {
      const sent = p.sent as Json | undefined;
      out.note = { createdByThreadId: p.createdBy, sent: sent && { ...sent, ordinal: number(sent.ordinal) } };
      break;
    }
    case "html":
      if (p.markup) {
        out.visual = { title: p.title, markup: whole ? p.markup : undefined };
        shorter = !whole;
        break;
      }
      // One from before artifacts had records is of a page.
      out.artifact = { ...p, kind: p.kind ?? "page", files: strings(p.files).length > 0 ? p.files : [text(p.path).startsWith("/") ? p.path : cleanAbs(`${text(p.baseDir)}/${text(p.path)}`)] };
      break;
    case "theme": {
      const theme = (p.theme ?? {}) as Json;
      out.theme = { ...p, id: theme.id, name: theme.name };
      break;
    }
  }
  out.truncated = shorter;
  return out;
}

/** worktree.cleanup's and worktree.cleanable's items, from World.cleanupWorktreesMsg (command.CleanedWorktrees). */
export const cleanedWorktrees = (res: ReturnType<World["cleanupWorktreesMsg"]>) =>
  res.removed.map((r) => {
    const kind = publicValue(CleanupKindSchema, r.kind), base = r.worktree.status?.baseRef ?? "";
    return {
      path: r.worktree.path ?? "", ...(r.worktree.branch ? { branch: r.worktree.branch } : {}), ...(base ? { base } : {}),
      ...(kind ? { kind } : {}), reason: r.reason,
    };
  });
