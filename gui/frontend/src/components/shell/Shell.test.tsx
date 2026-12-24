import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { layoutOf, pane, seedLayout, space, tab } from "@/test/shellLayout";

// The grid is not what this is about: once the layout arrives, an empty stand-in.
vi.mock("./PaneGrid", () => ({ PaneGrid: () => null }));
vi.mock("@/components/needs/NeedsPopup", () => ({ NeedsPopup: () => null }));

const { LAYOUT_WAIT_MS, Shell } = await import("./Shell");
const { resetLayout } = await import("@/stores/layout");

beforeEach(() => {
  vi.useFakeTimers();
  resetLayout();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  resetLayout();
});

describe("a window waiting for its layout", () => {
  it("says so once it has waited, until the layout is in", async () => {
    render(<Shell />);
    act(() => {
      vi.advanceTimersByTime(LAYOUT_WAIT_MS - 1);
    });
    expect(screen.queryByTestId("shell-notice")).toBeNull();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.getByTestId("shell-notice").getAttribute("data-notice")).toBe("no-layout");
    await act(async () => {
      await seedLayout(layoutOf([space(pane("p-1", [tab("t-1", "prs")]), "p-1")]));
    });
    expect(screen.queryByTestId("shell-notice")).toBeNull();
  });
});
