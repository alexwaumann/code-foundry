import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { SegmentedTabs } from "./panel";

afterEach(cleanup);
it("moves and wraps the one tab stop without swallowing app chords", () => {
  const change = vi.fn();
  render(<SegmentedTabs label="Sections" items={[{ id: "one", label: "One" }, { id: "two", label: "Two" }]} value="one" onChange={change} />);
  const one = screen.getByRole("tab", { name: "One" });
  expect(one.tabIndex).toBe(0);
  fireEvent.keyDown(one, { key: "ArrowLeft", metaKey: true });
  expect(change).not.toHaveBeenCalled();
  fireEvent.keyDown(one, { key: "ArrowLeft" });
  expect(change).toHaveBeenCalledWith("two");
  expect(document.activeElement).toBe(screen.getByRole("tab", { name: "Two" }));
});
