import { describe, expect, it } from "vitest";
import type { EmberTaskThreadView, EmberTaskView, EmberTimerView } from "@/ember/api/ember";
import type { ThreadItemView } from "@/api/thread";
import {
  blockedTasks,
  boardGroups,
  boardRows,
  boardSections,
  budgetStop,
  buildEmberActivity,
  buildEmberRows,
  cardAsk,
  cardMeta,
  emberStatusWords,
  flameState,
  headerSummary,
  linkMeta,
  restartCuts,
  rowTitle,
  shellSegments,
  splitTaskLinks,
  timerRows,
  toggleModel,
  treeRails,
  unclosed,
  unclosedTasks,
  unclosedWords,
  waitingThreads,
  waitingTitle,
  waitingWords,
  wakeLabel,
  withNames,
  workerAsks,
  workerRows,
  workerWords,
  workingThreads,
  workSummary,
  type EmberRow,
  type EmberRowOptions,
} from "./ember";
import type { TimelineItem } from "@/lib/threadTimeline";
import { withWorkerNeeds } from "@/test/needs";

const NOW = new Date(2026, 9, 20, 15, 0).getTime();
const MIN = 60_000;

function thread(over: Partial<EmberTaskThreadView> = {}): EmberTaskThreadView {
  return withWorkerNeeds({
    setup: null,
    id: "s-w",
    name: "Worker",
    state: "connected",
    status: "busy",
    statusReason: "working",
    reportStatus: null,
    reportSummary: "",
    reportAtMs: null,
    createdAtMs: NOW - 30 * MIN,
    lastActivityAtMs: NOW - 2 * MIN,
    archived: false,
    saved: false,
    removed: false,
    descendantsWorking: 0,
    descendantsWaiting: 0,
    descendantsTotal: 0,
    descendants: [],
    ...over,
  });
}

function task(id: string, over: Partial<EmberTaskView> = {}): EmberTaskView {
  return { id, title: id, detail: "", state: "todo", parentId: "", threadId: "", outcome: "", branch: "", position: 0, createdAtMs: NOW - 60 * MIN, updatedAtMs: NOW - 60 * MIN, doneAtMs: null, thread: null, picture: null, ...over };
}

describe("flameState", () => {
  it.each([
    ["no thread, no worker working", undefined, 0, "idle"],
    ["no thread, a worker working", undefined, 1, "working"],
    ["idle at its prompt", { state: "disconnected", status: "idle" }, 0, "idle"],
    ["idle with workers working", { state: "disconnected", status: "idle" }, 2, "working"],
    ["busy", { state: "connected", status: "busy" }, 2, "thinking"],
    ["starting", { state: "starting", status: "idle" }, 0, "thinking"],
    ["a reply not seen", { state: "disconnected", status: "attention" }, 1, "attention"],
    ["a prompt while busy", { state: "connected", status: "attention" }, 0, "attention"],
  ] as const)("%s", (_n, t, working, want) => {
    expect(flameState(t, working)).toBe(want);
  });

  it("burns for the user while a worker waits on an answer, even while Ember thinks", () => {
    expect(flameState({ state: "connected", status: "busy" }, 1, 1)).toBe("attention");
    expect(flameState({ state: "disconnected", status: "idle" }, 1, 2)).toBe("attention");
  });
});

describe("splitTaskLinks", () => {
  it("keeps text without links whole", () => {
    expect(splitTaskLinks("Just text.\n\nMore.")).toEqual([{ kind: "md", text: "Just text.\n\nMore." }]);
  });

  it("splits links alone on their line, a bullet allowed", () => {
    expect(splitTaskLinks("On it.\n\n[Wait on threads](cf-task://t-1a2b3c4d)\n- [Same for read](cf-task://t-00ff00ff)\n\nBye.")).toEqual([
      { kind: "md", text: "On it.\n" },
      { kind: "task", title: "Wait on threads", id: "t-1a2b3c4d" },
      { kind: "task", title: "Same for read", id: "t-00ff00ff" },
      { kind: "md", text: "\nBye." },
    ]);
  });

  it("leaves inline links and fenced ones as markdown", () => {
    const text = "See [this](cf-task://t-1a2b3c4d) now.\n```\n[x](cf-task://t-00000000)\n```";
    expect(splitTaskLinks(text)).toEqual([{ kind: "md", text }]);
  });
});

/**
 * Timeline items from short specs: "u:id", "w:id" (a wake; "w:id:worker" a worker's), "s:id"
 * (a steer the user sent, read), "t:id" (text), "n:id" (the "[nothing new]" marker), "b:id"
 * (Bash), "r:id" (Read), "e:id" (turn end), "h:id" (thinking), "x:id" (inline page).
 */
function items(...specs: string[]): TimelineItem[] {
  return specs.flatMap((s, i): TimelineItem[] => {
    const [k = "", id = "", ref = ""] = s.split(":");
    const base = { id, name: "", parentToolUseId: "", toolUseId: "", toolStatus: "" as const, requestState: "" as const, streaming: false };
    switch (k) {
      case "u":
        return [{ ...base, kind: "user", at: NOW + i * 1000 }];
      case "w":
        return [{ ...base, kind: "user", from: ref ? `w:t/${ref}/done/s-ember` : "w:x", at: NOW + i * 1000 }];
      case "s":
        return [{ ...base, kind: "user", delivery: "read", readAt: NOW + i * 1000, at: NOW + i * 1000 }];
      case "t":
        return [{ ...base, kind: "text" }];
      case "n":
        return [{ ...base, kind: "text", quiet: true }];
      case "b":
        return [{ ...base, kind: "tool", name: "Bash", toolUseId: id, toolStatus: "done" }];
      case "r":
        return [{ ...base, kind: "tool", name: "Read", toolUseId: id, toolStatus: "done" }];
      case "e":
        return [{ ...base, kind: "turnEnd" }];
      case "error":
        return [{ ...base, kind: "error" }];
      case "h":
        return [{ ...base, kind: "thinking" }];
      case "x":
        return [{ ...base, kind: "html" }];
      default:
        return [];
    }
  });
}

/** A row in a few words: its type and id (or key), a header's state, a gutter at rest. */
function shape(rows: readonly EmberRow[]): string[] {
  return rows.map((r) => {
    switch (r.type) {
      case "header":
        return `header:${r.key}${r.live ? " live" : r.folded ? " folded" : ""}`;
      case "gutter":
        return `gutter:${r.key}${r.latest ? " latest" : ""}`;
      case "restart":
        return `restart:${r.key}`;
      default:
        return `${r.type}:${"id" in r ? r.id : r.key}`;
    }
  });
}

