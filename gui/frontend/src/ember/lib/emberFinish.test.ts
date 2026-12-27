import { describe, expect, it } from "vitest";
import type { EmberBoardView, EmberTaskStateView } from "@/ember/api/ember";
import type { ThreadView } from "@/api/threads";
import { EMBER_THREAD, EmberWorld } from "@/ember/test/emberBoard";
import { celebrationBag, watchFinish } from "./emberFinish";

const idle = { id: EMBER_THREAD, state: "connected", status: "idle", statusReason: "at prompt" } as ThreadView;
const busy: ThreadView = { ...idle, status: "busy", statusReason: "working" };
const replied: ThreadView = { ...idle, status: "attention", statusReason: "finished" };
const seed = new EmberWorld().board();
function board(...states: EmberTaskStateView[]): EmberBoardView {
  return {
    ...seed,
    tasks: seed.tasks.slice(0, states.length).map((t, i) => ({ ...t, state: states[i] ?? t.state, thread: null })),
  };
}

describe("Ember finishing its board", () => {
  it("waits for the final check and reply and celebrates once, even if the last snapshot repeats", () => {
    const finish = watchFinish();
    expect(finish(board("doing", "doing", "cancelled"), idle)).toBe(false);
    expect(finish(board("doing", "done", "cancelled"), idle)).toBe(false);
    const done = board("done", "done", "cancelled");
    expect(finish(done, busy)).toBe(false);
    expect(finish(done, replied)).toBe(true);
    expect(finish(done, idle)).toBe(false);
    expect(finish({ ...done }, idle)).toBe(false);
  });

  it("waits for the last running worker even if Ember already replied", () => {
    const finish = watchFinish();
    finish(seed, busy);
    const closing = { ...seed, tasks: seed.tasks.map((t) => ({ ...t, state: "done" as const })) };
    expect(finish(closing, idle)).toBe(false);
    expect(finish({ ...closing, tasks: closing.tasks.map((t) => ({ ...t, thread: null })) }, idle)).toBe(true);
  });

  it.each(["blocked", "todo", "doing", "cancelled"] as const)("stays quiet when another piece is %s", (state) => {
    const finish = watchFinish();
    finish(board("doing", "doing"), idle);
    expect(finish(board("done", state), idle)).toBe(false);
  });

  it("ignores historical work, reconnects, a different resident, disabling and removed tasks", () => {
    const finish = watchFinish();
    const done = board("done");
    expect(finish(done, idle)).toBe(false);
    finish(board("doing"), idle);
    finish(null, undefined);
    expect(finish(done, idle)).toBe(false);
    for (const change of [{ enabled: false }, { threadId: "other" }, { epoch: 10 }]) {
      finish(board("doing"), idle);
      expect(finish({ ...done, status: { ...done.status, ...change } }, idle)).toBe(false);
    }
    finish(board("doing"), idle);
    expect(finish(board(), idle)).toBe(false);
  });

  it("drops a pending celebration if new work, a prompt or an error intervenes", () => {
    for (const next of [busy, { ...idle, status: "error" as const }, { ...replied, statusReason: "question: continue?" }]) {
      const finish = watchFinish();
      finish(board("doing"), busy);
      finish(board("done"), busy);
      const current = next === busy ? board("done", "todo") : board("done");
      expect(finish(current, next)).toBe(false);
      expect(finish(current, idle)).toBe(false);
    }
  });

  it("uses each gesture once per shuffle and never repeats at the boundary", () => {
    const draw = celebrationBag();
    let last;
    for (let i = 0; i < 20; i++) {
      const group = [draw(), draw(), draw()];
      expect(new Set(group)).toEqual(new Set(["burst", "twirl", "heart"]));
      expect(group[0]).not.toBe(last);
      last = group[2];
    }
  });
});
