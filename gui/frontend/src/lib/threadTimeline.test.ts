import { describe, expect, it } from "vitest";
import { buildRows, buildTurns, decodeTimelineKey, foldingTurn, groupLabel, rowHolding, rowTurns, timelineKey, turnCostLabel, type TimelineItem, type TimelineRow, type WorkNode } from "./threadTimeline";

let n = 0;
function item(kind: TimelineItem["kind"], over: Partial<TimelineItem> = {}): TimelineItem {
  n++;
  return { id: `${kind}-${String(n)}`, kind, name: "", parentToolUseId: "", toolUseId: "", toolStatus: "", requestState: "", streaming: false, ...over };
}
const tool = (name: string, over: Partial<TimelineItem> = {}) => {
  const it = item("tool", { name, toolStatus: "done", ...over });
  return { ...it, toolUseId: over.toolUseId ?? `tu-${it.id}` };
};
const user = (id: string) => item("user", { id });
const text = (id: string) => item("text", { id });
const end = (id: string) => item("turnEnd", { id });

/** Row types with their ids, compactly. A finished turn's gutter (always its last row) is left out: `gutters` and its own tests check it. */
function shape(rows: readonly TimelineRow[]): string[] {
  return rows.flatMap((r) => (r.type === "gutter" ? [] : [r])).map((r) => {
    switch (r.type) {
      case "group":
        return `group(${r.names.join(",")})`;
      case "thinking":
        return `thinking(${String(r.ids.length)})`;
      case "tool":
        return r.children.length > 0 ? `tool:${r.name}[${shape(r.children).join(" ")}]` : `tool:${r.name}${r.permissionId ? "+perm" : ""}`;
      case "text":
        return r.final ? `final:${r.id}` : `text:${r.id}`;
      case "header":
        return r.id ? `header${r.folded ? `(folded ${String(r.steps)})` : ""}` : `live(${r.since},${String(r.steps)})`;
      case "note":
        return `note:${r.kind}`;
      case "strip":
        return `strip(${String(r.steps)})[${shape(r.nodes).join(" ")}]`;
      case "setup":
        return `setup${r.folded ? "(folded)" : ""}`;
      case "workers":
        return `workers(${r.lines.map((l) => l.id).join(",")})`;
      case "changes":
        return `changes(${r.ids.join(",")})`;
      default:
        return `${r.type}:${r.id}`;
    }
  });
}

const open = { fold: () => undefined, working: false };
/** Every turn unfolded by the user: the whole structure of finished turns. */
const expanded = { fold: () => false, working: false };

describe("groupLabel", () => {
  it.each([
    [["Read", "Read", "Read", "Grep", "Glob"], "Read 3 files, searched code 2 times"],
    [["Read", "Read", "Grep"], "Read 2 files, searched code once"],
    [["Grep", "Grep"], "Searched code 2 times"],
    [["Read", "LS"], "Read 2 files"],
    [["Read"], "Read 1 file"],
  ])("%j → %s", (names, want) => {
    expect(groupLabel(names)).toBe(want);
  });
});