describe("restartCuts", () => {
  const base = { ordinal: 0, parentToolUseId: "", streaming: false, createdAtMs: NOW, updatedAtMs: NOW };
  const user = (id: string, o: Partial<Extract<ThreadItemView, { kind: "user" }>> = {}): ThreadItemView => ({ ...base, id, kind: "user", text: "", attachments: [], composerText: "", ...o });
  const tool = (id: string, output: string): ThreadItemView => ({ ...base, id, kind: "tool", name: "Bash", inputJson: "{}", status: "error", output, isError: true, resultJson: "", toolUseId: id });
  const cutEnd = (id: string, at = NOW): ThreadItemView => ({ ...base, id, kind: "turnEnd", subtype: "process_ended", interrupted: true, durationMs: 1000, createdAtMs: at }) as unknown as ThreadItemView;
  const okEnd = (id: string): ThreadItemView => ({ ...base, id, kind: "turnEnd", subtype: "success", interrupted: false, durationMs: 1000 }) as unknown as ThreadItemView;
  const err = (id: string): ThreadItemView => ({ ...base, id, kind: "error", text: "Claude stopped unexpectedly (exit code 139)" });
  const log = (...its: ThreadItemView[]) => ({ byId: Object.fromEntries(its.map((i) => [i.id, i])), order: its.map((i) => i.id) });
  const restartWake = (at: string) => ({ title: "The app restarted at 01:26 CDT.", json: JSON.stringify({ kind: "batch", wakes: [{ kind: "restart", restarted_at: at, own_turn_interrupted: true }] }) });

  it("finds a cut by the tool the daemon stopped under", () => {
    expect([...restartCuts(log(user("u"), tool("b", "Interrupted: the daemon stopped."), cutEnd("e", 5)), false)]).toEqual([["e", 5]]);
  });

  it("finds a cut by the next message's resume note or a restart wake, the wake's time first", () => {
    const note = "[code-foundry] Your previous turn was stopped because the Code Foundry app restarted, not rejected by anyone; …";
    expect([...restartCuts(log(user("u"), cutEnd("e", 5), user("u2", { resumeNote: note })), false)]).toEqual([["e", 5]]);
    const at = "2026-10-21T06:26:00Z";
    expect([...restartCuts(log(user("u"), cutEnd("e", 5), user("w", { wake: restartWake(at) })), false)]).toEqual([["e", Date.parse(at)]]);
  });

  it("finds the last turn's cut by Ember's status only while it holds", () => {
    expect([...restartCuts(log(user("u"), cutEnd("e", 5)), true)]).toEqual([["e", 5]]);
    expect([...restartCuts(log(user("u"), cutEnd("e", 5)), false)]).toEqual([]);
    // An earlier cut with no mark is no restart (a close while busy).
    expect([...restartCuts(log(user("u"), cutEnd("e", 5), user("u2"), okEnd("e2")), true)]).toEqual([]);
  });

  it("leaves a crash out: its error says so", () => {
    expect([...restartCuts(log(user("u"), err("x"), cutEnd("e", 5)), true)]).toEqual([]);
    expect([...restartCuts(undefined, true)]).toEqual([]);
  });
});

describe("buildEmberRows", () => {
  const opts = (o: Partial<EmberRowOptions> = {}): EmberRowOptions => ({ self: "s-ember", working: false, ...o });
  const build = (specs: string[], o: Partial<EmberRowOptions> = {}) => buildEmberRows(items(...specs), opts(o));
  const turn = ["u:u1", "b:b1", "t:t1", "e:e1"];
  const done = ["user:u1", "header:h:u1", "tool:b1", "text:t1", "gutter:f:u1"];

  it("keeps all prose and work in the source rows while removing wake messages and quiet markers", () => {
    const cases: { name: string; specs: string[]; o?: Partial<EmberRowOptions>; want: string[] }[] = [
      { name: "a complete turn", specs: turn, want: [...done.slice(0, -1), "gutter:f:u1 latest"] },
      { name: "a wake opens its turn with no row of its own", specs: [...turn, "w:w1", "r:r1", "t:t2", "e:e2"], want: [...done, "header:h:w1", "tool:r1", "text:t2", "gutter:f:w1 latest"] },
      { name: "no worker card", specs: [...turn, "w:w1:s-notes", "b:b2", "t:t2", "e:e2"], want: [...done, "header:h:w1", "tool:b2", "text:t2", "gutter:f:w1 latest"] },
      { name: "a silent wake keeps the underlying thinking", specs: [...turn, "w:w1", "h:h1", "e:e2"], want: [...done, "header:h:w1", "thinking:th:h1", "gutter:f:w1 latest"] },
      { name: "a quiet wake keeps its tool", specs: [...turn, "w:w1", "b:b2", "n:n1", "e:e2"], want: [...done, "header:h:w1", "tool:b2", "gutter:f:w1 latest"] },
      { name: "a wake with a page keeps the page", specs: [...turn, "w:w1", "x:x1", "n:n1", "e:e2"], want: [...done, "header:h:w1", "html:x1", "gutter:f:w1 latest"] },
      { name: "a wake still running", specs: [...turn, "w:w1", "h:h1"], o: { working: true }, want: [...done, "header:h:w1 live", "thinking:th:h1"] },
      { name: "a wake mid-turn has no steer row", specs: ["u:u1", "b:b1", "w:w1", "b:b2", "t:t1", "e:e1"], want: ["user:u1", "header:h:u1", "tool:b1", "tool:b2", "text:t1", "gutter:f:u1 latest"] },
      { name: "a read steer splits the turn", specs: ["u:u1", "b:b1", "s:s1", "b:b2", "t:t1", "e:e1"], want: ["user:u1", "header:h:u1", "tool:b1", "steer:s1", "header:h:u1:s1", "tool:b2", "text:t1", "gutter:f:u1 latest"] },
      { name: "a restart cut", specs: turn, o: { cuts: new Map([["e1", 1234]]) }, want: [...done.slice(0, -1), "restart:r:e1", "gutter:f:u1 latest"] },
      { name: "a cut before work", specs: ["u:u1", "e:e1"], o: { cuts: new Map([["e1", null]]) }, want: ["user:u1", "header:h:u1", "restart:r:e1", "gutter:f:u1 latest"] },
      { name: "live turn", specs: ["u:u1", "b:b1"], o: { working: true }, want: ["user:u1", "header:h:u1 live", "tool:b1"] },
    ];
    for (const c of cases) expect(shape(build(c.specs, c.o).rows), c.name).toEqual(c.want);
  });

  it("puts the restart in its turn", () => {
    const { rows, turnOf } = build(["u:u1", "b:b1", "e:e1"], { cuts: new Map([["e1", 5]]) });
    expect(rows.find((r) => r.type === "restart")).toEqual({ type: "restart", key: "r:e1", atMs: 5 });
    expect(turnOf).toEqual(["", "u1", "u1", "u1", "u1"]);
  });

  it("gives Activity each stretch in order, including silent wakes and work in progress", () => {
    const entries = buildEmberActivity(items(...turn, "w:w1", "b:b2", "t:t2", "e:e2", "w:w2", "h:h1", "n:n1", "e:e3", "u:u2", "b:b3"));
    expect(entries.map((e) => e.ids)).toEqual([["u1", "b1", "t1", "e1"], ["w1", "b2", "t2", "e2"], ["w2", "h1", "n1", "e3"], ["u2", "b3"]]);
    expect(entries.map((e) => e.steps.map((n) => n.key))).toEqual([["b1"], ["b2"], ["th:h1"], ["b3"]]);
    const failed = buildEmberActivity(items("u:u1", "b:b1", "error:err", "u:u2", "b:b2", "e:e2"));
    expect(failed.map((e) => e.ids)).toEqual([["u1", "b1", "err"], ["u2", "b2", "e2"]]);
    const split = buildEmberActivity(items("u:u1", "b:b1", "s:s1", "b:b2", "t:t1", "e:e1"));
    expect(split.map(({ from, to }) => [from, to])).toEqual([[null, NOW + 2000], [NOW + 2000, null]]);
    expect(split.map(({ key, ids, end }) => [key, ids, end])).toEqual([["u1", ["u1", "b1"], ""], ["s1", ["s1", "b2", "t1", "e1"], "e1"]]);
  });
});

