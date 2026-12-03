import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ThreadView } from "@/api/threads";
import { useThreadStore } from "@/stores/thread";
import { useThreadsStore } from "@/stores/threads";
import { useUiStore } from "@/stores/ui";
import { LineageGroup } from "./LineageGroup";

/**
 * The card's "Lineage · N running" (docs/notes/sidebar-live-count.md): N is the sidebar
 * badge's live count (lib/liveCount.test.ts), background subagents plus live child threads,
 * hidden ones included; a waiting child is a live (working) row, a finished one is not.
 */

const thread = (id: string, o: Partial<ThreadView> = {}) =>
  ({ id, name: id, state: "connected", status: "idle", statusReason: "", createdBy: "", archivedAtMs: null, snoozedUntilMs: null, backgroundAgentsRunning: 0, createdAtMs: null, ...o }) as unknown as ThreadView;

function put(threads: ThreadView[]): void {
  useThreadsStore.setState({ byId: Object.fromEntries(threads.map((t) => [t.id, t])), order: threads.map((t) => t.id) });
}

function set(id: string, o: Partial<ThreadView>): void {
  act(() => {
    useThreadsStore.setState((s) => ({ byId: { ...s.byId, [id]: { ...(s.byId[id] as ThreadView), ...o } } }));
  });
}

const label = () => screen.getByTestId("ti-lineage-label").textContent;
const row = (id: string) => document.querySelector<HTMLElement>(`[data-testid="ti-lineage-row"][data-id="${id}"]`);

beforeEach(() => {
  useThreadStore.setState({ logs: {} });
});
afterEach(cleanup);

describe("LineageGroup's label", () => {
  it("counts the subagent and the live children; a nested lead waiting on its worker is a working row; a finished child is not live", () => {
    put([
      thread("lead", { statusReason: "waiting on 2 child threads and 1 subagent", backgroundAgentsRunning: 1 }),
      thread("row", { name: "Inbox row layout", createdBy: "lead", status: "busy" }),
      thread("nested", { name: "Rewrite the row tests", createdBy: "lead", statusReason: "waiting on 1 child thread" }),
      thread("done", { createdBy: "lead", status: "attention", statusReason: "finished" }),
      thread("snap", { createdBy: "nested", status: "busy" }),
    ]);
    render(<LineageGroup threadId="lead" />);
    expect(label()).toBe("Lineage · 3 running");
    expect(row("nested")?.dataset.state).toBe("working");
    expect(row("row")?.dataset.state).toBe("working");
    // Finished: folded under Previous agents.
    expect(row("done")).toBeNull();
    set("row", { status: "attention", statusReason: "finished" });
    expect(label()).toBe("Lineage · 2 running");
  });

  it("a thread with no subagents: the word alone once nothing is live", () => {
    put([thread("lead"), thread("nested", { createdBy: "lead", statusReason: "waiting on 1 child thread" }), thread("snap", { createdBy: "nested", status: "busy" })]);
    render(<LineageGroup threadId="nested" />);
    expect(label()).toBe("Lineage · 1 running");
    set("snap", { status: "attention", statusReason: "finished" });
    expect(label()).toBe("Lineage");
  });

  it("hidden children count: one working, one asking; a waiting one stays live", () => {
    put([
      thread("parent"),
      thread("e2e", { createdBy: "parent", status: "busy" }),
      thread("cookie", { createdBy: "parent", status: "attention", statusReason: "permission: Bash rm -rf cookies" }),
      thread("old", { createdBy: "parent", status: "attention", statusReason: "error: overloaded" }),
      thread("gone", { createdBy: "parent", status: "busy", archivedAtMs: 1 }),
    ]);
    render(<LineageGroup threadId="parent" />);
    expect(label()).toBe("Lineage · 2 running");
    set("e2e", { status: "idle", statusReason: "waiting on 1 child thread" });
    expect(row("e2e")?.dataset.state).toBe("working");
    expect(label()).toBe("Lineage · 2 running");
    set("cookie", { status: "attention", statusReason: "finished" });
    expect(label()).toBe("Lineage · 1 running");
  });
});

describe("LineageGroup's links", () => {
  it("a child row opens the child as the space's preview tab; the parent row opens a kept tab", () => {
    put([thread("lead"), thread("mid", { createdBy: "lead" }), thread("leaf", { createdBy: "mid", status: "busy" })]);
    const select = vi.fn();
    useUiStore.setState({ select } as never);
    render(<LineageGroup threadId="mid" />);
    fireEvent.click(row("leaf") as HTMLElement);
    expect(select).toHaveBeenLastCalledWith({ kind: "thread", id: "leaf" }, { focusPrompt: true, preview: true, from: "mid" });
    // "mid" is itself a child, but its lead opens as a kept tab from it.
    fireEvent.click(screen.getByTestId("ti-parent"));
    expect(select).toHaveBeenLastCalledWith({ kind: "thread", id: "lead" }, { focusPrompt: true });
  });
});

describe("LineageGroup's Previous agents", () => {
  it("the open fold's rows follow its row in full, in the group itself; the live rows come before it", () => {
    const done = Array.from({ length: 9 }, (_, i) => thread(`done-${String(i)}`, { createdBy: "lead", status: "attention", statusReason: "finished", createdAtMs: i }));
    put([thread("lead"), thread("live", { createdBy: "lead", status: "busy" }), thread("asks", { createdBy: "lead", status: "attention", statusReason: "question: which?" }), ...done]);
    render(<LineageGroup threadId="lead" />);
    expect(screen.getByTestId("ti-previous-meta").textContent).toBe("9");
    for (const t of done) expect(row(t.id)).toBeNull();
    fireEvent.click(screen.getByTestId("ti-previous"));
    const group = screen.getByTestId("ti-lineage");
    // Every row a direct child of the group (a LineageItem's wrapper): nothing scrolls inside the card.
    const rows = [...group.querySelectorAll<HTMLElement>("[data-testid='ti-lineage-row'], [data-testid='ti-previous']")];
    const ids = rows.map((r) => r.dataset.id ?? "previous");
    expect(ids.slice(0, 3).sort()).toEqual(["asks", "live", "previous"]);
    expect(ids[2]).toBe("previous");
    expect(ids.slice(3)).toEqual(done.map((t) => t.id).reverse());
    for (const r of rows) expect(r.closest("[data-testid='ti-lineage'] > *")?.parentElement).toBe(group);
    expect(group.querySelector("[style*='max-height']")).toBeNull();
    fireEvent.click(screen.getByTestId("ti-previous"));
    for (const t of done) expect(row(t.id)).toBeNull();
  });
});