describe("buildTurns / buildRows", () => {
  it("groups consecutive reads and searches, absorbing thinking between them but not after", () => {
    const items = [user("u1"), item("thinking"), tool("Read"), item("thinking"), tool("Grep"), tool("Read"), item("thinking"), tool("Bash"), text("t1"), end("e1")];
    const rows = buildRows(buildTurns(items), expanded);
    expect(shape(rows)).toEqual(["user:u1", "header", "thinking(1)", "group(Read,Grep,Read)", "thinking(1)", "tool:Bash", "final:t1"]);
  });

  it("a lone read stays a tool row; consecutive thinking merges", () => {
    const items = [user("u1"), item("thinking"), item("thinking"), tool("Read"), tool("Edit"), text("t1")];
    expect(shape(buildRows(buildTurns(items), open))).toEqual(["user:u1", "thinking(2)", "tool:Read", "tool:Edit", "final:t1"]);
  });

  it("nests a subagent's items under its Agent row, grouped the same way", () => {
    const agent = tool("Agent", { toolUseId: "tu-agent" });
    const items = [
      user("u1"),
      agent,
      tool("Read", { parentToolUseId: "tu-agent" }),
      tool("Read", { parentToolUseId: "tu-agent" }),
      tool("Bash", { parentToolUseId: "tu-agent" }),
      item("text", { id: "sub", parentToolUseId: "tu-agent" }),
      text("t1"),
    ];
    expect(shape(buildRows(buildTurns(items), open))).toEqual(["user:u1", "tool:Agent[group(Read,Read) tool:Bash text:sub]", "final:t1"]);
  });

  it("an item whose parent is unknown stays at the top level", () => {
    const items = [user("u1"), tool("Bash", { parentToolUseId: "tu-gone" })];
    expect(shape(buildRows(buildTurns(items), open))).toEqual(["user:u1", "tool:Bash"]);
  });

  it("hides AskUserQuestion's call behind its question; a permission annotates its tool", () => {
    const bash = tool("Bash", { toolUseId: "tu-b", toolStatus: "running" });
    const items = [
      user("u1"),
      tool("AskUserQuestion", { toolUseId: "tu-q" }),
      item("question", { id: "q1", toolUseId: "tu-q", requestState: "allowed" }),
      bash,
      item("permission", { id: "p1", toolUseId: "tu-b", name: "Bash", requestState: "pending" }),
      item("permission", { id: "p2", toolUseId: "", name: "Write", requestState: "denied" }),
    ];
    expect(shape(buildRows(buildTurns(items), open))).toEqual(["user:u1", "question:q1", "tool:Bash+perm", "permission:p2"]);
  });

  it("a read waiting on a permission is not grouped (its row shows the wait)", () => {
    const items = [user("u1"), tool("Read"), tool("Read", { toolUseId: "tu-r" }), item("permission", { toolUseId: "tu-r", requestState: "pending" })];
    expect(shape(buildRows(buildTurns(items), open))).toEqual(["user:u1", "tool:Read", "tool:Read+perm"]);
  });

  it("folds every finished turn, the latest included, under its header; the reply and the notes stay", () => {
    const items = [
      user("u1"),
      item("thinking"),
      tool("Read"),
      tool("Read"),
      text("mid"),
      tool("Edit"),
      item("error", { id: "err" }),
      text("a1"),
      item("thinking"),
      text("a2"),
      end("e1"),
      user("u2"),
      tool("Bash"),
      text("b1"),
      end("e2"),
    ];
    const turns = buildTurns(items);
    expect(turns.map((t) => t.key)).toEqual(["u1", "u2"]);
    const rows = buildRows(turns, open);
    // The text before the reply (mid) folds with the work.
    expect(shape(rows)).toEqual(["user:u1", "header(folded 4)", "note:error", "final:a1", "final:a2", "user:u2", "header(folded 1)", "final:b1"]);
    expect(rows.flatMap((r) => (r.type === "header" ? [r.finals] : []))).toEqual([["a1", "a2"], ["b1"]]);
    // Every finished turn's header counts its steps (open or folded) and carries its turn_end.
    expect(rows.flatMap((r) => (r.type === "header" ? [[r.key, r.id, r.turn, r.steps, r.folded]] : []))).toEqual([
      ["h:u1", "e1", "u1", 4, true],
      ["h:u2", "e2", "u2", 1, true],
    ]);
    // No text row copies: the turn's gutter does, all of its reply.
    expect(rows.flatMap((r) => (r.type === "text" ? [r.answer] : []))).toEqual(["", "", ""]);
    expect(rows.flatMap((r) => (r.type === "gutter" ? [r.reply] : []))).toEqual(["a1\na2", "b1"]);
    // The user's choice wins both ways: the latest turn reopened, then an older one.
    expect(shape(buildRows(turns, { fold: (k) => (k === "u2" ? false : undefined), working: false }))).toEqual([
      "user:u1",
      "header(folded 4)",
      "note:error",
      "final:a1",
      "final:a2",
      "user:u2",
      "header",
      "tool:Bash",
      "final:b1",
    ]);
    const fold = (k: string) => (k === "u1" ? false : k === "u2" ? true : undefined);
    expect(shape(buildRows(turns, { fold, working: false }))).toEqual([
      "user:u1",
      "header",
      "thinking(1)",
      "group(Read,Read)",
      "text:mid",
      "tool:Edit",
      "note:error",
      "final:a1",
      "thinking(1)",
      "final:a2",
      "user:u2",
      "header(folded 1)",
      "final:b1",
    ]);
  });

  it("the running turn never folds; it folds the moment it ends", () => {
    const items = [user("u1"), tool("Bash"), text("a"), end("e1"), user("u2"), tool("Read")];
    expect(shape(buildRows(buildTurns(items), { fold: () => undefined, working: true }))).toEqual(["user:u1", "header(folded 1)", "final:a", "user:u2", "live(u2,1)", "tool:Read"]);
    // The running turn has no turn_end, so no user choice: it stays open whatever fold says.
    expect(shape(buildRows(buildTurns(items), { fold: () => true, working: true })).slice(3)).toEqual(["user:u2", "live(u2,1)", "tool:Read"]);
    // Nothing runs after a turn_end: no live header even when the thread says busy, and
    // the just-finished (latest) turn is folded.
    expect(shape(buildRows(buildTurns(items.slice(0, 4)), { fold: () => undefined, working: true }))).toEqual(["user:u1", "header(folded 1)", "final:a"]);
  });

  it("a turn that ended while the list was scrolled up stays open (deferred); the user's choice still wins", () => {
    const items = [user("u1"), tool("Bash"), text("a"), end("e1"), user("u2"), tool("Edit"), text("b"), end("e2")];
    const turns = buildTurns(items);
    const deferred = (e: string) => e === "e2";
    // Only the deferred turn stays open: the header reads as finished (not live), its work shows.
    expect(shape(buildRows(turns, { fold: () => undefined, deferred, working: false }))).toEqual(["user:u1", "header(folded 1)", "final:a", "user:u2", "header", "tool:Edit", "final:b"]);
    // A click on its header folds it all the same.
    expect(shape(buildRows(turns, { fold: (k) => (k === "u2" ? true : undefined), deferred, working: false })).slice(3)).toEqual(["user:u2", "header(folded 1)", "final:b"]);
    // Re-pinned (no deferral): the default, folded.
    expect(shape(buildRows(turns, { fold: () => undefined, deferred: () => false, working: false })).slice(3)).toEqual(["user:u2", "header(folded 1)", "final:b"]);
    // A running turn has no turn_end to defer: open and live as before.
    expect(shape(buildRows(buildTurns(items.slice(0, 7)), { fold: () => undefined, deferred, working: true })).slice(3)).toEqual(["user:u2", "live(u2,1)", "tool:Edit", "final:b"]);
  });

  it("the live header becomes the finished one in place: same row key, same position", () => {
    const running = [user("u1"), user("u2"), tool("Bash"), tool("Edit"), text("a")];
    const live = buildRows(buildTurns(running), { fold: () => undefined, working: true });
    expect(shape(live)).toEqual(["user:u1", "user:u2", "live(u2,2)", "tool:Bash", "tool:Edit", "final:a"]);
    const done = buildRows(buildTurns([...running, end("e1")]), { fold: () => undefined, working: true });
    expect(shape(done)).toEqual(["user:u1", "user:u2", "header(folded 2)", "final:a"]);
    expect(live[2]?.key).toBe("h:u1");
    expect(done[2]?.key).toBe("h:u1");
    // A running turn's text has no copy action yet: the answer may still grow.
    expect(live.flatMap((r) => (r.type === "text" ? [r.answer] : []))).toEqual([""]);
    // A turn still starting (only its message) shows the live header too.
    expect(shape(buildRows(buildTurns([user("u1")]), { fold: () => undefined, working: true }))).toEqual(["user:u1", "live(u1,0)"]);
  });

  it("no live header while a request waits (working is false); a turn Claude starts itself counts from its first item", () => {
    const items = [user("u1"), tool("Bash", { toolUseId: "tu-b", toolStatus: "running" }), item("permission", { toolUseId: "tu-b", requestState: "pending" })];
    expect(shape(buildRows(buildTurns(items), open))).toEqual(["user:u1", "tool:Bash+perm"]);
    const woke = [user("u1"), text("a"), end("e1"), tool("Bash", { id: "w1" })];
    expect(shape(buildRows(buildTurns(woke), { fold: () => undefined, working: true }))).toEqual(["user:u1", "header(folded 0)", "final:a", "live(w1,1)", "tool:Bash"]);
  });

  it("consecutive user messages share a turn; items before any user message form one", () => {
    const items = [item("commandOutput", { id: "c0" }), end("e0"), user("u1"), user("u2"), text("a")];
    const turns = buildTurns(items);
    expect(turns.map((t) => [t.key, t.user])).toEqual([
      ["c0", []],
      ["u1", ["u1", "u2"]],
    ]);
  });

  it("a restart's note between turns stays apart: the next message starts a turn, not a steer", () => {
    const items = [user("u1"), text("a"), end("e1"), item("commandOutput", { id: "r" }), user("u2"), text("b"), end("e2")];
    const turns = buildTurns(items);
    expect(turns.map((t) => [t.key, t.user, t.end])).toEqual([
      ["u1", ["u1"], "e1"],
      ["r", [], ""],
      ["u2", ["u2"], "e2"],
    ]);
    expect(shape(buildRows(turns, { fold: () => undefined, working: false }))).toEqual(["user:u1", "header(folded 0)", "final:a", "note:commandOutput", "user:u2", "header(folded 0)", "final:b"]);
  });

  it("a system note stands alone between turns: the copied history folds above it, the fork's turns follow", () => {
    const items = [user("u1"), tool("Bash"), text("a"), end("e1"), item("note", { id: "n" }), user("u2"), text("b")];
    const turns = buildTurns(items);
    expect(turns.map((t) => [t.key, t.end])).toEqual([
      ["u1", "e1"],
      ["n", ""],
      ["u2", ""],
    ]);
    expect(shape(buildRows(turns, { fold: () => undefined, working: true }))).toEqual(["user:u1", "header(folded 1)", "final:a", "system:n", "user:u2", "live(u2,0)", "final:b"]);
  });

  it("a fork's note ends the copied turn that was cut short; a fork with nothing else shows the note (no header of its own), then a live header while it starts", () => {
    const cut = [user("u1"), tool("Bash"), item("note", { id: "note-fork-p" })];
    expect(buildTurns(cut).map((t) => t.key)).toEqual(["u1", "note-fork-p"]);
    expect(shape(buildRows(buildTurns(cut), open))).toEqual(["user:u1", "tool:Bash", "system:note-fork-p"]);
    expect(shape(buildRows(buildTurns([item("note", { id: "n" })]), open))).toEqual(["system:n"]);
    expect(shape(buildRows(buildTurns([item("note", { id: "n" })]), { fold: () => undefined, working: true }))).toEqual(["system:n", "live(,0)"]);
  });

  it("a note that arrives mid-turn stays in that turn's body: one turn, the note kept when it folds, the answer still final", () => {
    const items = [user("u1"), tool("Bash"), item("note", { id: "n" }), tool("Edit"), text("a"), end("e1")];
    const turns = buildTurns(items);
    expect(turns.map((t) => [t.key, t.user, t.end])).toEqual([["u1", ["u1"], "e1"]]);
    expect(shape(buildRows(turns, expanded))).toEqual(["user:u1", "header", "tool:Bash", "system:n", "tool:Edit", "final:a"]);
    expect(shape(buildRows(turns, open))).toEqual(["user:u1", "header(folded 2)", "system:n", "final:a"]);
    // After the answer (a forward noted while Claude wraps up): the answer stays final.
    const late = buildRows(buildTurns([user("u1"), tool("Bash"), text("a"), item("note", { id: "n" }), end("e1")]), open);
    expect(shape(late)).toEqual(["user:u1", "header(folded 1)", "final:a", "system:n"]);
    expect(late.flatMap((r) => (r.type === "header" ? [r.finals] : []))).toEqual([["a"]]);
  });

  it("while the turn runs, a note keeps it open: the live header stays, and a message after the note is a steer", () => {
    const items = [user("u1"), tool("Bash"), item("note", { id: "n" }), user("s1")];
    expect(buildTurns(items).map((t) => [t.key, t.user])).toEqual([["u1", ["u1"]]]);
    expect(shape(buildRows(buildTurns(items), { fold: () => undefined, working: true }))).toEqual(["user:u1", "live(u1,1)", "tool:Bash", "system:n", "steer:s1"]);
    // A note right after the message (nothing else yet) is in the turn too.
    expect(shape(buildRows(buildTurns([user("u1"), item("note", { id: "n" }), user("s1")]), { fold: () => undefined, working: true }))).toEqual(["user:u1", "live(u1,0)", "system:n", "steer:s1"]);
  });

  it("a note after a process that ended (an error) is in that turn; the next message starts a turn", () => {
    const items = [user("u1"), item("error", { id: "err" }), item("note", { id: "n" }), user("u2"), text("b")];
    expect(buildTurns(items).map((t) => [t.key, t.user])).toEqual([
      ["u1", ["u1"]],
      ["u2", ["u2"]],
    ]);
  });

  it("a note after an error that follows a finished turn is not in a turn (the daemon's openTurn agrees): it stands alone", () => {
    const items = [user("u1"), text("a"), end("e1"), item("error", { id: "err" }), item("note", { id: "n" }), user("u2"), text("b")];
    expect(buildTurns(items).map((t) => [t.key, t.user, t.body.length])).toEqual([
      ["u1", ["u1"], 1],
      ["err", [], 1],
      ["n", [], 1],
      ["u2", ["u2"], 1],
    ]);
  });

  it("a message sent while the turn runs is a steer inside it: one turn, one header, the steer stays when it folds", () => {
    const items = [user("u1"), tool("Bash"), user("s1"), tool("Bash"), text("a"), end("e1")];
    const turns = buildTurns(items);
    expect(turns.map((t) => [t.key, t.user, t.end])).toEqual([["u1", ["u1"], "e1"]]);
    expect(shape(buildRows(turns, expanded))).toEqual(["user:u1", "header", "tool:Bash", "steer:s1", "tool:Bash", "final:a"]);
    const rows = buildRows(turns, open);
    expect(shape(rows)).toEqual(["user:u1", "header(folded 2)", "steer:s1", "final:a"]);
    // Steps are the work rows only; the finals are the final text.
    expect(rows.flatMap((r) => (r.type === "header" ? [[r.steps, r.finals]] : []))).toEqual([[2, ["a"]]]);
  });

  it("while it runs, the steer sits in the open turn and the live header counts from the turn's message", () => {
    const items = [user("u1"), tool("Bash"), user("s1")];
    expect(shape(buildRows(buildTurns(items), { fold: () => undefined, working: true }))).toEqual(["user:u1", "live(u1,1)", "tool:Bash", "steer:s1"]);
  });

  it("a steer then an interrupt: the turn_end after the steer closes the whole turn", () => {
    const items = [user("u1"), tool("Bash"), user("s1"), tool("Bash", { toolStatus: "error" }), end("e1"), user("u2"), text("b"), end("e2")];
    const turns = buildTurns(items);
    expect(turns.map((t) => [t.key, t.end])).toEqual([
      ["u1", "e1"],
      ["u2", "e2"],
    ]);
    const rows = buildRows(turns, open);
    expect(shape(rows)).toEqual(["user:u1", "header(folded 2)", "steer:s1", "user:u2", "header(folded 0)", "final:b"]);
    // Interrupted with no final text: nothing to copy.
    expect(rows.flatMap((r) => (r.type === "header" ? [r.finals] : []))).toEqual([[], ["b"]]);
  });

  it("two steers stay in order in one turn", () => {
    const items = [user("u1"), item("thinking"), tool("Edit"), user("s1"), tool("Bash"), user("s2"), text("a"), end("e1")];
    const turns = buildTurns(items);
    expect(turns).toHaveLength(1);
    expect(shape(buildRows(turns, expanded))).toEqual(["user:u1", "header", "thinking(1)", "tool:Edit", "steer:s1", "tool:Bash", "steer:s2", "final:a"]);
    expect(shape(buildRows(turns, open))).toEqual(["user:u1", "header(folded 3)", "steer:s1", "steer:s2", "final:a"]);
  });

  it("a folded turn shows only its reply; the text before it folds with the work, in order, and text is no step (turn-gutter)", () => {
    const items = [user("u1"), text("t1"), tool("Bash"), text("t2"), tool("Edit"), text("t3"), end("e1")];
    const rows = buildRows(buildTurns(items), open);
    expect(shape(rows)).toEqual(["user:u1", "header(folded 2)", "final:t3"]);
    expect(rows.flatMap((r) => (r.type === "header" ? [r.finals] : []))).toEqual([["t3"]]);
    // Folded by the reader: the same; unfolded: the work comes back between the texts.
    expect(shape(buildRows(buildTurns(items), { fold: () => true, working: false }))).toEqual(shape(rows));
    expect(shape(buildRows(buildTurns(items), expanded))).toEqual(["user:u1", "header", "text:t1", "tool:Bash", "text:t2", "tool:Edit", "final:t3"]);
  });

  it("a steer followed by the final text: the text after it is the turn's answer", () => {
    const items = [user("u1"), text("mid"), tool("Bash"), user("s1"), text("a1"), item("thinking"), text("a2"), end("e1")];
    const rows = buildRows(buildTurns(items), open);
    expect(shape(rows)).toEqual(["user:u1", "header(folded 2)", "steer:s1", "final:a1", "final:a2"]);
    expect(rows.flatMap((r) => (r.type === "header" ? [r.finals] : []))).toEqual([["a1", "a2"]]);
    // A steer right before the turn_end does not make earlier text final; that last text is still the reply the fold leaves.
    const late = buildRows(buildTurns([user("u1"), tool("Bash"), text("a"), user("s1"), end("e1")]), open);
    expect(shape(late)).toEqual(["user:u1", "header(folded 1)", "text:a", "steer:s1"]);
    expect(late.flatMap((r) => (r.type === "gutter" ? [r.reply] : []))).toEqual(["a"]);
  });

  it("a message after a turn_end, a fork's note or a process that ended (an error) starts a turn", () => {
    const items = [
      user("u1"),
      text("a"),
      end("e1"),
      user("u2"),
      tool("Bash"),
      item("note", { id: "note-fork-p" }),
      user("u3"),
      tool("Bash"),
      item("error", { id: "err" }),
      user("u4"),
      text("d"),
    ];
    expect(buildTurns(items).map((t) => [t.key, t.user])).toEqual([
      ["u1", ["u1"]],
      ["u2", ["u2"]],
      ["note-fork-p", []],
      ["u3", ["u3"]],
      ["u4", ["u4"]],
    ]);
  });

  it("an empty thread has no rows, and a starting one only a live header", () => {
    expect(buildRows(buildTurns([]), open)).toEqual([]);
    expect(shape(buildRows(buildTurns([]), { fold: () => undefined, working: true }))).toEqual(["live(,0)"]);
  });
});