describe("workSummary", () => {
  const at = (sec: number) => NOW + sec * 1000;
  const bash = (id: string, command: string, sec: number, secs = 1): ThreadItemView =>
    ({ id, kind: "tool", name: "Bash", inputJson: JSON.stringify({ command }), status: "done", output: "", isError: false, resultJson: "", toolUseId: id, ordinal: 0, parentToolUseId: "", createdAtMs: at(sec), updatedAtMs: at(sec + secs), streaming: false });
  const wake = (id: string, sec: number): ThreadItemView =>
    ({ id, kind: "user", text: "", attachments: [], composerText: "", wake: { title: "", json: "" }, ordinal: 0, parentToolUseId: "", createdAtMs: at(sec), updatedAtMs: at(sec), streaming: false });

  // Commands Ember ran in real chats.
  it.each([
    [
      "a request turn: reads chained, then the board",
      ["cd /Users/alex/m && git log --oneline -5 && git ls-files | head -80 && cat package.json", 'cd /Users/alex/m && git remote -v; cat src/types/index.ts; sed -n 1,200p src/store/useStore.ts; grep -n "" src/routes/habits.tsx | head -60; code-foundry thread list --project 20236aea7a4d'],
      "read 3 files, searched once, read 1 thread, checked git",
    ],
    [
      "three workers started in one call, prompts in heredocs",
      [
        "P=20236aea7a4d; T=t-39cd46bb\nCOMMON='Verify with `pnpm build`; stage only your files && push.'\n\ncode-foundry ember task start \"Habit colour\" --project $P --parent $T --prompt - <<'EOF'\nAdd a colour; then run tests && lint.\ngit log is yours\nEOF\ncode-foundry ember task start \"Sort select\" --project $P --parent $T --prompt - <<'EOF'\nSort; done.\nEOF\ncode-foundry ember task start \"About route\" --project $P --parent $T --prompt - <<EOF\nAbout.\nEOF",
      ],
      "started 3 workers",
    ],
    [
      "a wake's branch check with a variable",
      ["W=/private/tmp/wt/feat-habit-colour-picker; git -C $W log --oneline -2 origin/feat/habit-colour-picker; git -C $W diff origin/main...origin/feat/habit-colour-picker --stat", 'code-foundry ember task done t-628cf6a5 "Pushed feat/habit-colour-picker (597a804), no PR; build passes; lint ok." --branch feat/habit-colour-picker'],
      "closed 1 task, checked 1 branch",
    ],
    [
      "the merge checks over two checkouts and a loop",
      [
        'W=/tmp/wt/sort; git -C $W fetch -q origin; git -C $W log --oneline -2 origin/feat/habits-sort-select; for a in x y; do for b in x y; do [ "$a" \\< "$b" ] && { git -C $W merge-tree --write-tree origin/$a origin/$b >/dev/null && echo ok || echo CONFLICT; }; done; done',
        "git -C /tmp/wt/about log -1 origin/feat/about-route",
      ],
      "checked 2 branches",
    ],
    [
      "a steer: a change sent and the board updated, in one call",
      ['code-foundry thread send --thread s-ember-notes "Use a markdown description, not notes" && code-foundry thread rename --thread s-ember-notes "Markdown description"; code-foundry ember task edit t-e44e62e6 --title "Add markdown description field"'],
      "sent a change to Release notes for 0.20, updated the board, ran 1 command",
    ],
    [
      "the post-merge turn",
      ["code-foundry ember task edit t-1 --state done; code-foundry thread archive s-1 --yes; code-foundry worktree cleanup m --yes"],
      "updated the board, archived 1 thread, cleaned up worktrees",
    ],
    ["changes to two workers", ['code-foundry thread send s-a "x"', "code-foundry thread send --thread s-b - <<'EOF'\ny; z\nEOF"], "sent changes to 2 workers"],
  ])("%s", (_name, commands, want) => {
    const names: Record<string, string> = { "s-ember-notes": "Release notes for 0.20" };
    expect(workSummary(commands.map((c, i) => bash(String(i), c, i)), (id) => names[id] ?? "")).toBe(want);
  });

  it("splits a command into simple commands outside quotes and heredocs", () => {
    expect(shellSegments("a && b; c || d\ne | f")).toEqual(["a", "b", "c", "d", "e | f"]);
    expect(shellSegments(`echo "x; y && z" ; b`)).toEqual([`echo "x; y && z"`, "b"]);
    expect(shellSegments("cat <<'EOF' | x\nbody; not && this\nEOF\nafter")).toEqual(["cat <<'EOF' | x", "after"]);
    expect(shellSegments(`echo "a << b"\nc`)).toEqual([`echo "a << b"`, "c"]);
    expect(shellSegments("a \\\n  --flag; # note\nb")).toEqual(["a    --flag", "b"]);
  });

  it.each([
    ["a thread wake", { title: 'Thread "Notes" (s-1) is idle: finished.', json: JSON.stringify({ kind: "thread", thread: { id: "s-1", name: "Notes" } }) }, "wake from Notes"],
    ["a thread wake without JSON", { title: 'Thread "Lead: notes API" (s-l) reported progress.', json: "{}" }, "wake from Lead: notes API"],
    ["a timer", { title: "Timer sub-1 fired at 09:30 CDT.", json: JSON.stringify({ kind: "timer", subscription_id: "sub-1" }) }, "timer"],
    ["a timer with a note", { title: "Timer sub-1 fired.", json: JSON.stringify({ kind: "timer", note: "review reminder" }) }, "timer: review reminder"],
    ["a batch from one thread", { title: "", json: JSON.stringify({ kind: "batch", wakes: [{ kind: "thread", thread: { name: "A" } }, { kind: "thread", thread: { name: "A" } }] }) }, "wake from A"],
    ["a batch from two", { title: "", json: JSON.stringify({ kind: "batch", wakes: [{ kind: "thread", thread: { name: "A" } }, { kind: "thread", thread: { name: "B" } }] }) }, "2 wakes"],
    ["a restart notice", { title: "The app restarted at 10:45 CDT.", json: JSON.stringify({ kind: "batch", wakes: [{ kind: "restart" }, { kind: "thread", thread: { name: "A" } }] }) }, "restart, wake from A"],
    ["anything else", { title: "", json: "not json" }, "1 wake"],
  ])("labels %s", (_n, w, want) => {
    expect(wakeLabel(w)).toBe(want);
  });

  it("leads a wake run with what woke it", () => {
    const from = (id: string, name: string, sec: number): ThreadItemView => ({ ...wake(id, sec), wake: { title: "", json: JSON.stringify({ kind: "thread", thread: { name } }) } }) as ThreadItemView;
    expect(workSummary([from("w", "Habit colour", 0), bash("1", "code-foundry ember task done t-1 x --branch b", 1)])).toBe("wake from Habit colour, closed 1 task");
    expect(workSummary([from("w1", "A", 0), from("w2", "A", 1)])).toBe("2 wakes from A");
    expect(workSummary([from("w1", "A", 0), from("w2", "B", 1)])).toBe("2 wakes");
  });
});

