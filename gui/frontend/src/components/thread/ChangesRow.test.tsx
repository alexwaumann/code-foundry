import { ConnectError, Code } from "@connectrpc/connect";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ThreadItemView } from "@/api/thread";
import type { UndoView } from "@/api/undo";
import type { ChangeView } from "@/api/undoChanges";
import { sentTime } from "@/lib/format";
import type { TimelineRow } from "@/lib/threadTimeline";
import { changeIcon, lineState, mergeChanges } from "@/lib/undoLines";
import { useThreadStore } from "@/stores/thread";
import { useUndoLinesStore } from "@/stores/undoLines";
import { useUndosStore } from "@/stores/undos";
import { Archive, CircleDot, Pencil } from "lucide-react";

// A turn's changes row over the thread's changes items and the window's undo list; its buttons go
// through the registry (undo.run), whose answer the daemon puts on the line itself.
const runCommandForResult = vi.hoisted(() => vi.fn<(name: string, args: Record<string, string>, opts: { onError?: (why: string, err: unknown) => void }) => Promise<{ message: string; resultJson: string; exitCode?: number } | null>>());
vi.mock("@/stores/commands", async (orig) => ({ ...(await orig<typeof import("@/stores/commands")>()), runCommandForResult }));
const notify = vi.hoisted(() => vi.fn());
vi.mock("@/lib/notify", async (orig) => ({ ...(await orig<typeof import("@/lib/notify")>()), notify }));

const { ThreadContext } = await import("./context");
const { TooltipProvider } = await import("@/components/ui/tooltip");
const { TimelineRowView } = await import("./rows");

const AT = new Date("2027-01-02T00:53:00").getTime();

afterEach(() => {
  cleanup();
  runCommandForResult.mockReset();
  notify.mockReset();
  useThreadStore.setState({ logs: {}, expanded: {}, folds: {} });
  useUndosStore.setState({ list: null });
  useUndoLinesStore.setState({ failed: {}, running: {}, short: {} });
});

const change = (undoId: string, o: Partial<ChangeView> = {}): ChangeView => ({
  undoId, command: "workspace.rename", label: `Renamed ${undoId}`, loses: "", page: "", madeAtMs: AT, expiresAtMs: AT + 600_000, undone: false, note: "", ...o,
});
const undo = (id: string, o: Partial<UndoView> = {}): UndoView => ({ id, label: `Renamed ${id}`, action: "Undo", ...o });

function item(id: string, entries: ChangeView[], dropped = 0): ThreadItemView {
  return { id, ordinal: 1, parentToolUseId: "", createdAtMs: AT, updatedAtMs: AT, streaming: false, kind: "changes", entries, dropped };
}
function seed(...items: ThreadItemView[]): void {
  act(() => {
    useThreadStore.setState({ logs: { L: { seq: 1, byId: Object.fromEntries(items.map((i) => [i.id, i])), order: items.map((i) => i.id), pending: [], mcp: null, commands: [], agents: [] } } });
  });
}
function undos(...list: UndoView[]): void {
  act(() => {
    useUndosStore.setState({ list });
  });
}
function show(ids: string[]) {
  const row: TimelineRow = { type: "changes", key: "c:u1", ids, turn: "u1" };
  return render(
    <TooltipProvider>
      <ThreadContext.Provider value={{ threadId: "L", cwd: "/w" }}>
        <TimelineRowView row={row} />
      </ThreadContext.Provider>
    </TooltipProvider>,
  );
}
const lines = () => screen.queryAllByTestId("thread-change");
const stateOf = (el: HTMLElement) => el.dataset.state;

describe("lib/undoLines", () => {
  it("merges a turn's items, oldest first, each undo once, counting the dropped", () => {
    const got = mergeChanges([{ entries: [change("a"), change("b")], dropped: 2 }, undefined, { entries: [change("b"), change("c")], dropped: 0 }]);
    expect(got.entries.map((e) => e.undoId)).toEqual(["a", "b", "c"]);
    expect(got.dropped).toBe(2);
  });

  it.each<[string, Partial<ChangeView>, UndoView[] | null, string]>([
    ["undone, whoever pressed it", { undone: true }, [undo("a")], "undone"],
    ["listed: the button", {}, [undo("a")], "undo"],
    ["gone from the list: the time", {}, [], "time"],
    ["before the list: the time, not a button it cannot check", {}, null, "time"],
    ["as before again: undone", {}, [undo("a", { stands: "as-before" })], "undone"],
    ["moved on: the time", {}, [undo("a", { stands: "moved" })], "time"],
    ["gone: the time", {}, [undo("a", { stands: "gone", why: "the project is gone" })], "time"],
  ])("%s", (_, o, list, want) => {
    expect(lineState(change("a", o), list).slot).toBe(want);
  });

  it("draws by the verb's action, never by the command", () => {
    expect(changeIcon("workspace.rename")).toBe(Pencil);
    expect(changeIcon("thread.archive")).toBe(Archive);
    expect(changeIcon("something.new-verb")).toBe(CircleDot);
  });
});