describe("live tool strip (stripRuns)", () => {
  /** The live turn with strips on. */
  const live = { fold: () => undefined, working: true, strips: true };
  const strips = (rows: readonly TimelineRow[]) => rows.filter((r): r is Extract<WorkNode, { type: "strip" }> => r.type === "strip");

  // The live header's count is the turn's (thinking included, text not); a strip's counts tools and groups only.
  it.each<[string, () => TimelineItem[], string[]]>([
    [
      "text breaks a run; each run of two steps or more is one strip",
      () => [user("u1"), tool("Bash"), tool("Edit"), text("a"), tool("Bash"), tool("Write"), tool("Bash")],
      ["user:u1", "live(u1,5)", "strip(2)[tool:Bash tool:Edit]", "text:a", "strip(3)[tool:Bash tool:Write tool:Bash]"],
    ],
    ["a run of one step is not stripped", () => [user("u1"), tool("Bash"), text("a"), tool("Edit")], ["user:u1", "live(u1,2)", "tool:Bash", "text:a", "tool:Edit"]],
    [
      "thinking is absorbed into a run but is no step: one step and thinking stay rows",
      () => [user("u1"), item("thinking"), tool("Bash"), item("thinking"), text("a"), item("thinking"), tool("Bash"), tool("Edit"), item("thinking")],
      ["user:u1", "live(u1,7)", "thinking(1)", "tool:Bash", "thinking(1)", "text:a", "strip(2)[thinking(1) tool:Bash tool:Edit thinking(1)]"],
    ],
    [
      "a group and an Agent count as one step each",
      () => [user("u1"), tool("Read"), tool("Grep"), tool("Read"), tool("Agent", { toolUseId: "tu-ag" }), tool("Bash", { parentToolUseId: "tu-ag" }), tool("Bash", { parentToolUseId: "tu-ag" })],
      ["user:u1", "live(u1,2)", "strip(2)[group(Read,Grep,Read) tool:Agent[tool:Bash tool:Bash]]"],
    ],
    [
      "a steer breaks a run",
      () => [user("u1"), tool("Bash"), tool("Edit"), user("s1"), tool("Bash"), tool("Bash")],
      ["user:u1", "live(u1,4)", "strip(2)[tool:Bash tool:Edit]", "steer:s1", "strip(2)[tool:Bash tool:Bash]"],
    ],
    [
      "a tool with a permission request breaks out; the next call starts a new run",
      () => [
        user("u1"),
        tool("Bash"),
        tool("Edit"),
        tool("Bash", { toolUseId: "tu-p", toolStatus: "running" }),
        item("permission", { id: "p1", toolUseId: "tu-p", name: "Bash", requestState: "denied" }),
        tool("Bash"),
        tool("Bash"),
      ],
      ["user:u1", "live(u1,5)", "strip(2)[tool:Bash tool:Edit]", "tool:Bash+perm", "strip(2)[tool:Bash tool:Bash]"],
    ],
    [
      "a permission row (denied before the tool ran) and a question break the run",
      () => [
        user("u1"),
        tool("Bash"),
        tool("Bash"),
        item("permission", { id: "p2", toolUseId: "", name: "Write", requestState: "denied" }),
        tool("Bash"),
        tool("Bash"),
        tool("AskUserQuestion", { toolUseId: "tu-q" }),
        item("question", { id: "q1", toolUseId: "tu-q", requestState: "allowed" }),
        tool("Bash"),
        tool("Bash"),
      ],
      ["user:u1", "live(u1,8)", "strip(2)[tool:Bash tool:Bash]", "permission:p2", "strip(2)[tool:Bash tool:Bash]", "question:q1", "strip(2)[tool:Bash tool:Bash]"],
    ],
    [
      "a failed tool stays inside the strip",
      () => [user("u1"), tool("Bash", { toolStatus: "error" }), tool("Bash")],
      ["user:u1", "live(u1,2)", "strip(2)[tool:Bash tool:Bash]"],
    ],
    [
      "a note breaks a run",
      () => [user("u1"), tool("Bash"), tool("Bash"), item("compaction"), tool("Bash"), tool("Bash")],
      ["user:u1", "live(u1,4)", "strip(2)[tool:Bash tool:Bash]", "note:compaction", "strip(2)[tool:Bash tool:Bash]"],
    ],
  ])("%s", (_, items, want) => {
    expect(shape(buildRows(buildTurns(items()), live))).toEqual(want);
  });

  it("the latest step is the last tool or group, never thinking", () => {
    const items = [user("u1"), tool("Bash", { id: "b1" }), tool("Read", { id: "r1" }), tool("Grep", { id: "g1" }), item("thinking")];
    const [s] = strips(buildRows(buildTurns(items), live));
    expect(s?.latest).toMatchObject({ type: "group", ids: ["r1", "g1"] });
    expect(s?.steps).toBe(2);
  });

  it("the expanded state's key is the run's first item and holds while the run grows (a lone Read turning into a group included)", () => {
    const items = [user("u1"), text("a"), tool("Read", { id: "r1" }), tool("Bash", { id: "b1" })];
    const keyOf = (its: TimelineItem[]) => strips(buildRows(buildTurns(its), live)).map((r) => r.expandKey);
    expect(keyOf(items)).toEqual(["strip:r1"]);
    expect(keyOf([...items, tool("Edit")])).toEqual(["strip:r1"]);
    // The first node changes from a tool row to a group: the key stays its first item.
    const reads = [user("u1"), tool("Read", { id: "r2" }), tool("Read"), tool("Bash")];
    expect(keyOf(reads)).toEqual(["strip:r2"]);
    const thinkingFirst = [user("u1"), item("thinking", { id: "th1" }), tool("Bash"), tool("Bash")];
    expect(keyOf(thinkingFirst)).toEqual(["strip:th1"]);
    expect(keyOf([...thinkingFirst, item("thinking"), tool("Bash")])).toEqual(["strip:th1"]);
  });

  it("the row key is the first node's, so that node's row takes the strip's place when the turn ends", () => {
    const running = [user("u1"), text("a"), item("thinking", { id: "th1" }), tool("Bash", { id: "b1" }), tool("Edit", { id: "e1" })];
    const live1 = buildRows(buildTurns(running), live);
    expect(strips(live1).map((r) => r.key)).toEqual(["th:th1"]);
    const done = buildRows(buildTurns([...running, text("b"), end("x")]), { fold: () => false, working: false, strips: false });
    expect(done.map((r) => r.key)).toContain("th:th1");
    expect(strips(buildRows(buildTurns([user("u1"), tool("Bash", { id: "b2" }), tool("Bash")]), live)).map((r) => r.key)).toEqual(["b2"]);
  });

  it("stays on while a request waits (working is false); only the open turn gets strips", () => {
    const items = [user("u1"), tool("Bash"), tool("Bash"), text("a"), end("e1"), user("u2"), tool("Bash"), tool("Edit"), tool("Bash", { toolUseId: "tu-p", toolStatus: "running" }), item("permission", { toolUseId: "tu-p", requestState: "pending" })];
    const rows = buildRows(buildTurns(items), { fold: () => false, working: false, strips: true });
    expect(shape(rows)).toEqual(["user:u1", "header", "tool:Bash", "tool:Bash", "final:a", "user:u2", "strip(2)[tool:Bash tool:Edit]", "tool:Bash+perm"]);
  });

  it("finished turns, a turn without strips on, and the subagent's nested rows are unchanged", () => {
    const running = [user("u1"), tool("Bash"), tool("Edit"), text("a"), tool("Agent", { toolUseId: "tu-ag" }), tool("Bash", { parentToolUseId: "tu-ag" }), tool("Bash", { parentToolUseId: "tu-ag" }), tool("Bash")];
    expect(shape(buildRows(buildTurns(running), { fold: () => undefined, working: true }))).toEqual(["user:u1", "live(u1,4)", "tool:Bash", "tool:Edit", "text:a", "tool:Agent[tool:Bash tool:Bash]", "tool:Bash"]);
    const done = buildTurns([...running, text("b"), end("e1")]);
    for (const fold of [() => undefined, () => false]) {
      expect(buildRows(done, { fold, working: true, strips: true })).toEqual(buildRows(done, { fold, working: true }));
    }
    expect(shape(buildRows(done, { fold: () => false, working: false, strips: true }))).toEqual([
      "user:u1",
      "header",
      "tool:Bash",
      "tool:Edit",
      "text:a",
      "tool:Agent[tool:Bash tool:Bash]",
      "tool:Bash",
      "final:b",
    ]);
  });
});