describe("the board", () => {
  const parent = task("t-p", { title: "Wait on threads", state: "doing", threadId: "s-a", thread: thread({ id: "s-a", name: "Daemon side", reportSummary: "Wait takes ids" }) });
  const subDone = task("t-s1", { title: "Daemon", state: "done", parentId: "t-p", doneAtMs: NOW - 5 * MIN });
  const subDoing = task("t-s2", { title: "CLI", state: "doing", parentId: "t-p", threadId: "s-b", thread: thread({ id: "s-b", reportSummary: "fixing a test" }) });
  const subTodo = task("t-s3", { title: "Skill", state: "todo", parentId: "t-p" });
  const blocked = task("t-b", { title: "Bump", state: "blocked", outcome: "needs Go 1.27", threadId: "s-c", thread: thread({ id: "s-c", status: "attention", statusReason: "finished", state: "disconnected", reportStatus: "blocked" }) });
  const next = task("t-n", { title: "Same for read" });
  const doneToday = task("t-d", { state: "done", doneAtMs: NOW - 60 * MIN, outcome: "merged" });
  const doneYesterday = task("t-y", { state: "done", doneAtMs: NOW - 24 * 60 * MIN });
  const all = [parent, subDone, subDoing, subTodo, blocked, next, doneToday, doneYesterday];

  it("sorts cards into sections, subtasks under their parent, earlier done left out", () => {
    const s = boardSections(all, NOW);
    expect(s.inProgress.map((c) => [c.task.id, c.subtasks.map((x) => x.id)])).toEqual([
      ["t-p", ["t-s1", "t-s2", "t-s3"]],
      ["t-b", []],
    ]);
    expect(s.upNext.map((c) => c.task.id)).toEqual(["t-n"]);
    expect(s.doneToday.map((c) => c.task.id)).toEqual(["t-d"]);
  });

  it("gives a card its right side and its worker rows", () => {
    const [p, b] = boardSections(all, NOW).inProgress;
    expect(p && cardMeta(p)).toEqual({ text: "1 of 3 done", tone: "muted" });
    expect(b && cardMeta(b)).toEqual({ text: "Blocked", tone: "amber" });
    expect(
      (p ? workerRows(p) : []).map((r) => [r.title, r.dot, r.meta.text, r.threadId]),
    ).toEqual([
      ["Daemon side", "doing", "Wait takes ids", "s-a"],
      ["Daemon", "done", "done", ""],
      ["CLI", "doing", "fixing a test", "s-b"],
      ["Skill", "open", "queued", ""],
    ]);
    expect((b ? workerRows(b) : []).map((r) => r.meta)).toEqual([{ text: "Blocked", tone: "amber" }]);
  });

  it("says needs you on a link while one of its workers waits on the user", () => {
    const asks = task("t-s2", { title: "CLI", state: "doing", parentId: "t-p", threadId: "s-b", thread: thread({ id: "s-b", status: "attention", statusReason: "question: which flag?" }) });
    expect(linkMeta([parent, subDone, asks], "t-p")).toEqual({ parts: ["needs you", "2 pieces", "1 working"], waiting: true });
    expect(linkMeta([parent, subDone, asks], "t-s2")).toEqual({ parts: ["needs you"], waiting: true });
  });

  it("lists a done subtask's outcome and branch, names the worker row only when it says more than the title", () => {
    const own = thread({ id: "s-o", name: "Bump wails to v3.1", state: "disconnected", status: "attention", statusReason: "finished" });
    const doneParent = task("t-dp", { title: "Bump Wails to v3.1!", state: "done", doneAtMs: NOW - MIN, threadId: "s-o", thread: own });
    const piece = task("t-dp1", { title: "Go side", state: "done", parentId: "t-dp", outcome: "Bumped; tests pass", branch: "cf/wails-go", doneAtMs: NOW - MIN });
    const dropped = task("t-dp2", { title: "Docs", state: "cancelled", parentId: "t-dp" });
    const [card] = boardSections([doneParent, piece, dropped], NOW).doneToday;
    expect((card ? workerRows(card) : []).map((r) => [r.title, r.meta.text, r.branch, r.outcome])).toEqual([
      ["Worker", "Finished", "", ""],
      ["Go side", "done", "cf/wails-go", "Bumped; tests pass"],
      ["Docs", "canceled", "", ""],
    ]);
  });

  it("puts names for the thread ids a lead's report gives", () => {
    const team = [
      { id: "s-b9fb31a8c2d1", name: "Habit colour", state: "connected" as const, status: "busy" as const, statusReason: "working", reportStatus: null, reportSummary: "", lastActivityAtMs: NOW, depth: 1 },
      { id: "s-0a1b2c3d4e5f", name: "", state: "connected" as const, status: "busy" as const, statusReason: "working", reportStatus: null, reportSummary: "", lastActivityAtMs: NOW, depth: 1 },
    ];
    const lead = task("t-ld", { title: "Six pieces", state: "doing", threadId: "s-ld", thread: thread({ id: "s-ld", name: "Lead for six pieces", status: "idle", statusReason: "waiting on 2 child threads", reportStatus: "progress", reportSummary: "2 workers started: s-b9fb31a8c2d1, s-0a1b2c3d4e5f", descendants: team, descendantsTotal: 2, descendantsWorking: 2 }) });
    const [card] = boardSections([lead], NOW).inProgress;
    expect(card && workerRows(card)[0]?.meta.text).toBe("2 workers started: Habit colour, s-0a1b2c3d4e5f");
    expect(withNames("see s-zz", new Map())).toBe("see s-zz");
  });
});

