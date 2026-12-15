import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { ListBox } from "./list-box";

// jsdom has no layout to scroll.
Element.prototype.scrollIntoView = () => undefined;

const files = ["a.ts", "b.ts", "c.ts"];

it("picks a row by click and by key, and the cursor goes to the picked one", () => {
  const onPick = vi.fn();
  const list = (current: string | null) => <ListBox label="Files" items={files} renderItem={(key) => key} onPick={onPick} current={current} />;
  const { rerender } = render(list("b.ts"));
  const box = screen.getByRole("listbox", { name: "Files" });
  const at = () => screen.getAllByRole("option").filter((row) => row.getAttribute("aria-selected") === "true").map((row) => row.textContent);
  expect(at()).toEqual(["b.ts"]);
  fireEvent.keyDown(box, { key: "ArrowDown" });
  expect(at()).toEqual(["c.ts"]);
  expect(onPick).not.toHaveBeenCalled();
  fireEvent.keyDown(box, { key: "Enter" });
  fireEvent.click(screen.getByText("a.ts"));
  expect(onPick.mock.calls).toEqual([["c.ts"], ["a.ts"]]);
  rerender(list("c.ts"));
  expect(at()).toEqual(["c.ts"]);
});

it("draws a long list in part", () => {
  render(<ListBox label="Files" items={Array.from({ length: 10_000 }, (_, i) => `${String(i)}.ts`)} renderItem={(key) => key} onPick={() => undefined} maxHeight={300} />);
  expect(screen.queryAllByRole("option").length).toBeLessThan(200);
});
