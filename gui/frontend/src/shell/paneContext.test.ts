import { afterEach, describe, expect, it } from "vitest";
import { paneServesFocusNow } from "./paneContext";
import { resetLayout } from "@/stores/layout";
import { layoutOf, pane, row, seedLayout, space, tab } from "@/test/shellLayout";

afterEach(() => {
  resetLayout();
});

describe("paneServesFocusNow", () => {
  it.each([
    { name: "outside the shell", paneId: null, want: true },
    { name: "the space's focused pane", paneId: "p-1", want: true },
    { name: "a pane that is not the focus", paneId: "p-2", want: false },
    { name: "a pane that is gone", paneId: "p-gone", want: false },
  ])("$name", async ({ paneId, want }) => {
    await seedLayout(layoutOf([space(row("r", [pane("p-1", [tab("t-1", "compose")]), pane("p-2", [tab("t-2", "compose")])]), "p-1")]));
    expect(paneServesFocusNow(paneId)).toBe(want);
  });
});