describe("a turn's changes row", () => {
  it("draws a line per change with Undo, what its undo loses, and the page it came from", () => {
    seed(item("c1", [change("a", { loses: "its threads stay closed" }), change("b", { page: "Project tidy-up" })]));
    undos(undo("a"), undo("b"));
    show(["c1"]);
    const [a, b] = lines();
    if (!a || !b) throw new Error("two lines");
    expect(within(a).getByRole("button", { name: "Undo Renamed a" })).toBeTruthy();
    expect(within(a).getByTestId("thread-change-side").textContent).toBe("its threads stay closed");
    expect(within(b).getByTestId("thread-change-side").textContent).toBe("from the page Project tidy-up");
  });

  it("keeps the same slot for Undo, Undone and the time", () => {
    seed(item("c1", [change("a"), change("b", { undone: true }), change("c")]));
    undos(undo("a"));
    show(["c1"]);
    const [a, b, c] = lines();
    if (!a || !b || !c) throw new Error("three lines");
    expect([a, b, c].map(stateOf)).toEqual(["undo", "undone", "time"]);
    expect(b.textContent).toContain("Undone");
    expect(b.dataset.undone).toBe("true");
    expect(c.textContent).toContain(sentTime(AT));
    expect(within(c).queryByRole("button")).toBeNull();
  });

  it("says what the last run left, in place of what it loses", () => {
    seed(item("c1", [change("a", { loses: "x", note: "Left as it is: it is called Plaza since" })]));
    undos(undo("a"));
    show(["c1"]);
    const side = screen.getByTestId("thread-change-side");
    expect(side.textContent).toBe("Left as it is: it is called Plaza since");
    expect(side.dataset.note).toBe("");
  });

  it("Undo runs undo.run quietly, with no toast: the daemon marks the line", async () => {
    runCommandForResult.mockResolvedValue({ message: "undid", resultJson: "{}" });
    seed(item("c1", [change("a")]));
    undos(undo("a"));
    show(["c1"]);
    fireEvent.click(screen.getByRole("button", { name: "Undo Renamed a" }));
    await waitFor(() => {
      expect(runCommandForResult).toHaveBeenCalledWith("undo.run", { undo: "a" }, expect.objectContaining({ undo: true, quiet: true }));
    });
    expect(notify).not.toHaveBeenCalled();
  });

  it("a failure before the way back ran stays on the line until the next try; no such undo says nothing", async () => {
    runCommandForResult.mockImplementation((_n, args, opts) => {
      opts.onError?.(args.undo === "a" ? "the daemon is not running" : "no undo b", args.undo === "a" ? new Error("down") : new ConnectError("no undo b", Code.NotFound));
      return Promise.resolve(null);
    });
    seed(item("c1", [change("a"), change("b")]));
    undos(undo("a"), undo("b"));
    show(["c1"]);
    fireEvent.click(screen.getByRole("button", { name: "Undo Renamed a" }));
    fireEvent.click(screen.getByRole("button", { name: "Undo Renamed b" }));
    await waitFor(() => {
      expect(within(lines()[0] as HTMLElement).getByTestId("thread-change-side").textContent).toBe("the daemon is not running");
    });
    expect(within(lines()[1] as HTMLElement).queryByTestId("thread-change-side")).toBeNull();
    expect(stateOf(lines()[0] as HTMLElement)).toBe("undo");
  });

  it("more than three fold into Made N changes; Undo all goes newest first and says what it could not", async () => {
    const order: string[] = [];
    runCommandForResult.mockImplementation((_n, args) => {
      order.push(args.undo ?? "");
      return Promise.resolve(args.undo === "b" ? { message: "nothing put back", resultJson: "{}", exitCode: 1 } : { message: "undid", resultJson: "{}" });
    });
    seed(item("c1", [change("a"), change("b")]), item("c2", [change("c"), change("d", { undone: true })], 1));
    undos(undo("a"), undo("b"), undo("c"));
    show(["c1", "c2"]);
    expect(screen.getByTestId("thread-changes-fold").textContent).toContain("Made 5 changes");
    expect(lines()).toHaveLength(0);
    fireEvent.click(screen.getByTestId("thread-changes-undo-all"));
    await waitFor(() => {
      expect(screen.getByTestId("thread-changes-fold").textContent).toContain("1 not taken back");
    });
    expect(order).toEqual(["c", "b", "a"]);
    // Opened, so that each line says why.
    expect(lines()).toHaveLength(4);
    expect(screen.getByTestId("thread-changes-dropped").textContent).toBe("1 older change not listed");
  });

  it("Undo all stops at a question the user declined, counting what it did not try", async () => {
    const order: string[] = [];
    runCommandForResult.mockImplementation((_n, args) => {
      order.push(args.undo ?? "");
      return Promise.resolve(args.undo === "c" ? null : { message: "undid", resultJson: "{}" });
    });
    seed(item("c1", [change("a"), change("b"), change("c"), change("d")]));
    undos(undo("a"), undo("b"), undo("c"), undo("d"));
    show(["c1"]);
    fireEvent.click(screen.getByTestId("thread-changes-undo-all"));
    await waitFor(() => {
      expect(screen.getByTestId("thread-changes-fold").textContent).toContain("3 not taken back");
    });
    expect(order).toEqual(["d", "c"]);
  });

  it("an older item without entries, or none left, draws nothing", () => {
    seed(item("c1", []));
    const { container } = show(["c1", "gone"]);
    expect(container.textContent).toBe("");
  });
});