describe("timelineKey", () => {
  it("round-trips", () => {
    const it = tool("Bash", { parentToolUseId: "p", requestState: "pending", streaming: true, page: "" });
    expect(decodeTimelineKey(timelineKey(it))).toEqual(it);
    const page = item("html", { page: "/Users/dev/repo/docs/a.html" });
    expect(decodeTimelineKey(timelineKey(page))).toEqual(page);
  });
});

describe("turnCostLabel", () => {
  it.each([
    [1.5, "$1.50"],
    [0.0123, "$0.01"],
    [0.005, "$0.01"],
    [0.0049, "<$0.01"],
    [0.00001, "<$0.01"],
    [0, ""],
    [-0.2, ""],
    [Number.NaN, ""],
    [null, ""],
  ])("%s → %s", (usd, want) => {
    expect(turnCostLabel(usd)).toBe(want);
  });
});

describe("theme cards (theme items)", () => {
  it("stay in a folded turn, are no step, and break a live strip's run", () => {
    const items = [user("u1"), tool("Bash"), item("theme", { id: "c" }), text("a"), end("e1")];
    expect(shape(buildRows(buildTurns(items), open))).toEqual(["user:u1", "header(folded 1)", "theme:c", "final:a"]);
    const live = [user("u1"), tool("Bash"), tool("Write"), item("theme", { id: "c" }), tool("Bash"), tool("Read", { toolStatus: "running" })];
    expect(shape(buildRows(buildTurns(live), { fold: () => undefined, working: true, strips: true }))).toEqual([
      "user:u1",
      "live(u1,4)",
      "strip(2)[tool:Bash tool:Write]",
      "theme:c",
      "strip(2)[tool:Bash tool:Read]",
    ]);
  });

  it("saved between turns: no turn of their own, and the next message starts one", () => {
    const items = [user("u1"), end("e1"), item("theme", { id: "c" }), user("u2"), text("b"), end("e2")];
    expect(shape(buildRows(buildTurns(items), open))).toEqual(["user:u1", "header(folded 0)", "theme:c", "user:u2", "header(folded 0)", "final:b"]);
  });
});

