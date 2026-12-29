// Single-user fixture for the sketch. Every relationship is by stable ID. Moving a row
// never moves its transcript, restarts a worker, or changes the source of a decision.
export type Role = "thread" | "ember" | "focus";
export type Kind = "you" | "agent" | "ember" | "marker" | "activity" | "request" | "decision";
export interface Line {
  kind: Kind;
  text: string;
  ref?: string;
  role?: Role;
}
export interface Thread {
  id: string;
  title: string;
  project: string;
  branch: string;
  role: Role;
  messages: Line[];
  brief: string;
  settled?: string;
  legacy?: boolean;
  focus?: { decision: string; base: number; handed?: number };
}
export interface Request {
  id: string;
  title: string;
  owner: string;
  goal: string;
  outcome?: string;
  discussion?: boolean;
}
export interface Task {
  id: string;
  request: string;
  title: string;
  worker: string;
  from: "created" | "adopted";
  stage: "working" | "paused" | "review" | "done" | "returned";
  report: string;
  since: number;
  until: number | null;
}
export interface Revision {
  text: string;
  reason: string;
  author: string;
  accepted: boolean;
  source?: string;
  acceptedAt?: number;
}
export interface Decision {
  id: string;
  request: string;
  title: string;
  detail: string;
  options: [string, string];
  tasks: string[];
  versions: Revision[];
  deferred?: boolean;
  example?: "layout" | "runtime" | "dictation";
}
export interface Model {
  threads: Thread[];
  requests: Request[];
  tasks: Task[];
  decisions: Decision[];
  serial: number;
}
export function thread(m: Model, id: string): Thread {
  const t = m.threads.find((t) => t.id === id);
  if (!t) throw new Error("Missing thread " + id);
  return t;
}
export function request(m: Model, id: string): Request {
  const r = m.requests.find((r) => r.id === id);
  if (!r) throw new Error("Missing request " + id);
  return r;
}
export function decision(m: Model, id: string): Decision {
  const d = m.decisions.find((d) => d.id === id);
  if (!d) throw new Error("Missing decision " + id);
  return d;
}
export const owned = (m: Model, id: string) => m.requests.filter((r) => r.owner === id);
export const tasksOf = (m: Model, id: string) => m.tasks.filter((t) => t.request === id);
export const team = (m: Model, id: string) => m.tasks.filter((t) => request(m, t.request).owner === id);
export const assigned = (m: Model, id: string) => m.tasks.find((t) => t.worker === id && t.stage !== "returned");
export const manager = (m: Model, d: Decision) => thread(m, request(m, d.request).owner);
export const accepted = (d: Decision) => d.versions.filter((v) => v.accepted).at(-1);
export const current = (d: Decision) => d.versions[d.versions.length - 1]!;
export const pending = (d: Decision) => !current(d).accepted;
export const openDecisions = (m: Model, id?: string) => m.decisions.filter((d) => pending(d) && (!id || manager(m, d).id === id));
export const blocking = (m: Model, t: Task) => m.decisions.filter((d) => pending(d) && d.tasks.includes(t.id));
export function state(m: Model, t: Task) {
  return (t.stage === "working" || t.stage === "review") && blocking(m, t).length ? "waiting" : t.stage;
}
export const active = (m: Model) => m.threads.filter((t) => t.role === "ember" && !t.settled);
export const regular = (m: Model) => m.threads.filter((t) => t.role === "thread" && !assigned(m, t.id));
export function focusFor(m: Model, d: Decision) {
  return m.threads.find((t) => t.focus?.decision === d.id && !t.focus.handed);
}
export const count = (n: number, word: string) => n + " " + word + (n === 1 ? "" : "s");
export function stats(m: Model, owner?: string) {
  const tasks = owner ? team(m, owner) : m.tasks;
  const working = tasks.filter((t) => state(m, t) === "working").length;
  const waiting = tasks.filter((t) => state(m, t) === "waiting").length;
  const paused = tasks.filter((t) => t.stage === "paused").length;
  const decisions = openDecisions(m, owner).length;
  const reviews = tasks.filter((t) => state(m, t) === "review").length;
  const needs = decisions + reviews;
  return { working, waiting, paused, decisions, reviews, needs };
}

