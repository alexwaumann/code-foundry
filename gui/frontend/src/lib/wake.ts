/**
 * A wake message as the timeline's one-line "Woken by …" note: who woke the thread, how it ended, a
 * summary, from the payload the daemon sent with it. A batch of thread wakes sent as one message
 * (`{"kind": "batch", "wakes": [...]}`) is one line per wake. A daemon restart's notice (`{"kind":
 * "restart", ...}`, alone or first in a batch) is a line of its own, and so is a child's question
 * (`{"kind": "ask", ...}`, `thread ask`), and so is the user's answer to a question this thread passed
 * up (`{"kind": "answer", ...}`), and so is the end of a request of the app's that the thread made
 * (`{"kind": "request", ...}`, internal/store/request). Pure.
 */
import type { WakeView } from "@/api/thread";

/** ok: finished, idle or exit 0; attention: waits on someone; fail: an error, a failed report, a non-zero exit. */
export type WakeTone = "ok" | "attention" | "fail";

export interface WakeLine {
  tone: WakeTone;
  /** The thread that woke this one ("" for an action run, or an unreadable payload). */
  threadId: string;
  /** Its name in the payload (the thread's id when unnamed then), or the action's name; "" when unknown. */
  name: string;
  /** "idle, finished", "needs attention, permission: Bash", "exit 3", "asks"; "" when unknown. */
  detail: string;
  /**
   * The report's summary, else the first line of the thread's last message; a run's last
   * output line; an ask's question; or (unreadable payload) the header line.
   */
  summary: string;
  /** The payload pretty-printed for the expandable body (the raw text when it does not parse). */
  json: string;
  /** A thread wake's `created_by` (who created the thread that woke this one); "" otherwise. */
  createdBy: string;
}

type Obj = Record<string, unknown>;

function obj(v: unknown): Obj | null {
  return v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : null;
}

function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}

/** The first non-blank line of s, trimmed; "" for none. */
function firstLine(s: string): string {
  return (
    s
      .split("\n")
      .map((l) => l.trim())
      .find(Boolean) ?? ""
  );
}

function threadLine(t: Obj, json: string): WakeLine {
  const id = str(t.id);
  // A wake is shown from its record, and one from before has needs_attention.
  const status = str(t.status) === "needs_attention" ? "attention" : str(t.status);
  const reason = str(t.status_reason);
  const report = obj(t.report);
  const failed = status === "error" || reason.startsWith("error") || str(report?.status) === "failed";
  // A blocked report waits on someone, as a prompt does.
  const waits = (status === "attention" && reason !== "finished" && reason !== "") || str(report?.status) === "blocked";
  return {
    tone: failed ? "fail" : waits ? "attention" : "ok",
    threadId: id,
    name: str(t.name) || id,
    // A finished turn is idle at its prompt, as the wake's header says ("is idle: finished").
    detail: [reason === "finished" ? "idle" : status === "attention" ? "needs attention" : status, reason].filter(Boolean).join(", "),
    // The daemon's own finished report carries no summary in the wake: the last message says it.
    summary: str(report?.summary) || firstLine(str(t.last_message)),
    json,
    createdBy: str(t.created_by),
  };
}

/** A child's question (`thread ask`): it keeps working meanwhile, and waits on an answer. */
function askLine(p: Obj, json: string): WakeLine {
  const id = str(p.thread);
  return { tone: "attention", threadId: id, name: str(p.name) || id, detail: "asks", summary: firstLine(str(p.question)), json, createdBy: "" };
}

/** What the user chose for a passed-up permission prompt (`"asked": "permission"`), as the wake line's word. Recorded wakes have allow_session too. */
const PERMISSION_WORD: Readonly<Record<string, string>> = { allow: "allowed", "allow-session": "allowed for the session", allow_session: "allowed for the session", deny: "denied" };

/**
 * What the user answered to a worker's question this thread passed up (`{"kind": "answer",
 * ...}`): the worker's line, "answered" with the answer, or "skipped"; for a permission prompt,
 * what the user chose, with the tool (and a deny's reason).
 */