describe("changes (changes items)", () => {
  it("come under the reply once the turn ends, above its gutter, and are no step", () => {
    const items = [user("u1"), tool("Bash"), item("changes", { id: "c" }), tool("Bash"), text("a"), end("e1")];
    const rows = buildRows(buildTurns(items), open);
    expect(shape(rows)).toEqual(["user:u1", "header(folded 2)", "final:a", "changes(c)"]);
    expect(rows.slice(-2).map((r) => r.type)).toEqual(["changes", "gutter"]);
    expect(rowHolding(rows, "c")?.key).toBe("c:u1");
  });

  it("wait for the turn's end while it runs, so that nothing moves what the user reads", () => {
    const items = [user("u1"), tool("Bash"), item("changes", { id: "c" }), tool("Read", { toolStatus: "running" })];
    expect(shape(buildRows(buildTurns(items), { fold: () => undefined, working: true }))).not.toContain("changes(c)");
    // A turn that ended with no turn_end (its process stopped) is not the open one.
    expect(shape(buildRows(buildTurns(items), open))).toContain("changes(c)");
  });

  it("made between turns (a page's own act) join the last turn's row; the next message starts a turn", () => {
    const items = [user("u1"), item("changes", { id: "c1" }), text("a"), end("e1"), item("changes", { id: "c2" }), user("u2"), text("b"), end("e2")];
    expect(shape(buildRows(buildTurns(items), open))).toEqual(["user:u1", "header(folded 0)", "final:a", "changes(c1,c2)", "user:u2", "header(folded 0)", "final:b"]);
  });

  it("before any turn: a row of their own", () => {
    expect(shape(buildRows(buildTurns([item("changes", { id: "c" })]), open))).toEqual(["changes(c)"]);
  });
});

