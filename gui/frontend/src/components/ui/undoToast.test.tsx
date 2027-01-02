import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Toaster } from "./sonner";
import { dismissNotice, notify } from "@/lib/notify";
import { putAwayLook } from "@/stores/putAwayUndo";
import { dismissUndo, showUndoToast } from "@/stores/undoToast";

// The put-away Undo toast on the app's real card: the logic is stores/putAwayUndo.test.ts's;
// here what sonner draws of it.
const p = { kind: "save" as const, ids: ["s-1"], untilMs: null, names: ["Fix the login bug"], focused: "", places: {} };
const showUndo = (put: typeof p) => showUndoToast({ ...putAwayLook(put, Date.now()), undo: () => {} });

beforeEach(() => {
  vi.useFakeTimers();
  render(<Toaster position="bottom-right" offset={{ bottom: 20, right: 20, left: 20 }} />);
});

afterEach(() => {
  dismissUndo();
  dismissNotice();
  act(() => {
    vi.runAllTimers();
  });
  cleanup();
  vi.useRealTimers();
});

function list(el: HTMLElement): HTMLElement {
  const ol = el.closest<HTMLElement>("[data-sonner-toaster]");
  if (!ol) throw new Error("not in a toaster list");
  return ol;
}

describe("the undo toast", () => {
  it("shows bottom left, apart from the other toasts, with the chord inside Undo and a close button", () => {
    act(() => {
      notify({ level: "info", title: "Copied" });
      showUndo(p);
      vi.advanceTimersByTime(1); // sonner draws a new toast on its next tick
    });
    const undo = list(screen.getByText("Saved for later"));
    expect(undo.dataset.yPosition).toBe("bottom");
    expect(undo.dataset.xPosition).toBe("left");
    expect(undo.style.getPropertyValue("--offset-left")).toBe("20px");
    expect(list(screen.getByText("Copied")).dataset.xPosition).toBe("right");
    expect(screen.getByText("Fix the login bug").className).toContain("truncate");
    const button = screen.getByRole("button", { name: /^Undo/ });
    expect(button.querySelector("[data-chord]")?.textContent).toBe("⌘Z");
    expect(screen.getByRole("button", { name: /close/i })).toBeTruthy();
  });

  it("closes after the 8 seconds of every toast with a button, and not while the pointer is over it", () => {
    act(() => {
      showUndo(p);
      vi.advanceTimersByTime(7000);
    });
    expect(screen.queryByText("Saved for later")).not.toBeNull();
    act(() => {
      fireEvent.pointerOver(screen.getByText("Saved for later"));
      vi.advanceTimersByTime(20_000);
    });
    expect(screen.queryByText("Saved for later")).not.toBeNull();
    // Off the toast, it goes after the second that was left.
    act(() => {
      fireEvent.pointerOver(document.body);
      vi.advanceTimersByTime(1100);
    });
    // sonner takes the card away a moment after it is dismissed.
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(screen.queryByText("Saved for later")).toBeNull();
  });
});
