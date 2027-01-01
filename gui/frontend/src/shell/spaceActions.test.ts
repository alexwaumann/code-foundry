/**
 * A drop's verbs and where the keyboard goes after them (shell/spaceActions.ts runGridDrop), and
 * the unsaved-files question before removeSpace.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { layoutOf, pane, row, seedLayout, space, tab } from "@/test/shellLayout";

const ran: string[] = [];
/** The verbs the daemon refuses. */
let refused = new Set<string>();
/** The focused pane the daemon's commit leaves. */
let focusAfter = "";
vi.mock("@/shell/commands", () => ({
  runLayoutCommand: async (name: string) => {
    ran.push(name);
    if (refused.has(name)) return null;
    await seedLayout(layoutOf([space(row("s-r", [pane("p-a", [tab("t-a", "prs")]), pane("p-b", [tab("t-b", "prs")])]), focusAfter)], 2));
    return { rev: 2, changed: true };
  },
  afterRev: () => Promise.resolve(),
}));

// The unsaved-files question (fileEditGuards.ts guardRemoveSpace, tested there) and space.remove's call.
const guardRemoveSpace = vi.hoisted(() => vi.fn<(space: string, archive: boolean) => true | Promise<boolean>>(() => true));
vi.mock("@/stores/fileEditGuards", () => ({ guardRemoveSpace }));
const invokeConfirmed = vi.hoisted(() => vi.fn(() => Promise.resolve({ message: "ok", resultJson: "" })));
vi.mock("@/stores/commands", async (orig) => ({ ...(await orig<typeof import("@/stores/commands")>()), invokeConfirmed }));

const { removeSpace, runGridDrop, switchSpace } = await import("./spaceActions");
const { focusPane, resetLayout } = await import("@/stores/layout");
const { resetShellView, useShellViewStore } = await import("@/stores/shellView");

const request = () => useShellViewStore.getState().focusRequest;

beforeEach(async () => {
  ran.length = 0;
  refused = new Set();
  focusAfter = "p-b";
  resetLayout();
  resetShellView();
  await seedLayout(layoutOf([space(row("s-r", [pane("p-a", [tab("t-a", "prs"), tab("t-b", "prs")])]), "p-a")]));
});

afterEach(() => {
  resetLayout();
  resetShellView();
});

describe("runGridDrop", () => {
  it("after the drop lands, asks the pane it focused for the keyboard (the dragged tab's node went with it)", async () => {
    await runGridDrop([{ name: "tab.move", args: { tab: "t-b", outer: "right" } }]);
    expect(ran).toEqual(["tab.move"]);
    expect(request()).toEqual({ paneId: "p-b", seq: 1 });
  });

  it("waits for the focus written before it: the press that began the drag focused a pane, and the daemon finds room by it", async () => {
    let sent: (rev: number | null) => void = () => {};
    const focused = focusPane("p-a", () => new Promise((resolve) => (sent = resolve)));
    const dropped = runGridDrop([{ name: "tab.move", args: { tab: "t-b", outer: "right" } }]);
    await Promise.resolve();
    expect(ran).toEqual([]);
    sent(1);
    await focused;
    await dropped;
    expect(ran).toEqual(["tab.move"]);
  });

  it("a refused drop asks nothing", async () => {
    refused = new Set(["tab.move"]);
    await runGridDrop([{ name: "tab.move", args: { tab: "t-b", outer: "right" } }]);
    expect(request().seq).toBe(0);
  });
});

describe("switchSpace", () => {
  it("waits for the focus written before it, which would show its own space again if it came last", async () => {
    let sent: (rev: number | null) => void = () => {};
    const focused = focusPane("p-a", () => new Promise((resolve) => (sent = resolve)));
    const switched = switchSpace("sp-b");
    await Promise.resolve();
    expect(ran).toEqual([]);
    sent(1);
    await focused;
    await switched;
    expect(ran).toEqual(["space.focus"]);
  });
});

describe("removeSpace", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it.each([
    ["moving its threads", { kind: "move", to: "sp-b" } as const, false],
    ["archiving them", { kind: "archive" } as const, true],
  ])("%s asks about unsaved files first; Keep editing removes nothing", async (_name, choice, archive) => {
    guardRemoveSpace.mockReturnValueOnce(Promise.resolve(false));
    await expect(removeSpace("sp-a", choice)).resolves.toEqual({ ok: false, refusal: null });
    expect(guardRemoveSpace).toHaveBeenCalledWith("sp-a", archive);
    expect(invokeConfirmed).not.toHaveBeenCalled();
  });

  it("with nothing to ask it removes the space", async () => {
    await expect(removeSpace("sp-a", { kind: "move", to: "sp-b" })).resolves.toEqual({ ok: true, value: null });
    expect(invokeConfirmed).toHaveBeenCalledWith("space.remove", { space: "sp-a", to: "sp-b" }, expect.anything(), undefined, expect.anything());
  });
});