describe("inline pages (html items)", () => {
  it("stay in a folded turn as they are; no step", () => {
    const items = [user("u1"), tool("Write"), item("html", { id: "h" }), text("a"), end("e1")];
    expect(shape(buildRows(buildTurns(items), open))).toEqual(["user:u1", "header(folded 1)", "html:h", "final:a"]);
    expect(shape(buildRows(buildTurns(items), expanded))).toEqual(["user:u1", "header", "tool:Write", "html:h", "final:a"]);
  });

  it("are the same node whatever the turn's fold: by default at its end, by the reader, or unfolded (thread-fold-5-text-and-html)", () => {
    const items = [user("u1"), tool("Write"), item("html", { id: "h" }), text("a"), end("e1")];
    const node = (fold: () => boolean | undefined) => buildRows(buildTurns(items), { fold, working: false }).find((r) => r.type === "html");
    const want = { type: "html", key: "h", id: "h", page: "" };
    expect(node(() => undefined)).toEqual(want);
    expect(node(() => true)).toEqual(want);
    expect(node(() => false)).toEqual(want);
  });

  it("break a live strip's run and show on their own", () => {
    const items = [user("u1"), tool("Bash"), tool("Write"), item("html", { id: "h" }), tool("Bash"), tool("Read", { toolStatus: "running" })];
    const rows = buildRows(buildTurns(items), { fold: () => undefined, working: true, strips: true });
    expect(shape(rows)).toEqual(["user:u1", "live(u1,4)", "strip(2)[tool:Bash tool:Write]", "html:h", "strip(2)[tool:Bash tool:Read]"]);
  });

  it("do not end the answer: text after a page is the final text", () => {
    const items = [user("u1"), text("before"), item("html", { id: "h" }), text("after"), end("e1")];
    expect(shape(buildRows(buildTurns(items), open))).toEqual(["user:u1", "header(folded 0)", "html:h", "final:after"]);
  });

  it("shown between turns: no turn, no header, never folded (inline-html-2-fixes)", () => {
    const items = [user("u1"), text("a"), end("e1"), item("html", { id: "h" }), item("html", { id: "h2" })];
    expect(shape(buildRows(buildTurns(items), open))).toEqual(["user:u1", "header(folded 0)", "final:a", "html:h", "html:h2"]);
    // Folding every turn leaves them open: they are in none.
    expect(shape(buildRows(buildTurns(items), { fold: () => true, working: false }))).toEqual(["user:u1", "header(folded 0)", "final:a", "html:h", "html:h2"]);
    // Before the thread's first message too.
    expect(shape(buildRows(buildTurns([item("html", { id: "h" })]), open))).toEqual(["html:h"]);
  });

  it("shown between turns: the next message starts a turn of its own, not a steer", () => {
    const items = [user("u1"), end("e1"), item("html", { id: "h" }), user("u2"), tool("Bash"), text("b"), end("e2")];
    expect(shape(buildRows(buildTurns(items), open))).toEqual(["user:u1", "header(folded 0)", "html:h", "user:u2", "header(folded 1)", "final:b"]);
  });

  it("keeps each visual and each Page show in order in a folded or expanded turn", () => {
    const items = [user("u"), ...["/a.html", "", "", "/a.html"].map((page, i) => item("html", { id: String(i), page })), end("e")];
    for (const opts of [open, expanded]) {
      expect(buildRows(buildTurns(items), opts).flatMap(r => r.type === "html" ? [r.id] : [])).toEqual(["0", "1", "2", "3"]);
    }
  });

  it("shown between turns while a new one starts: the live header follows the page", () => {
    const items = [user("u1"), end("e1"), item("html", { id: "h" })];
    expect(shape(buildRows(buildTurns(items), { fold: () => undefined, working: true }))).toEqual(["user:u1", "header(folded 0)", "html:h", "live(,0)"]);
  });
});