describe("the Board's layout", () => {
  const asking = (id: string, reason = "question: 404 or 422?") => thread({ id, status: "attention", statusReason: reason });
  const member = (id: string, depth: number, over: Partial<EmberTaskThreadView["descendants"][number]> = {}) =>
    withWorkerNeeds({
      id,
      name: id,
      state: "connected" as const,
      status: "busy" as const,
      statusReason: "working",
      reportStatus: null,
      reportSummary: "",
      lastActivityAtMs: NOW - MIN,
      depth,
      ...over,
    });
  const doing = task("t-doing", { state: "doing", threadId: "s-d", thread: thread({ id: "s-d" }) });
  const blocked = task("t-blocked", { state: "blocked", outcome: "no certificate", threadId: "s-b", thread: thread({ id: "s-b", state: "disconnected", status: "attention", statusReason: "finished", reportStatus: "blocked" }) });
  const asks = task("t-asks", { state: "doing", threadId: "s-a", thread: asking("s-a") });
  const parent = task("t-parent", { state: "doing" });
  const pieceAsks = task("t-piece", { state: "doing", parentId: "t-parent", threadId: "s-p", thread: asking("s-p", "permission: Bash") });
  const unlisted = task("t-lead", { state: "doing", threadId: "s-l", thread: thread({ id: "s-l", status: "idle", statusReason: "waiting on 12 child threads", descendantsWaiting: 1, descendantsTotal: 12 }) });
  const next = task("t-next");

  it("puts the cards whose threads wait on the user in Needs you, then blocked before doing, in board order", () => {
    const g = boardGroups([doing, blocked, asks, parent, pieceAsks, unlisted, next], NOW);
    expect(g.needsYou.map((c) => c.task.id)).toEqual(["t-asks", "t-parent", "t-lead"]);
    expect(g.inProgress.map((c) => c.task.id)).toEqual(["t-blocked", "t-doing"]);
    expect(g.upNext.map((c) => c.task.id)).toEqual(["t-next"]);
    // The header's counts still count Needs you as in progress.
    expect(boardSections([doing, blocked, asks, parent, pieceAsks, unlisted, next], NOW).inProgress).toHaveLength(5);
  });

  it.each([
    ["its own worker's question", { task: asks, subtasks: [] }, { worker: "s-a", question: "404 or 422?", thread: "s-a", status: "" }],
    ["a piece's permission request", { task: parent, subtasks: [pieceAsks] }, { worker: "s-p", question: "", thread: "s-p", status: "" }],
    [
      "a listed thread of a lead's team",
      { task: task("t-l2", { state: "blocked", thread: thread({ id: "s-l2", descendants: [member("s-m1", 1), member("s-m2", 2, { status: "attention", statusReason: "question: which port?" })], descendantsTotal: 2, descendantsWaiting: 1 }) }), subtasks: [] },
      { worker: "s-m2", question: "which port?", thread: "s-m2", status: "" },
    ],
    ["only the lead's count: the lead", { task: unlisted, subtasks: [] }, { worker: "", question: "", thread: "s-l", status: "" }],
    ["a budget stop: its words", { task: task("t-bud", { state: "doing", thread: asking("s-bud", "budget reached: $0.21 of $0.20") }), subtasks: [] }, { worker: "s-bud", question: "", thread: "s-bud", status: "Stopped at budget · $0.21 of $0.20" }],
    ["nothing asks", { task: doing, subtasks: [] }, null],
    ["a todo task", { task: task("t-todo", { thread: asking("s-t") }), subtasks: [] }, null],
    ["a closed piece's old question", { task: parent, subtasks: [{ ...pieceAsks, state: "done" as const }] }, null],
  ])("cardAsk: %s", (_n, card, want) => {
    expect(cardAsk(card)).toEqual(want);
  });

  it.each([
    ["one row", [0], [[false]]],
    ["three rows", [0, 0, 0], [[true], [true], [false]]],
    ["a team, then a row", [0, 1, 1, 0], [[true], [true, true], [true, false], [false]]],
    ["a team as the last rows", [0, 1, 1], [[false], [false, true], [false, false]]],
    [
      "a nested team, then more of the team, then a row",
      [0, 1, 1, 2, 1, 0],
      [[true], [true, true], [true, true], [true, true, false], [true, false], [false]],
    ],
    ["a nested team ending the card", [0, 1, 2], [[false], [false, false], [false, false, false]]],
  ])("treeRails: %s", (_n, depths, want) => {
    expect(treeRails(depths)).toEqual(want);
  });

  it("boardRows: a done piece's outcome in its row with its branch under it, capitalised states, each row's line", () => {
    const pieces = [
      task("t-p1", { title: "List", state: "done", parentId: "t-parent", outcome: "42 PRs", branch: "cf/prs", doneAtMs: NOW - MIN }),
      task("t-p2", { title: "Link", parentId: "t-parent" }),
      task("t-p3", { title: "Bump", state: "done", parentId: "t-parent", doneAtMs: NOW - MIN }),
      task("t-p4", { title: "Docs", state: "cancelled", parentId: "t-parent", outcome: "not needed" }),
    ];
    const rows = boardRows({ task: parent, subtasks: pieces });
    expect(rows.map((r) => [r.title, r.meta.text, r.branch, r.outcome, r.report, r.rails])).toEqual([
      ["List", "42 PRs", "cf/prs", "", true, [true]],
      ["Link", "Queued", "", "", false, [true]],
      ["Bump", "Done", "", "", false, [true]],
      ["Docs", "Canceled", "", "not needed", false, [false]],
    ]);
  });

  it("boardRows: a row does not repeat the card's Blocked; a piece's Blocked under a parent stays", () => {
    expect(boardRows({ task: blocked, subtasks: [] }).map((r) => r.meta.text)).toEqual([""]);
    const piece = task("t-pb", { title: "Sign", state: "blocked", parentId: "t-parent", threadId: "s-pb", thread: thread({ id: "s-pb", state: "disconnected", status: "attention", statusReason: "finished", reportStatus: "blocked" }) });
    expect(boardRows({ task: parent, subtasks: [piece] }).map((r) => r.meta.text)).toEqual(["Blocked"]);
  });

  it("boardRows: a lead's team hangs from the lead, nested deeper, capped at three levels; the lead has children", () => {
    const lead = task("t-ld", {
      state: "doing",
      threadId: "s-ld",
      thread: thread({ id: "s-ld", name: "Lead: guide", status: "idle", statusReason: "waiting on 3 child threads", descendantsTotal: 4, descendantsWorking: 3, descendants: [member("s-1", 1), member("s-2", 2), member("s-3", 5), member("s-4", 1, { reportSummary: "two left" })] }),
    });
    const rows = boardRows({ task: lead, subtasks: [] });
    expect(rows.map((r) => [r.threadId, r.depth, r.children, r.rails])).toEqual([
      ["s-ld", 0, true, [false]],
      ["s-1", 1, true, [false, true]],
      ["s-2", 2, true, [false, true, false]],
      ["s-3", 3, false, [false, true, false, false]],
      ["s-4", 1, false, [false, false]],
    ]);
    expect(rows[4]?.meta).toEqual({ text: "two left", tone: "muted" });
    expect(rows[4]?.report).toBe(true);
  });
});