function answerLine(p: Obj, json: string): WakeLine {
  const id = str(p.thread);
  if (p.asked === "permission") {
    const decision = str(p.decision);
    return { tone: decision === "deny" ? "attention" : "ok", threadId: id, name: str(p.name) || id, detail: PERMISSION_WORD[decision] ?? "answered",
      summary: firstLine([str(p.tool), str(p.message)].filter(Boolean).join(": ")), json, createdBy: "" };
  }
  const answers = obj(p.answers);
  const said = answers ? Object.values(answers).filter((v): v is string => typeof v === "string") : [];
  const skipped = p.skipped === true;
  return { tone: "ok", threadId: id, name: str(p.name) || id, detail: skipped ? "skipped" : "answered", summary: skipped ? firstLine(str(p.question)) : firstLine(said.join("; ")), json, createdBy: "" };
}

function runLine(r: Obj, json: string): WakeLine {
  const code = typeof r.exit_code === "number" ? r.exit_code : null;
  const tail = str(r.output_tail)
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  return {
    tone: code === 0 ? "ok" : "fail",
    threadId: "",
    name: str(r.action_name) || str(r.id),
    detail: code === null ? "" : `exit ${String(code)}`,
    summary: tail.at(-1) ?? "",
    json,
    createdBy: "",
  };
}

/**
 * How a request of the app's own ended (`{"kind": "request", "end": ...}`), as the line's word,
 * and its tone: a no or a restart waits on the thread to go on another way.
 */
const REQUEST_END: Readonly<Record<string, readonly [string, WakeTone]>> = {
  denied: ["denied", "attention"],
  failed: ["failed", "fail"],
  done: ["done", "ok"],
  interrupted: ["cut off by a restart", "attention"],
};

/** The end of a request the thread made: "Request: exit 0 · Run brew install jq". */
function requestLine(p: Obj, json: string): WakeLine {
  const code = typeof p.exit_code === "number" ? p.exit_code : null;
  const end = str(p.end);
  // A shell reports a signal as 128 + its number: the command was stopped.
  const ran = code === null ? null : ([code > 128 ? `stopped, exit ${String(code)}` : `exit ${String(code)}`, code === 0 ? "ok" : "fail"] as const);
  const [detail, tone] = (end === "ran" || (end === "" && ran) ? ran : REQUEST_END[end]) ?? ["", "ok"];
  return { tone, threadId: "", name: "Request", detail, summary: firstLine(str(p.summary)), json, createdBy: "" };
}

function restartLine(p: Obj, json: string): WakeLine {
  const cut = Array.isArray(p.interrupted) ? p.interrupted.map(obj).filter((t): t is Obj => t !== null) : [];
  const self = p.own_turn_interrupted === true;
  const detail = [cut.length > 0 ? `${String(cut.length)} interrupted` : "", self ? "own turn interrupted" : ""].filter(Boolean).join(", ");
  return {
    tone: cut.length > 0 || self ? "attention" : "ok",
    threadId: "",
    name: "App restart",
    detail,
    summary: cut.map((t) => str(t.name) || str(t.id)).join(", "),
    json,
    createdBy: "",
  };
}

function parse(json: string): Obj | null {
  try {
    return obj(JSON.parse(json));
  } catch {
    return null;
  }
}

/** The notes' lines for a wake message: one per wake of a batch, else one. */
export function wakeLines(w: WakeView): WakeLine[] {
  const p = parse(w.json);
  const batch = p?.kind === "batch" && Array.isArray(p.wakes) ? p.wakes.map(obj) : null;
  if (!batch || batch.length === 0 || batch.some((b) => !b)) return [lineOf(p, w)];
  return batch.map((b) => lineOf(b, w));
}

function lineOf(p: Obj | null, w: WakeView): WakeLine {
  const json = p ? JSON.stringify(p, null, 2) : w.json;
  const thread = obj(p?.thread);
  if (thread) return threadLine(thread, json);
  const run = obj(p?.run);
  if (run) return runLine(run, json);
  if (p?.kind === "restart") return restartLine(p, json);
  if (p?.kind === "ask") return askLine(p, json);
  if (p?.kind === "answer") return answerLine(p, json);
  if (p?.kind === "request") return requestLine(p, json);
  return { tone: "ok", threadId: "", name: "", detail: "", summary: w.title, json, createdBy: "" };
}