describe("a finished turn's gutter (turn-gutter)", () => {
  /** Every row with the gutters in: `gutter(<turn>, <reply>, latest)`. */
  const withGutters = (rows: readonly TimelineRow[]) =>
    rows.map((r) => (r.type === "gutter" ? `gutter(${r.turn},${r.reply.replace(/\n/g, "+")}${r.latest ? ",latest" : ""})` : r.type === "header" ? `header${r.folded ? "(folded)" : ""}` : r.type === "tool" ? `tool:${r.name}` : `${r.type}:${"id" in r ? r.id : ""}`));

  it("is the last row of every finished turn, folded or open, under its own key; only the latest turn's shows at rest", () => {
    const items = [user("u1"), tool("Bash"), text("a"), end("e1"), user("u2"), text("mid"), tool("Edit"), text("b1"), item("thinking"), text("b2"), end("e2")];
    const rows = buildRows(buildTurns(items), open);
    expect(withGutters(rows)).toEqual(["user:u1", "header(folded)", "text:a", "gutter(u1,a)", "user:u2", "header(folded)", "text:b1", "text:b2", "gutter(u2,b1+b2,latest)"]);
    expect(rows.flatMap((r) => (r.type === "gutter" ? [[r.key, r.id, r.steps]] : []))).toEqual([
      ["f:u1", "e1", 1],
      ["f:u2", "e2", 2],
    ]);
    // Open: after the turn's last row all the same.
    expect(withGutters(buildRows(buildTurns(items), expanded)).slice(5)).toEqual(["user:u2", "header", "text:mid", "tool:Edit", "text:b1", "thinking:", "text:b2", "gutter(u2,b1+b2,latest)"]);
  });

  it("none while the turn runs; the finished turn before it is no longer the latest", () => {
    const items = [user("u1"), text("a"), end("e1"), user("u2"), tool("Bash")];
    expect(withGutters(buildRows(buildTurns(items), { fold: () => undefined, working: true }))).toEqual(["user:u1", "header(folded)", "text:a", "gutter(u1,a)", "user:u2", "header", "tool:Bash"]);
    // Waiting on the user mid-turn (no live header): still none, and the earlier turn stays the latest with a header.
    expect(withGutters(buildRows(buildTurns(items), open))).toEqual(["user:u1", "header(folded)", "text:a", "gutter(u1,a,latest)", "user:u2", "tool:Bash"]);
  });

  it("an interrupted turn shows its last text when it has no final one, and copies it; one with no text has no reply", () => {
    const cut = [user("u1"), text("looking"), tool("Bash"), text("now running"), tool("Bash"), end("e1")];
    const rows = buildRows(buildTurns(cut), open);
    expect(withGutters(rows)).toEqual(["user:u1", "header(folded)", "text:now running", "gutter(u1,now running,latest)"]);
    expect(withGutters(buildRows(buildTurns([user("u1"), tool("Bash"), end("e1")]), open))).toEqual(["user:u1", "header(folded)", "gutter(u1,,latest)"]);
  });

  it("a note after the reply stays, and the gutter follows it; a system note between turns is no turn's", () => {
    const items = [user("u1"), tool("Bash"), text("a"), item("note", { id: "n1" }), end("e1"), item("note", { id: "note-fork-x" })];
    expect(withGutters(buildRows(buildTurns(items), open))).toEqual(["user:u1", "header(folded)", "text:a", "system:n1", "gutter(u1,a,latest)", "system:note-fork-x"]);
  });

  it("no gutter for the turn end a setup that did not finish wrote (no Claude behind it)", () => {
    const rows = buildRows(buildTurns([user("u1"), end("e1")]), { fold: () => undefined, working: false, setup: "stopped" });
    expect(rows.some((r) => r.type === "gutter")).toBe(false);
  });

  it("the header folds a turn whose only hidden part is text before its reply (no steps)", () => {
    const items = [user("u1"), text("first"), user("s1"), text("second"), end("e1")];
    const rows = buildRows(buildTurns(items), open);
    expect(withGutters(rows)).toEqual(["user:u1", "header(folded)", "steer:s1", "text:second", "gutter(u1,second,latest)"]);
    expect(rows.flatMap((r) => (r.type === "header" ? [[r.steps, r.foldable]] : []))).toEqual([[0, true]]);
    // Text alone, all of it the reply: nothing to fold.
    const plain = buildRows(buildTurns([user("u1"), text("a"), end("e1")]), open);
    expect(plain.flatMap((r) => (r.type === "header" ? [[r.steps, r.foldable]] : []))).toEqual([[0, false]]);
  });

  it("rowTurns: a turn's rows from its header to its gutter; its messages, notes between turns and the setup are none", () => {
    const items = [user("u1"), tool("Bash"), user("s1"), text("a"), end("e1"), item("note", { id: "note-fork-x" }), user("u2"), tool("Read")];
    const rows = buildRows(buildTurns(items), { fold: () => false, working: true });
    expect(rows.map((r, i) => `${r.key}=${rowTurns(rows)[i] ?? "?"}`)).toEqual(["u1=", "h:u1=u1", `${items[1]?.id ?? ""}=u1`, "s1=u1", "a=u1", "f:u1=u1", "note-fork-x=", "u2=", "h:u2=u2", `${items[7]?.id ?? ""}=u2`]);
  });
});