export function makeThread(m: Model, title: string, role: Role, project = "code-foundry", brief = "", key?: string) {
  const t: Thread = {
    id: key || "thread-" + ++m.serial,
    title,
    role,
    project,
    brief,
    branch: project ? "main" : "",
    messages: [],
  };
  m.threads.unshift(t);
  return t;
}
export function line(t: Thread, kind: Kind, text: string, ref?: string) {
  t.messages.push({ kind, text, ref, role: t.role });
}
export function addRequest(m: Model, owner: Thread, title: string, goal: string) {
  const r: Request = { id: "R" + ++m.serial, owner: owner.id, title, goal };
  m.requests.unshift(r);
  return r;
}
export function addTask(m: Model, r: Request, title: string, report: string, project?: string, existing?: Thread) {
  const owner = thread(m, r.owner);
  if (r.discussion || r.outcome || owner.settled || owner.role !== "ember") throw new Error("Request is closed or has no coordinator");
  if (existing && (!regular(m).includes(existing) || owned(m, existing.id).some((r) => !r.outcome) || openDecisions(m, existing.id).length))
    throw new Error("Already assigned");
  const w = existing ?? makeThread(m, title, "thread", project ?? owner.project);
  const task: Task = {
    id: "T" + ++m.serial,
    request: r.id,
    worker: w.id,
    title,
    from: existing ? "adopted" : "created",
    stage: "working",
    report,
    since: Date.now(),
    until: null,
  };
  if (!existing) {
    w.branch = w.project ? "cf/" + task.id.toLowerCase() : "";
    line(w, "marker", "Assigned by " + owner.title);
    line(w, "agent", report);
  } else {
    line(w, "marker", "Managed by " + owner.title + " · existing checkout retained");
  }
  line(owner, "activity", (existing ? "Adopted " : "Assigned ") + title, w.id);
  m.tasks.push(task);
  return task;
}

export function addQuestion(
  m: Model,
  r: Request,
  tasks: Task[],
  title: string,
  detail: string,
  options: [string, string],
  text: string,
  reason: string,
  author = "Ember",
) {
  const d: Decision = {
    id: "D" + ++m.serial,
    title,
    request: r.id,
    tasks: tasks.map((t) => t.id),
    detail,
    options,
    versions: [{ text, reason, author, accepted: false }],
  };
  m.decisions.unshift(d);
  line(thread(m, r.owner), "decision", title, d.id);
  return d;
}

// A new proposal leaves the previously accepted version in effect. Confirmation records
// one revision and sends exactly that decision to all affected assignments together.
export function recipients(m: Model, d: Decision) {
  return m.tasks.filter((t) => d.tasks.includes(t.id) && t.stage !== "returned" && t.stage !== "done");
}
export function propose(m: Model, d: Decision, text: string, reason: string, author: string, source?: string) {
  if (!text.trim() || manager(m, d).settled) return;
  d.versions.push({ text, reason, author, accepted: false, source });
  d.deferred = false;
  // A proposal can hold work in progress. It cannot restart a finished assignment.
  line(manager(m, d), "activity", author + " proposed v" + d.versions.length + " · " + d.title);
}
export function resolve(m: Model, d: Decision, base: number, text: string, reason: string, focus?: Thread) {
  if (!pending(d) || base !== d.versions.length || !text.trim() || manager(m, d).settled) return false;
  if (focus && (focus.focus?.handed || focus.focus?.decision !== d.id)) return false;
  const v = current(d);
  if (v.text !== text || v.reason !== reason) propose(m, d, text, reason, "You", focus?.id);
  current(d).accepted = true;
  current(d).acceptedAt = Date.now();
  if (focus) current(d).source = focus.id;
  const version = d.versions.length;
  const owner = manager(m, d);
  const r = request(m, d.request);
  if (r.discussion) r.outcome = "Decision recorded · " + text;
  const targets = recipients(m, d);
  const openFocus = focusFor(m, d);
  if (openFocus?.focus) {
    openFocus.focus.handed = version;
    line(openFocus, "marker", (focus ? "Handed back to " : "Answered in ") + owner.title + " · v" + version);
  }
  d.deferred = false;
  for (const t of targets) {
    if (t.stage === "review") {
      t.stage = "working";
      t.until = null;
      t.since = Date.now();
    }
    const w = thread(m, t.worker);
    line(w, "marker", "Decision v" + version + " · " + owner.title);
    line(w, "agent", text + (reason ? "\n\n" + reason : ""));
    t.report = text;
  }
  line(owner, "marker", (focus ? "Focus handoff" : "Decision accepted") + " · v" + version);
  line(
    owner,
    owner.role === "ember" ? "ember" : "agent",
    text + (targets.length ? " Sent to " + targets.map((t) => t.title).join(" and ") + "." : ""),
  );
  return true;
}