describe("a lead's team", () => {
  const member = (id: string, over: Partial<EmberTaskThreadView["descendants"][number]> = {}) =>
    withWorkerNeeds({
      id,
      name: `Worker ${id}`,
      state: "connected" as const,
      status: "busy" as const,
      statusReason: "working",
      reportStatus: null,
      reportSummary: "",
      lastActivityAtMs: NOW - MIN,
      depth: 1,
      ...over,
    });
  const leadThread = thread({
    id: "s-lead",
    name: "Lead",
    status: "idle",
    statusReason: "waiting on 3 child threads",
    state: "connected",
    descendantsWorking: 2,
    descendantsWaiting: 1,
    descendantsTotal: 13,
    descendants: [
      member("s-1"),
      member("s-2", { status: "attention", statusReason: "question: which port?" }),
      member("s-3", { depth: 2, reportSummary: "half done" }),
      member("s-sub"),
    ],
  });
  const lead = task("t-l", { title: "Lead the API work", state: "doing", threadId: "s-lead", thread: leadThread });
  const sub = task("t-sub", { title: "Subtask", state: "doing", parentId: "t-l", threadId: "s-sub", thread: thread({ id: "s-sub" }) });

  it("counts a lead waiting on its team as working", () => {
    expect(workerWords(leadThread)).toEqual({ text: "Working", tone: "sky" });
  });

  it("draws the team under the lead, indented, a subtask's own worker once, the rest as +N more", () => {
    const [card] = boardSections([lead, sub], NOW).inProgress;
    expect((card ? workerRows(card) : []).map((r) => [r.key, r.title, r.dot, r.meta.text, r.depth, r.threadId])).toEqual([
      ["w:t-l", "Lead", "doing", "Working", 0, "s-lead"],
      ["d:t-l:s-1", "Worker s-1", "doing", "Working", 1, "s-1"],
      ["d:t-l:s-2", "Worker s-2", "blocked", "Needs input", 1, "s-2"],
      ["d:t-l:s-3", "Worker s-3", "doing", "half done", 2, "s-3"],
      ["d:t-l:more", "+9 more threads", "open", "", 1, ""],
      ["s:t-sub", "Subtask", "doing", "Working", 0, "s-sub"],
    ]);
  });

  it("says Needs input on a lead's card while one of its team asks", () => {
    const [card] = boardSections([lead], NOW).inProgress;
    expect(card && cardMeta(card)).toEqual({ text: "Needs input", tone: "amber" });
    const calm = task("t-l", { state: "doing", threadId: "s-lead", thread: { ...leadThread, descendantsWaiting: 0 } });
    const [c2] = boardSections([calm], NOW).inProgress;
    expect(c2 && cardMeta(c2)).toEqual({ text: "Working", tone: "sky" });
  });

  it("leaves a done task's team out", () => {
    const done = task("t-l", { state: "done", threadId: "s-lead", thread: leadThread });
    const [card] = boardSections([done], NOW).doneToday;
    expect((card ? workerRows(card) : []).map((r) => r.key)).toEqual(["w:t-l"]);
  });

  it("counts the team in the threads working, once each, and the unlisted ones by the daemon's count", () => {
    // The lead, s-1, s-3, s-sub listed (s-sub also a subtask's worker), and 2 - 3 listed = none unlisted.
    expect(workingThreads([lead, sub])).toBe(4);
    expect(headerSummary([lead, sub])).toEqual({ text: "1 needs you · 4 threads working", dot: "amber" });
    const big = task("t-big", { state: "doing", threadId: "s-big", thread: thread({ id: "s-big", descendantsWorking: 12, descendantsTotal: 12, descendants: [member("s-a"), member("s-b")] }) });
    expect(workingThreads([big])).toBe(13);
  });

  it("finds the workers waiting on the user, doing and blocked tasks only", () => {
    expect(waitingThreads([lead, sub])).toBe(1);
    const asks = thread({ id: "s-q", status: "attention", statusReason: "permission: Bash npm test" });
    expect(waitingThreads([task("t-q", { state: "doing", threadId: "s-q", thread: asks })])).toBe(1);
    expect(waitingThreads([task("t-q", { state: "blocked", threadId: "s-q", thread: asks })])).toBe(1);
    expect(waitingThreads([task("t-q", { state: "done", threadId: "s-q", thread: asks })])).toBe(0);
    // A finished worker is attention too, but asks nothing.
    expect(waitingThreads([task("t-f", { state: "doing", threadId: "s-f", thread: thread({ id: "s-f", status: "attention", statusReason: "finished" }) })])).toBe(0);
    // Unlisted waiters count from the daemon's number.
    expect(waitingThreads([task("t-u", { state: "doing", threadId: "s-u", thread: thread({ id: "s-u", descendantsWaiting: 2, descendantsTotal: 14 }) })])).toBe(2);
  });

  it("says Needs input on the pinned row while a worker waits, under Ember's own prompt or error", () => {
    const idle = { state: "disconnected" as const, status: "idle" as const, statusReason: "at prompt", statusChangedAtMs: null };
    expect(emberStatusWords(idle, { working: 1, doing: 1, waiting: 1 })).toEqual({ text: "Needs input", tone: "amber" });
    expect(emberStatusWords({ ...idle, state: "connected", status: "busy", statusReason: "working" }, { working: 1, doing: 1, waiting: 1 })).toEqual({ text: "Needs input", tone: "amber" });
    expect(emberStatusWords({ ...idle, status: "attention", statusReason: "finished" }, { working: 1, doing: 1, waiting: 1 })).toEqual({ text: "Needs input", tone: "amber" });
    expect(emberStatusWords({ ...idle, status: "error", statusReason: "crashed" }, { working: 1, doing: 1, waiting: 1 }).tone).toBe("red");
    expect(emberStatusWords({ ...idle, status: "attention", statusReason: "finished" }, { working: 1, doing: 1, waiting: 0 })).toEqual({ text: "Finished", tone: "emerald" });
    // A budget stop says so, with the amount when the reason has one.
    expect(emberStatusWords(idle, { working: 1, doing: 1, waiting: 1, waitingWords: { text: "Stopped at budget", tone: "amber" } })).toEqual({ text: "Stopped at budget", tone: "amber" });
  });

  it("names the waiting worker's task on the row, +N for more", () => {
    // s-2 (the lead's team) asks: the lead's task.
    expect(waitingTitle([lead, sub])).toBe("Lead the API work");
    expect(rowTitle([lead, sub])).toBe("Lead the API work");
    // A subtask's own worker asking is named before a lead whose team asks.
    const asks = task("t-q", { title: "Translate /profile", state: "doing", parentId: "t-l", threadId: "s-q", thread: thread({ id: "s-q", status: "attention", statusReason: "question: es or es-MX?" }) });
    expect(waitingTitle([lead, sub, asks])).toBe("Translate /profile +1");
    expect(waitingTitle([sub])).toBe("");
    expect(rowTitle([sub])).toBe("Subtask");
    expect(waitingWords([lead, sub])).toEqual({ text: "Needs input", tone: "amber" });
    expect(waitingWords([sub])).toBeNull();
  });
});

