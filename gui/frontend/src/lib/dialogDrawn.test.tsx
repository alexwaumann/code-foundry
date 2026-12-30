import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { DialogOpenContext, useDrawnValue } from "./dialogDrawn";

afterEach(cleanup);

function Shows({ value, hold }: { value: string; hold?: boolean }) {
  return <p>{useDrawnValue(value, hold)}</p>;
}

function In({ open, value, hold }: { open: boolean | undefined; value: string; hold?: boolean }) {
  return <DialogOpenContext.Provider value={open}><Shows value={value} hold={hold} /></DialogOpenContext.Provider>;
}

describe("useDrawnValue", () => {
  it.each([
    { name: "follows the value while the dialog is open", open: true, hold: false, want: "3 tabs" },
    { name: "follows it outside any dialog", open: undefined, hold: false, want: "3 tabs" },
    { name: "keeps the last open one while the dialog closes", open: false, hold: false, want: "2 tabs" },
    { name: "keeps it while held (its action has begun)", open: true, hold: true, want: "2 tabs" },
  ])("$name", ({ open, hold, want }) => {
    const { rerender } = render(<In open value="2 tabs" />);
    rerender(<In open={open} hold={hold} value="3 tabs" />);
    expect(screen.getByRole("paragraph").textContent).toBe(want);
  });

  it("follows again once the dialog opens again", () => {
    const { rerender } = render(<In open value="first" />);
    rerender(<In open={false} value="" />);
    rerender(<In open value="second" />);
    expect(screen.getByRole("paragraph").textContent).toBe("second");
  });
});
