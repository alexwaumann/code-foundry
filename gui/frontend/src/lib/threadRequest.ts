/**
 * What a thread's pending request carries, read from its JSON: Claude's
 * permission suggestions ("Allow for session adds Bash(git push:*)") and an
 * AskUserQuestion's questions. Pure.
 */
import type { ThreadRequestView } from "@/api/thread";
import { objects, parseObject, relPath, str, type Json } from "./toolSummary";

const MODE_LABELS: Record<string, string> = { acceptEdits: "Accept Edits", default: "Supervised", auto: "Auto", bypassPermissions: "Full access", dontAsk: "Don't ask" };

/** thread.respond applies every suggestion. Only offer session scope when
 * we can describe the whole change and it has no persistent destination. */
export function sessionChanges(json: string): string[] {
  if (!json) return [];
  let updates: unknown;
  try {
    updates = JSON.parse(json);
  } catch {
    return [];
  }
  const list = objects(updates);
  if (!Array.isArray(updates) || list.length !== updates.length) return [];
  const changes: string[] = [];
  for (const update of list) {
    if (update.destination !== undefined && update.destination !== "session") return [];
    const type = str(update, "type");
    if (type === "setMode") {
      const mode = str(update, "mode");
      if (!Object.hasOwn(MODE_LABELS, mode)) return [];
      changes.push(`Switch to ${MODE_LABELS[mode] ?? mode}.${mode === "acceptEdits" ? " Other project files can be edited without asking." : ""}`);
    } else if (type === "addDirectories" || type === "removeDirectories") {
      const dirs = update.directories;
      if (!Array.isArray(dirs) || !dirs.length) return [];
      for (const dir of dirs) {
        if (typeof dir !== "string" || !dir) return [];
        changes.push(`${type === "addDirectories" ? "Add" : "Remove"} working directory ${dir}`);
      }
    } else if (type === "addRules" || type === "replaceRules" || type === "removeRules") {
      const rules = objects(update.rules);
      if (!Array.isArray(update.rules) || !rules.length || rules.length !== update.rules.length) return [];
      const behavior = str(update, "behavior");
      if (!["allow", "deny", "ask"].includes(behavior)) return [];
      const label = type === "replaceRules" ? "Replace" : type === "removeRules" ? "Remove" : "Add";
      for (const rule of rules) {
        const tool = str(rule, "toolName");
        const pattern = str(rule, "ruleContent");
        if (!tool || (rule.ruleContent !== undefined && typeof rule.ruleContent !== "string")) return [];
        if (type === "addRules" && behavior === "allow") {
          changes.push(pattern ? `Allow calls matching ${tool}(${pattern}) without asking again.` : `Allow all ${tool} calls without asking again.`);
        } else changes.push(`${label} ${behavior} rule ${pattern ? `${tool}(${pattern})` : `for all ${tool} calls`}`);
      }
    } else return [];
  }
  return changes;
}

export interface Question {
  question: string;
  header: string;
  multiSelect: boolean;
  options: { label: string; description: string }[];
}

/** AskUserQuestion's questions from its input. */
export function questionsOf(inputJson: string): Question[] {
  return objects(parseObject(inputJson).questions).map((q) => ({
    question: str(q, "question"),
    header: str(q, "header"),
    multiSelect: q.multiSelect === true,
    options: objects(q.options).map((o) => ({ label: str(o, "label"), description: str(o, "description") })),
  }));
}

/** What the user picked for one question: option indexes (one for single-select) and Other. */
export interface QuestionPick {
  selected: readonly number[];
  /** Other is chosen (single-select: instead of an option; multi-select: besides them). */
  other: boolean;
  otherText: string;
}

export const NO_PICK: QuestionPick = { selected: [], other: false, otherText: "" };

/** The pick after choosing option `index` (index === options: Other). Single-select replaces, multi-select toggles. */
export function pickOption(q: Question, pick: QuestionPick, index: number): QuestionPick {
  const isOther = index === q.options.length;
  if (index < 0 || index > q.options.length) return pick;
  if (!q.multiSelect) return isOther ? { ...pick, selected: [], other: true } : { ...pick, selected: [index], other: false };
  if (isOther) return { ...pick, other: !pick.other };
  const selected = pick.selected.includes(index) ? pick.selected.filter((i) => i !== index) : [...pick.selected, index].sort((a, b) => a - b);
  return { ...pick, selected };
}

/**
 * One question's answer as the daemon expects it (ThreadService.Respond answers, the same
 * shape Claude Code's own UI sends): the chosen label, Other's text, or for a multi-select
 * the labels in option order then Other's text, joined with ", ". "" when unanswered.
 */