describe("blocked tasks, timers and budget stops", () => {
  const blockedLeaf = task("t-b", { title: "Bump wails", state: "blocked", threadId: "s-b", thread: thread({ id: "s-b", state: "disconnected", status: "attention", statusReason: "finished" }) });
  const parent = task("t-p", { title: "Two pieces", state: "blocked" });
  const piece = task("t-p1", { title: "Piece one", state: "blocked", parentId: "t-p" });
  const asking = task("t-a", { title: "Asks", state: "blocked", threadId: "s-a", thread: thread({ id: "s-a", status: "attention", statusReason: "question: which?" }) });

  it("counts blocked pieces, not their rolled-up parent nor one whose worker asks", () => {
    expect(blockedTasks([blockedLeaf])).toBe(1);
    expect(blockedTasks([parent, piece])).toBe(1);
    expect(blockedTasks([asking])).toBe(0);
    expect(rowTitle([parent, piece])).toBe("Piece one");
  });

  it.each([
    ["budget reached", "Stopped at budget"],
    ["budget reached: $0.21 of $0.20", "Stopped at budget · $0.21 of $0.20"],
    ["budget reached ($1.50)", "Stopped at budget · $1.50"],
  ])("words a budget stop (%s)", (reason, want) => {
    const th = thread({ status: "attention", statusReason: reason, state: "connected" });
    expect(budgetStop(th)).not.toBeNull();
    expect(workerWords(th)).toEqual({ text: want, tone: "amber" });
    expect(waitingWords([task("t-x", { state: "doing", threadId: th.id, thread: th })])).toEqual({ text: want, tone: "amber" });
  });

  // Whether a worker asks is the daemon's (needs), not its status words.
  it.each<[string, Partial<EmberTaskThreadView>, boolean]>([
    ["a question", { status: "attention", statusReason: "question: 404?" }, true],
    ["a request of the app's own", { status: "attention", statusReason: "permission: app.restart", needs: "request", needsAnswer: true }, true],
    ["a budget stop", { status: "attention", statusReason: "budget reached" }, true],
    ["a budget stop, saved for later: it needs nothing until it wakes", { status: "attention", statusReason: "budget reached", saved: true }, false],
    ["a finished turn", { status: "attention", statusReason: "finished" }, false],
    ["a status that reads as an ask, with no need", { status: "attention", statusReason: "question: 404?", needs: "done" }, false],
  ])("asks the user: %s", (_, over, want) => {
    expect(workerAsks(thread(over))).toBe(want);
  });

  it("is no budget stop for another reason", () => {
    expect(budgetStop(thread({ status: "attention", statusReason: "question: budget?" }))).toBeNull();
    expect(budgetStop(thread({ status: "busy", statusReason: "budget reached" }))).toBeNull();
  });
});