describe("foldingTurn", () => {
  it("names the turn whose fold hides a question's row or a text before the reply; the reply, a running turn's text, steers and other turns' items are never hidden", () => {
    const q = item("question", { id: "q1", name: "AskUserQuestion", requestState: "allowed" });
    const turns = buildTurns([user("u1"), text("t1"), q, text("t2"), end("e1"), user("u2"), text("t3"), end("e2"), user("u3"), text("t4"), tool("Bash"), text("t5")]);
    expect(foldingTurn(turns, "q1")).toBe("u1");
    expect(foldingTurn(turns, "t1")).toBe("u1");
    expect(foldingTurn(turns, "t2")).toBe("");
    expect(foldingTurn(turns, "t3")).toBe("");
    // The running turn: none of its text folds.
    expect(foldingTurn(turns, "t4")).toBe("");
    expect(foldingTurn(turns, "u2")).toBe("");
    expect(foldingTurn(turns, "nope")).toBe("");
  });
});

describe("rowHolding", () => {
  // thread.open --item: the row to scroll to for any item of the log.
  const items = [
    user("u1"),
    item("thinking", { id: "th1" }),
    tool("Read", { id: "r1" }),
    tool("Grep", { id: "r2" }),
    tool("Bash", { id: "b1", toolUseId: "tu-b" }),
    item("permission", { id: "p1", toolUseId: "tu-b", name: "Bash", requestState: "allowed" }),
    tool("Agent", { id: "ag", toolUseId: "tu-ag" }),
    tool("Bash", { id: "sub", parentToolUseId: "tu-ag" }),
    text("t1"),
    text("t2"),
    end("e1"),
  ];
  const keyOf = (rows: readonly TimelineRow[], id: string) => rowHolding(rows, id)?.key;

  it("finds an item's own row, or the row it is drawn in", () => {
    const rows = buildRows(buildTurns(items), expanded);
    expect(keyOf(rows, "u1")).toBe("u1");
    expect(keyOf(rows, "t2")).toBe("t2");
    // Explore calls in their group, with the thinking between; a permission in its tool's row; a subagent's call under its Agent.
    expect(keyOf(rows, "r2")).toBe("g:r1");
    expect(keyOf(rows, "p1")).toBe("b1");
    expect(keyOf(rows, "sub")).toBe("ag");
    // A turn's end is its header's, not its gutter's.
    expect(keyOf(rows, "e1")).toBe("h:u1");
    expect(keyOf(rows, "nope")).toBeUndefined();
  });

  it("finds none for what a folded turn hides, and its reply still", () => {
    const rows = buildRows(buildTurns(items), { fold: () => true, working: false });
    expect(keyOf(rows, "b1")).toBeUndefined();
    expect(keyOf(rows, "sub")).toBeUndefined();
    expect(keyOf(rows, "t1")).toBe("t1");
    expect(keyOf(rows, "t2")).toBe("t2");
  });

  it("finds an item in a live turn's strip", () => {
    const live = [user("u1"), tool("Bash", { id: "x1" }), tool("Edit", { id: "x2" })];
    const rows = buildRows(buildTurns(live), { fold: () => undefined, working: true, strips: true });
    const strip = rows.find((r) => r.type === "strip");
    expect(strip).toBeDefined();
    expect(keyOf(rows, "x2")).toBe(strip?.key);
  });
});

describe("a thread's setup row", () => {
  const start = { fold: () => undefined, working: true };

  it("sits under the first message, above the turn", () => {
    const items = [user("u1"), tool("Bash"), text("t1"), end("e1")];
    expect(shape(buildRows(buildTurns(items), { ...open, setup: "done" }))).toEqual(["user:u1", "setup(folded)", "header(folded 1)", "final:t1"]);
  });

  it("holds the live header back while the setup runs: no turn runs yet", () => {
    expect(shape(buildRows(buildTurns([user("u1")]), { ...start, setup: "running" }))).toEqual(["user:u1", "setup(folded)"]);
  });

  it("brings the live header in below it once the setup is done", () => {
    expect(shape(buildRows(buildTurns([user("u1")]), { ...start, setup: "done" }))).toEqual(["user:u1", "setup(folded)", "live(u1,0)"]);
  });

  it("no row and the turn's own header when there is nothing to tell", () => {
    expect(shape(buildRows(buildTurns([user("u1")]), { ...start, setup: "" }))).toEqual(["user:u1", "live(u1,0)"]);
  });

  it("no header for the turn a setup that did not finish closed, lingering working or not", () => {
    const items = [user("u1"), end("e1")];
    expect(shape(buildRows(buildTurns(items), { ...open, setup: "stopped" }))).toEqual(["user:u1", "setup(folded)"]);
    expect(shape(buildRows(buildTurns(items), { ...start, setup: "stopped" }))).toEqual(["user:u1", "setup(folded)"]);
  });

  it("a retry's first moments: the synthetic turn end is still there with the setup running, and no Interrupted header shows", () => {
    const items = [user("u1"), end("e1")];
    expect(shape(buildRows(buildTurns(items), { ...open, setup: "running" }))).toEqual(["user:u1", "setup(folded)"]);
  });

  it("keeps a message sent during the setup under the row, before a retry and after", () => {
    const queued = user("u2");
    expect(shape(buildRows(buildTurns([user("u1"), queued]), { ...start, setup: "running" }))).toEqual(["user:u1", "setup(folded)", "user:u2"]);
    expect(shape(buildRows(buildTurns([user("u1"), queued, end("e1")]), { ...open, setup: "stopped" }))).toEqual(["user:u1", "setup(folded)", "user:u2"]);
  });

  it("sits after a creator's note, under the message", () => {
    const note = item("note", { id: "n1" });
    expect(shape(buildRows(buildTurns([note, user("u1")]), { ...start, setup: "running" }))).toEqual(["system:n1", "user:u1", "setup(folded)"]);
  });

  it("stands alone in a thread made with no prompt, and the live header follows it once done", () => {
    expect(shape(buildRows([], { ...start, setup: "running" }))).toEqual(["setup(folded)"]);
    expect(shape(buildRows([], { ...start, setup: "stopped" }))).toEqual(["setup(folded)"]);
    expect(shape(buildRows([], { ...start, setup: "done" }))).toEqual(["setup(folded)", "live(,0)"]);
  });

  it("is folded by default and opens on the user's choice, which is the turn folds' store", () => {
    const opened = { fold: (k: string) => (k === "setup" ? false : undefined), working: false, setup: "done" as const };
    expect(shape(buildRows(buildTurns([user("u1")]), opened))).toEqual(["user:u1", "setup"]);
  });
});