// A discussion can be the whole request. It does not need a pretend worker.
export function initiateFocus(m: Model, owner: Thread, question: string, context: string, requestId: string, affected: string[]) {
  const linked = requestId ? request(m, requestId) : undefined;
  if (
    owner.role !== "ember" ||
    owner.settled ||
    !question.trim() ||
    (linked && (linked.owner !== owner.id || linked.outcome || linked.discussion))
  )
    throw new Error("No active owner");
  const jobs = linked ? tasksOf(m, linked.id).filter((job) => affected.includes(job.id) && state(m, job) === "working") : [];
  if (jobs.length !== affected.length) throw new Error("The assignments changed");
  const r = linked ?? addRequest(m, owner, question, context || "Explore a decision.");
  if (!linked) r.discussion = true;
  const d = addQuestion(
    m,
    r,
    jobs,
    question,
    context || "Discuss this with Ember before deciding.",
    ["Write a decision", "Leave unchanged"],
    "",
    "",
    "You",
  );
  return startFocus(m, d);
}
export function startFocus(m: Model, d: Decision) {
  if (!pending(d) || manager(m, d).settled) throw new Error("Decision closed");
  const existing = focusFor(m, d);
  if (existing) return existing;
  const owner = manager(m, d);
  const f = makeThread(m, d.title, "focus", owner.project);
  f.focus = { decision: d.id, base: d.versions.length };
  if (current(d).text) line(f, "agent", d.detail + "\n\n" + current(d).text + " " + current(d).reason);
  else {
    line(f, "you", d.title + "\n\n" + d.detail);
    line(f, "agent", "What constraint should guide the decision? We can explore options here, then hand back just the conclusion.");
  }
  return f;
}
export const canReturn = (m: Model, t: Task) =>
  t.from === "adopted" && t.stage !== "returned" && t.stage !== "review" && !blocking(m, t).length;
