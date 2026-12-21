// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { AgentRunView } from "@/api/agents";
import { agentLine, workerAgent } from "./workerAgents";
import {
  parseAgentNote,
  sameAgent,
  shareAgents,
  stripPart,
  stripRuns,
} from "./agents";

function run(id: string, o: Partial<AgentRunView> = {}): AgentRunView {
  return {
    id,
    toolUseId: `toolu_${id}`,
    parentId: "",
    description: `run ${id}`,
    agentType: "general-purpose",
    model: "",
    effort: "",
    background: false,
    spawnDepth: 1,
    status: "running",
    activity: "",
    totalTokens: 0,
    toolUses: 0,
    durationMs: 0,
    summary: "",
    error: "",
    startedAtMs: 1000,
    resumedAtMs: null,
    endedAtMs: null,
    noteItemId: "",
    ...o,
  };
}

describe("the strip", () => {
  const runs = [
    run("a0", { status: "done" }),
    run("a1", { background: true, activity: "Running go test" }),
    run("a1b", { parentId: "a1", spawnDepth: 2, background: true }),
    run("a2", { background: true, description: "PR 2", activity: "PR 2" }),
    run("a3", { background: true, status: "failed" }),
    run("a4"),
  ];

  it("the strip names the running background runs of the thread itself", () => {
    expect(stripRuns(runs).map((r) => r.id)).toEqual(["a1", "a2"]);
    expect(stripRuns(runs).map(stripPart)).toEqual(["run a1 · Running go test", "PR 2"]);
  });
});

describe("shareAgents", () => {
  it("keeps unchanged runs by identity, and the list when nothing changed", () => {
    const prev = [run("a"), run("b")];
    const same = shareAgents(prev, [run("a"), run("b")]);
    expect(same).toBe(prev);
    const next = shareAgents(prev, [run("a"), run("b", { activity: "Reading x" }), run("c")]);
    expect(next).not.toBe(prev);
    expect(next[0]).toBe(prev[0]);
    expect(next[1]).not.toBe(prev[1]);
    expect(next[1]?.activity).toBe("Reading x");
    expect(next.map((r) => r.id)).toEqual(["a", "b", "c"]);
  });

  it("compares every field", () => {
    expect(sameAgent(run("a"), run("a"))).toBe(true);
    expect(sameAgent(run("a"), run("a", { totalTokens: 1 }))).toBe(false);
    expect(sameAgent(run("a"), run("a", { endedAtMs: 5 }))).toBe(false);
  });
});

describe("parseAgentNote", () => {
  it.each([
    ["Agent finished · PR 1 · Added tests; make check is green.", "", { failed: false, name: "PR 1", summary: "Added tests; make check is green." }],
    ["Agent failed · Shot · Stopped: exit 1", "", { failed: true, name: "Shot", summary: "Stopped: exit 1" }],
    ["Agent finished · Quiet", "", { failed: false, name: "Quiet", summary: "" }],
    ["Agent finished · A · B · the report · with dots", "", { failed: false, name: "A", summary: "B · the report · with dots" }],
    ["Agent finished · A · B · the report", "A · B", { failed: false, name: "A · B", summary: "the report" }],
    ["Agent finished · A · B", "A · B", { failed: false, name: "A · B", summary: "" }],
    ["Agent finished · Other · x", "A", { failed: false, name: "Other", summary: "x" }],
  ])("%s", (text, name, want) => {
    expect(parseAgentNote(text, name)).toEqual(want);
  });

  it.each(["Forked from Fix the badge", "Agent finished", "agent finished · x"])("not an agent note: %s", (text) => {
    expect(parseAgentNote(text)).toBeNull();
  });
});

describe("native runs in worker cards", () => {
  it("keeps both direct modes, skips nested and unknown runs, and falls back to the call time and type", () => {
    expect(workerAgent(run("a"), null)?.name).toBe("run a");
    expect(workerAgent(run("a", { background: true, description: "", startedAtMs: null }), 42)).toMatchObject({ name: "general-purpose", start: 42 });
    for (const overrides of [{ parentId: "p" }, { spawnDepth: 2 }, { startedAtMs: null }, { status: "unknown" }] as const) {
      expect(workerAgent(run("a", overrides), null)).toBeNull();
    }
  });

  it("a progress delta leaves the timeline unchanged, a request changes the mark", () => {
    const first = workerAgent(run("a"), null);
    expect(workerAgent(run("a", { activity: "Reading", durationMs: 500, totalTokens: 12 }), null)).toEqual(first);
    for (const ask of ["asks", "needs"] as const) {
      const blocked = workerAgent(run("a"), null, ask);
      expect(blocked && agentLine(blocked, 0, null)?.state).toBe(ask);
    }
  });

  it("clamps frozen clocks before a resume and keeps Claude's total duration once done", () => {
    const a = workerAgent(run("a", { resumedAtMs: 5000, endedAtMs: 7000, status: "done", durationMs: 3000 }), null);
    if (!a) throw new Error("expected run");
    expect(agentLine(a, 0, 1000)).toBeNull();
    expect(agentLine(a, 1000, 3000)).toMatchObject({ state: "working", since: 1000, until: 3000, agent: { duration: null } });
    expect(agentLine(a, 3000, 6000)).toMatchObject({ state: "working", since: 5000, until: 6000 });
    expect(agentLine(a, 6000, 7000)).toMatchObject({ state: "finished", until: 7000, agent: { duration: 3000 } });
    expect(agentLine(a, 7000, null)).toBeNull();
  });
});
