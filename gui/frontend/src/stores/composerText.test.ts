import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { layoutOf, pane, row, seedLayout, space, tab } from "@/test/shellLayout";

const runLayoutCommand = vi.hoisted(() => vi.fn());
vi.mock("@/shell/commands", () => ({ runLayoutCommand, focusTabNow: vi.fn(), afterRev: () => Promise.resolve() }));

const { putInThreadComposer } = await import("./composerText");
const { getDraft, useComposeStore } = await import("./compose");
const { resetLayout } = await import("./layout");
const { startSelectionBridge } = await import("./selectionBridge");
const { threadDraftKey } = await import("./threadActions");
const { HOME, useUiStore } = await import("./ui");

/** s-1's page focused beside `left`; a tab linked to a thread makes that thread the selection, on screen or not. */
const beside = (left: ReturnType<typeof pane>, focus = "p-2") => seedLayout(layoutOf([space(row("s-r", [left, pane("p-2", [tab("t-f", "file", "s-1")])]), focus)]));

describe("putting text in a thread's composer", () => {
  let stop: () => void = () => undefined;
  beforeEach(() => {
    resetLayout();
    useUiStore.setState({ selection: HOME });
    useComposeStore.setState({ drafts: {} });
    runLayoutCommand.mockReset().mockResolvedValue({ revision: 2, changed: true });
  });
  afterEach(() => {
    stop();
  });

  it.each([
    ["behind another tab", pane("p-1", [tab("t-1", "thread", "s-1"), tab("t-2", "thread", "s-2")], "t-2")],
    ["closed", pane("p-1", [tab("t-2", "thread", "s-2")])],
  ])("from its page, with the thread's tab %s, shows the thread", async (_name, left) => {
    await beside(left);
    stop = startSelectionBridge();
    expect(useUiStore.getState().selection).toEqual({ kind: "thread", id: "s-1" });
    putInThreadComposer("s-1", "Please update the page");
    expect(getDraft(threadDraftKey("s-1")).text).toBe("Please update the page");
    expect(runLayoutCommand).toHaveBeenCalledWith("thread.open", { thread: "s-1", focus: "true" });
  });

  it("only asks for the prompt when the thread's own tab has the focus", async () => {
    await beside(pane("p-1", [tab("t-1", "thread", "s-1")]), "p-1");
    stop = startSelectionBridge();
    const seq = useUiStore.getState().promptFocusSeq;
    putInThreadComposer("s-1", "Please update the page");
    expect(runLayoutCommand).not.toHaveBeenCalled();
    expect(useUiStore.getState().promptFocusSeq).toBe(seq + 1);
  });
});