describe("idle workers and tasks waiting on Ember", () => {
  const ember = { state: "disconnected" as const, status: "idle" as const, statusReason: "at prompt", statusChangedAtMs: null };
  const reported = (over: Partial<EmberTaskThreadView> = {}) =>
    thread({ id: "s-r", state: "connected", status: "attention", statusReason: "finished", reportStatus: "done", reportSummary: "pushed cf/notes", reportAtMs: NOW - MIN, ...over });
  const toCheck = task("t-r", { title: "Notes field", state: "doing", threadId: "s-r", thread: reported() });
  const idleNoReport = task("t-i", { title: "Idle worker", state: "doing", threadId: "s-i", thread: thread({ id: "s-i", state: "disconnected", status: "idle", statusReason: "at prompt" }) });
  const busy = task("t-w", { title: "Busy worker", state: "doing", threadId: "s-w", thread: thread() });

  // What the flame and the row derive from a board: the threads working, the tasks waiting on Ember alone, the row's words and title.
  it.each([
    ["a worker on a turn", [busy], 1, 0, "working", "Working", "Busy worker"],
    ["a worker that reported done and is idle", [toCheck], 0, 1, "idle", "To check", "Notes field"],
    ["the same, its process stopped", [task("t-r", { ...toCheck, thread: reported({ state: "disconnected" }) })], 0, 1, "idle", "To check", "Notes field"],
    ["a stale bare waiting reason", [task("t-r", { ...toCheck, thread: reported({ status: "idle", statusReason: "waiting" }) })], 0, 1, "idle", "To check", "Notes field"],
    ["a worker idle without a report", [idleNoReport], 0, 0, "idle", "Worker idle", "Idle worker"],
    ["a lead waiting on its running children", [task("t-l", { title: "Lead", state: "doing", threadId: "s-l", thread: thread({ id: "s-l", status: "idle", statusReason: "waiting on 2 child threads", descendantsWorking: 2, descendantsTotal: 2 }) })], 3, 0, "working", "Working", "Lead"],
    ["a reported worker whose team still works", [task("t-l", { title: "Lead", state: "doing", threadId: "s-l", thread: reported({ id: "s-l", descendantsWorking: 1, descendantsTotal: 1 }) })], 1, 0, "working", "Working", "Lead"],
    ["one working, one to check: Working names the working one", [toCheck, busy], 1, 1, "working", "Working", "Busy worker"],
    ["a parent whose pieces all closed", [task("t-p", { title: "Two pieces", state: "doing" }), task("t-p1", { state: "done", parentId: "t-p" }), task("t-p2", { state: "cancelled", parentId: "t-p" })], 0, 1, "idle", "To check", "Two pieces"],
  ] as const)("%s", (_n, tasks, working, check, flame, words, title) => {
    expect(workingThreads(tasks)).toBe(working);
    expect(unclosedTasks(tasks)).toBe(check);
    expect(flameState(ember, workingThreads(tasks), waitingThreads(tasks))).toBe(flame);
    const doing = tasks.filter((t) => t.state === "doing").length;
    expect(emberStatusWords(ember, { working, toCheck: check, doing }).text).toBe(words);
    expect(rowTitle(tasks)).toBe(title);
  });

  it.each([
    ["reported done, idle", toCheck, "report"],
    ["reported failed, still doing", task("t-r", { ...toCheck, thread: reported({ reportStatus: "failed" }) }), "report"],
    ["archived after its report", task("t-r", { ...toCheck, thread: reported({ archived: true }) }), "report"],
    ["busy again after its report", task("t-r", { ...toCheck, thread: reported({ status: "busy", statusReason: "working" }) }), null],
    ["asking the user after its report", task("t-r", { ...toCheck, thread: reported({ statusReason: "question: which flag?" }) }), null],
    ["a team member asking", task("t-r", { ...toCheck, thread: reported({ descendantsWaiting: 1, descendantsTotal: 1 }) }), null],
    ["a progress report", task("t-r", { ...toCheck, thread: reported({ reportStatus: "progress" }) }), null],
    ["no report (or a stale one: the daemon leaves it out)", idleNoReport, null],
    ["removed", task("t-r", { ...toCheck, thread: reported({ removed: true }) }), null],
    ["blocked", task("t-r", { ...toCheck, state: "blocked" }), null],
    ["done", task("t-r", { ...toCheck, state: "done" }), null],
  ] as const)("unclosed: %s", (_n, t, want) => {
    expect(unclosed(t, [t])).toBe(want);
  });

  it("a worker whose turn just ended, with no report of its own, waits on Ember too", () => {
    const finished = task("t-f", { title: "Notes field", state: "doing", threadId: "s-r", thread: { ...reported(), reportStatus: "finished" } });
    expect(unclosed(finished, [finished])).toBe("report");
    expect(unclosedWords(finished, [finished])).toBe("Worker finished, waiting for Ember to check");
    const [card] = boardSections([finished], NOW).inProgress;
    expect(card && cardMeta(card)).toEqual({ text: "Finished", tone: "emerald" });
    expect((card ? workerRows(card) : []).map((r) => r.dot)).toEqual(["done"]);
  });

  it("reads a bare waiting reason as idle, a lead's as working", () => {
    expect(workerWords(thread({ status: "idle", statusReason: "waiting" }))).toEqual({ text: "Idle", tone: "muted" });
    expect(workerWords(thread({ state: "disconnected", status: "attention", statusReason: "finished", saved: true }))).toEqual({ text: "Saved", tone: "muted" });
    expect(workerWords(thread({ status: "idle", statusReason: "waiting on 1 child thread" }))).toEqual({ text: "Working", tone: "sky" });
    // Its request to the user stands on Ember's thread: the worker waits on the user, not on nothing.
    expect(workerWords(thread({ status: "idle", statusReason: "waiting on the user" }))).toEqual({ text: "Needs input", tone: "amber" });
  });
});

describe("worker models", () => {
  it("toggles a model, keeping the last one", () => {
    expect(toggleModel(["a", "b"], "c")).toEqual(["a", "b", "c"]);
    expect(toggleModel(["a", "b"], "a")).toEqual(["b"]);
    expect(toggleModel(["a"], "a")).toEqual(["a"]);
  });
});

describe("the Scheduled section", () => {
  const timer = (id: string, at: number | null, every = "", note = ""): EmberTimerView => ({ id, nextAtMs: at, every, note });

  it.each([
    ["a one-shot today with a note", timer("sub-1", NOW + 32 * MIN, "", "Remind the user to review the PWA branch (t-aa39dec3)"),
      { id: "sub-1", when: "3:32 PM", every: "", title: "Remind the user to review the PWA branch (t-aa39dec3)", noted: true }],
    ["a repeating one", timer("sub-2", NOW + 2 * MIN, "2m", "ping"), { id: "sub-2", when: "3:02 PM", every: "every 2m", title: "ping", noted: true }],
    ["no note", timer("sub-3", NOW + 60 * MIN), { id: "sub-3", when: "4:00 PM", every: "", title: "Reminder", noted: false }],
    ["tomorrow", timer("sub-4", NOW + 24 * 60 * MIN), { id: "sub-4", when: "Wed 3:00 PM", every: "", title: "Reminder", noted: false }],
    ["no time", timer("sub-5", null), { id: "sub-5", when: "", every: "", title: "Reminder", noted: false }],
  ])("%s", (_name, t, want) => {
    expect(timerRows([t], NOW)).toEqual([want]);
  });

  it("puts the soonest first and one without a time last", () => {
    const rows = timerRows([timer("sub-c", null), timer("sub-b", NOW + 60 * MIN), timer("sub-a", NOW + 5 * MIN)], NOW);
    expect(rows.map((r) => r.id)).toEqual(["sub-a", "sub-b", "sub-c"]);
    expect(timerRows([], NOW)).toEqual([]);
  });
});