export function returnThread(m: Model, t: Task) {
  if (!canReturn(m, t)) return;
  const r = request(m, t.request);
  t.stage = "returned";
  t.until = Date.now();
  line(thread(m, t.worker), "marker", "Returned to Active · coordination stopped");
  line(thread(m, r.owner), "activity", "Returned " + t.title + " to Active");
  if (!r.outcome && tasksOf(m, r.id).every((t) => t.stage === "returned" || t.stage === "done"))
    r.outcome = "Responsibility returned to you.";
}
export function beginWork(m: Model, t: Thread, goal: string, project = t.project) {
  if (t.role !== "ember" || t.settled || !goal.trim()) return;
  line(t, "you", goal);
  if (
    t.id === "dictation" &&
    project === t.project &&
    !owned(m, t.id).length &&
    /dictat|startup|lifetime|latency|record|idle/i.test(goal)
  ) {
    const r = addRequest(m, t, "Shorten dictation startup", goal);
    addTask(m, r, "Measure first word latency", "Comparing the first recording after launch with a second take.");
    const b = addTask(m, r, "Adjust model lifetime", "The idle policy determines how long the model stays resident.");
    line(t, "ember", "I started a timing pass. The model worker needs a decision on memory use before changing the idle policy.");
    line(t, "request", r.title, r.id);
    addQuestion(
      m,
      r,
      [b],
      "How long should the model stay loaded?",
      "Reusing the model speeds up a second recording but keeps memory in use.",
      ["10 minutes", "Until quit"],
      "Keep the model loaded for 10 minutes after dictation.",
      "A short window covers repeated edits and releases memory after a break.",
    ).example = "dictation";
    return;
  }
  const title = goal.length > 68 ? goal.slice(0, 65) + "…" : goal;
  const r = addRequest(m, t, title, goal);
  addTask(
    m,
    r,
    project ? "Investigate in " + project : "Investigate request",
    "Reviewing the request and existing decisions before making changes.",
    project,
  );
  line(t, "ember", "I’ve assigned an investigation. I’ll bring the findings back here for review.");
  line(t, "request", r.title, r.id);
}
export function promote(m: Model, t: Thread, brief: string, run: boolean) {
  if (!regular(m).includes(t) || (run && !brief.trim())) return;
  t.role = "ember";
  t.brief = brief;
  line(t, "marker", "Promoted to Ember");
  if (run) beginWork(m, t, brief);
  else line(t, "ember", "I’ll coordinate this work here. Tell me when to start.");
}
export function canDemote(m: Model, t: Thread) {
  return (
    t.role === "ember" &&
    !t.settled &&
    team(m, t.id).every((job) => job.from !== "adopted" || job.stage === "returned" || canReturn(m, job))
  );
}
export function demote(m: Model, t: Thread) {
  if (!canDemote(m, t)) return;
  for (const task of team(m, t.id)) {
    if (task.from === "adopted" && task.stage !== "returned") returnThread(m, task);
  }
  t.role = "thread";
  line(t, "marker", "Returned to a regular thread");
}
export function advance(m: Model, owner?: string) {
  for (const t of m.tasks) {
    const r = request(m, t.request);
    if ((owner && r.owner !== owner) || state(m, t) !== "working") continue;
    t.stage = "review";
    t.until = Date.now();
    t.report = reports[t.title] ?? "Initial investigation ready. Review the scope and decide whether to proceed with the proposed work.";
    line(thread(m, t.worker), "agent", t.report);
    line(thread(m, r.owner), "activity", t.title + " returned a result.", t.worker);
  }
}
const reports: Record<string, string> = {
  "Sidebar layout": "The collapsed row follows the accepted visibility rule. Checked with zero, one and five waiting threads.",
  "Keyboard navigation": "Arrow keys now visit visible rows in order and skip hidden threads. Verified after expanding a project.",
  "Project switcher": "Projects reopen with their previous selection. Checked with a single project and with three pinned projects.",
  "Measure first word latency": "The first recording loads the model. Following recordings reuse it until the idle window expires.",
  "Adjust model lifetime": "Applied the accepted idle policy. The wake and quit paths both release their resources.",
  "Launch on a clean home": "Both a first launch and a restart restored the selected tab. Checked the launch tests on a fresh home.",
  "Runtime update": "The compatibility report includes the selected release line and the CI matrix.",
  "Verify dependency pins": "The pinned dependency set resolves on a clean checkout of the selected release.",
};
export function finish(m: Model, task: Task) {
  if (task.stage !== "review" || blocking(m, task).length) return;
  task.stage = "done";
  const r = request(m, task.request);
  if (tasksOf(m, r.id).every((t) => t.stage === "done" || t.stage === "returned")) {
    r.outcome = "Results accepted · " + count(tasksOf(m, r.id).filter((t) => t.stage === "done").length, "task");
    const owner = thread(m, r.owner);
    line(owner, owner.role === "ember" ? "ember" : "agent", r.title + " is complete. " + r.outcome + ".");
  }
}
export function transfer(m: Model, r: Request, next: Thread) {
  const previous = thread(m, r.owner);
  if (r.outcome || next.id === r.owner || next.role !== "ember" || next.settled) return;
  r.owner = next.id;
  line(previous, "marker", r.title + " moved to " + next.title);
  line(next, "marker", "From " + previous.title);
  line(next, "request", r.title, r.id);
  for (const d of m.decisions.filter((d) => d.request === r.id && pending(d))) line(next, "decision", d.title, d.id);
  for (const t of tasksOf(m, r.id)) {
    if (t.stage !== "returned") line(thread(m, t.worker), "marker", "Now managed by " + next.title);
  }
}
export function canSettle(m: Model, t: Thread) {
  return t.role === "ember" && !t.settled && !owned(m, t.id).some((r) => !r.outcome) && !openDecisions(m, t.id).length;
}
