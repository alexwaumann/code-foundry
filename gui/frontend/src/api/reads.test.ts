import { describe, expect, it, vi } from "vitest";
import { commandArgs, follow } from "./reads";
import { HEARTBEAT } from "./stream";
import type { DaemonConnection } from "./endpoint";

describe("commandArgs", () => {
  it("gives each argument as its flag takes it", () => {
    expect(commandArgs({ perThread: true, limit: 50, worktree: ["/a", "/b"], menu: { kind: "thread" }, none: undefined, empty: "" })).toEqual({
      "per-thread": "true",
      limit: "50",
      worktree: "/a\n/b",
      menu: '{"kind":"thread"}',
      empty: "",
    });
  });
});

describe("follow", () => {
  /** A daemon whose Command.Watch answers msgs. */
  const conn = (msgs: object[]) => {
    const watch = vi.fn((req: object) => {
      void req;
      return (function* () {
        for (const m of msgs) yield { heartbeat: undefined, dataJson: "", error: "", code: "", cleared: false, ...m };
      })();
    });
    return { conn: { client: () => Promise.resolve({ watch }) } as unknown as DaemonConnection, watch };
  };

  it("maps each value, passes the heartbeats on, and stands for a value that is gone", async () => {
    const { conn: c, watch } = conn([{ heartbeat: {} }, { dataJson: '{"items":[{"id":"a"}]}' }, { error: "no", code: "unavailable" }, { error: "gone", code: "not-found", cleared: true }]);
    const failures: string[] = [];
    const got = [];
    const view = (r: { items: { id: string }[] }) => r.items.map((a) => a.id);
    for await (const v of follow("artifact.list", { limit: 5 }, view, new AbortController().signal, { conn: c, cleared: () => [], onFailure: (f) => failures.push(f.code) })) got.push(v);
    expect(got).toEqual([HEARTBEAT, ["a"], []]);
    expect(failures).toEqual(["unavailable"]);
    expect(watch.mock.calls[0]?.[0]).toMatchObject({ name: "artifact.list", args: { limit: "5" } });
  });
});
