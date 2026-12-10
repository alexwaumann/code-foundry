import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DeliveryView, ThreadItemView } from "@/api/thread";
import { TooltipProvider } from "@/components/ui/tooltip";
import { sentTime } from "@/lib/format";
import { buildRows, buildTurns, decodeTimelineKey, timelineKey } from "@/lib/threadTimeline";
import { structOf, useThreadStore } from "@/stores/thread";
import { ThreadContext } from "./context";
import { TimelineRowView } from "./rows";

// A steered turn's rows (docs/notes/steer-segments.md): a header per stretch with its
// length, the gutter's total, and a message's caption by what became of it.

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  useThreadStore.setState({ logs: {}, expanded: {}, folds: {} });
});

const T0 = 1_700_000_000_000;
const base = { parentToolUseId: "", createdAtMs: T0, updatedAtMs: T0, streaming: false };

const user = (id: string, ordinal: number, over: { at?: number; delivery?: DeliveryView; readAtMs?: number; placedAfter?: number } = {}): ThreadItemView => ({
  ...base,
  id,
  ordinal,
  kind: "user",
  text: `message ${id}`,
  attachments: [],
  composerText: "",
  createdAtMs: over.at ?? T0,
  ...(over.delivery ? { delivery: over.delivery } : {}),
  ...(over.readAtMs !== undefined ? { readAtMs: over.readAtMs } : {}),
  ...(over.placedAfter ? { placedAfter: over.placedAfter } : {}),
});
const bash = (id: string, ordinal: number): ThreadItemView => ({
  ...base,
  id,
  ordinal,
  kind: "tool",
  toolUseId: id,
  name: "Bash",
  inputJson: `{"command":"run ${id}"}`,
  status: "done",
  output: "",
  isError: false,
  resultJson: "",
});
const text = (id: string, ordinal: number): ThreadItemView => ({ ...base, id, ordinal, kind: "text", text: `text ${id}` });
const turnEnd = (ordinal: number, durationMs: number, over: Partial<Extract<ThreadItemView, { kind: "turnEnd" }>> = {}): ThreadItemView => ({
  ...base,
  // It arrives when the turn ends, on the daemon's clock; Claude's duration_ms runs a little short of it.
  createdAtMs: T0 + durationMs + 400,
  id: "e",
  ordinal,
  kind: "turnEnd",
  subtype: "success",
  isError: false,
  interrupted: false,
  stopReason: "",
  terminalReason: "",
  durationMs,
  numTurns: 1,
  costUsd: 0.5,
  turnCostUsd: 0.62,
  model: "",
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  errors: [],
  ...over,
});

function show(items: ThreadItemView[], working = false) {
  const byId = Object.fromEntries(items.map((it) => [it.id, it]));
  useThreadStore.setState({ logs: { s: { seq: 1, byId, order: items.map((it) => it.id), pending: [], mcp: null, commands: [], agents: [] } } });
  const rows = buildRows(buildTurns(items.map((it) => decodeTimelineKey(timelineKey(structOf(it))))), { fold: () => undefined, working });
  return render(
    <TooltipProvider delayDuration={0}>
      <ThreadContext.Provider value={{ threadId: "s", cwd: "/w" }}>
        {rows.map((r) => (
          <TimelineRowView key={r.key} row={r} />
        ))}
      </ThreadContext.Provider>
    </TooltipProvider>,
  ).container;
}

const headers = (c: HTMLElement) => [...c.querySelectorAll('[data-testid="thread-turn-header"]')].map((h) => h.textContent);
const caption = (c: HTMLElement, i = 0) => c.querySelectorAll('[data-testid="thread-steer-caption"]')[i]?.textContent ?? "";
const time = (ms: number) => sentTime(ms);

// The prompt at T0; s1 read 3m 10s in, s2 read 5m 51s in; the turn took 9m 08s.
const S1 = T0 + 190_000;
const S2 = T0 + 351_000;
const steered = (over: Partial<Extract<ThreadItemView, { kind: "turnEnd" }>> = {}): ThreadItemView[] => [
  user("u1", 1),
  bash("A", 2),
  user("s1", 3, { at: T0 + 120_000, delivery: "read", readAtMs: S1 }),
  bash("B", 4),
  user("s2", 5, { at: T0 + 300_000, delivery: "read", readAtMs: S2 }),
  bash("C", 6),
  text("a", 7),
  turnEnd(8, 548_000, over),
];

describe("a turn split at its steers", () => {
  it("heads each stretch with its length: Worked for, then Continued for; the gutter says the whole", () => {
    const c = show(steered());
    expect(headers(c)).toEqual(["Worked for 3m 10s", "Continued for 2m 41s", "Continued for 3m 17s"]);
    expect(c.querySelector('[data-testid="thread-turn-gutter"] .info')?.textContent).toBe(`9m 8s total·3 steps·$0.62·${time(T0 + 548_400)}`);
  });

  it("an interrupted or failed turn says so on its last stretch, in red", () => {
    const c = show(steered({ interrupted: true, isError: true, subtype: "error_during_execution" }));
    expect(headers(c)).toEqual(["Worked for 3m 10s", "Continued for 2m 41s", "Interrupted after 3m 17s"]);
    expect(c.querySelectorAll('[data-testid="thread-turn-header"]')[2]?.querySelector(".t-red")).not.toBeNull();
  });

  it("each header folds only its stretch", () => {
    const c = show(steered());
    expect(c.textContent).not.toContain("run B");
    fireEvent.click(c.querySelectorAll('[data-testid="thread-turn-header"]')[1]?.querySelector("button") as HTMLElement);
    expect(useThreadStore.getState().folds.s).toEqual({ "u1>s1": false });
  });

  it("captions a read steer with how far into the turn Claude read it, then the time it was sent", () => {
    const c = show(steered());
    expect(caption(c, 0)).toBe(`steered·+3m 10s·${time(T0 + 120_000)}`);
    expect(caption(c, 1)).toBe(`steered·+5m 51s·${time(T0 + 300_000)}`);
  });

  it("live: the stretches before the read steer are settled; the last header counts its own steps and the time since the steer was read", () => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    vi.setSystemTime(S1 + 42_000);
    const c = show([user("u1", 1), bash("A", 2), bash("A2", 3), user("s1", 4, { at: T0 + 120_000, delivery: "read", readAtMs: S1 }), bash("B", 5)], true);
    expect(headers(c)).toEqual(["Worked for 3m 10s", "Working·1 step·42s"]);
    expect(c.querySelectorAll('[data-testid="thread-working"]')).toHaveLength(1);
  });
});