export function answerOf(q: Question, pick: QuestionPick): string {
  const labels = pick.selected.flatMap((i) => (q.options[i] ? [q.options[i].label] : []));
  const other = pick.other ? pick.otherText.trim() : "";
  if (!q.multiSelect) return other || (pick.other ? "" : (labels[0] ?? ""));
  return [...labels, ...(other ? [other] : [])].join(", ");
}

/** Every question's answer, question text -> answer; null while one is unanswered. */
export function answersOf(questions: readonly Question[], picks: readonly QuestionPick[]): Record<string, string> | null {
  const out: Record<string, string> = {};
  for (const [i, q] of questions.entries()) {
    const a = answerOf(q, picks[i] ?? NO_PICK);
    if (!a) return null;
    out[q.question] = a;
  }
  return out;
}

export type PermissionDecision = "allow" | "allow-session" | "deny";

/** What a key does to a docked prompt. */
export type PromptKeyAction =
  | { kind: "decide"; decision: PermissionDecision }
  | { kind: "pick"; index: number }
  | { kind: "submit" }
  | { kind: "editor" };

export type PromptShape = { kind: "permission"; sessionRule: boolean } | { kind: "question"; options: number };

/** Only a focused request receives these keys. The editor never forwards keystrokes. */
export function promptKey(shape: PromptShape, k: { key: string; plain: boolean }): PromptKeyAction | null {
  if (!k.plain) return null;
  if (k.key === "Escape") return { kind: "editor" };
  const digit = /^[1-9]$/.test(k.key) ? Number(k.key) : 0;
  if (shape.kind === "permission") {
    if (digit === 1) return { kind: "decide", decision: "allow" };
    if (digit === 2 && shape.sessionRule) return { kind: "decide", decision: "allow-session" };
    if (digit === 3) return { kind: "decide", decision: "deny" };
    return null;
  }
  if (digit) return digit <= shape.options + 1 ? { kind: "pick", index: digit - 1 } : null;
  if (k.key === "Enter") return { kind: "submit" };
  return null;
}

const EDIT_TOOLS = new Set(["Edit", "MultiEdit", "Write", "NotebookEdit"]);

/**
 * Why the thread's permission mode asked, for the prompt's hint line: "Accept Edits asks
 * before commands". "" for Claude's default mode (unknown rules).
 */
export function modeHint(permissionMode: string, toolName: string): string {
  switch (permissionMode) {
    case "supervised":
      return "Supervised asks before edits and commands";
    case "accept-edits":
      return EDIT_TOOLS.has(toolName) ? "Accept Edits asks for files outside the project" : "Accept Edits asks before commands";
    case "auto":
      return "Auto · Approval requested.";
    default:
      return "";
  }
}

/**
 * Who asked, for a request a subagent raised: its Agent (Task) call's subagent_type and
 * description ("code-reviewer · Review the fingerprint change") on one line, either alone
 * when the other is missing, "subagent" when the call is not known (not loaded, or input
 * not parsed yet), cut at 100 characters.
 */
export function askingAgentLabel(agentInputJson: string): string {
  const input = parseObject(agentInputJson);
  const oneLine = (key: string) => str(input, key).replace(/\s+/g, " ").trim();
  const label = [oneLine("subagent_type"), oneLine("description")].filter(Boolean).join(" · ") || "subagent";
  // The chip ellipsizes in a narrow pane and its tooltip has the rest; a description is
  // meant to be a few words, so a runaway one is cut here.
  return label.length > AGENT_LABEL_MAX ? `${label.slice(0, AGENT_LABEL_MAX - 1).trimEnd()}…` : label;
}

const AGENT_LABEL_MAX = 100;

/** The question a permission prompt asks (today's card, and the Needs-you hover card). */
export function permissionTitle(r: Pick<ThreadRequestView, "title" | "toolName" | "displayName">, input: Json, cwd: string): string {
  if (r.title) return r.title;
  const path = str(input, "file_path") || str(input, "notebook_path");
  switch (r.toolName) {
    case "Bash":
      return "Allow Claude to run this command?";
    case "Edit":
    case "MultiEdit":
    case "NotebookEdit":
      return path ? `Allow Claude to edit ${relPath(path, cwd)}?` : "Allow Claude to edit this file?";
    case "Write":
      return path ? `Allow Claude to write ${relPath(path, cwd)}?` : "Allow Claude to write this file?";
    case "WebFetch":
      return "Allow Claude to fetch this page?";
    default:
      return `Allow Claude to use ${r.displayName || r.toolName}?`;
  }
}
