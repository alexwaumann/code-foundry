import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import MarkdownBody from "./MarkdownBody";

afterEach(cleanup);

it("retains source indexes and exact Markdown for nested tasks, starting at zero", () => {
  const text = "- [ ] Ship **now**\n  - [x] Test\n\n```\n- [ ] Example\n```";
  const task = vi.fn();
  const ui = render(<MarkdownBody text={text} onTask={task} />);
  const boxes = screen.getAllByRole("checkbox");
  expect(boxes).toHaveLength(2);
  boxes.forEach((box) => { fireEvent.click(box); });
  expect(task.mock.calls).toEqual([
    [{ index: 0, checked: false, text: "Ship **now**" }, true],
    [{ index: 1, checked: true, text: "Test" }, false],
  ]);
  ui.rerender(<MarkdownBody text={text} taskOverrides={new Map([[0, true], [1, false]])} />);
  expect((boxes[0] as HTMLInputElement).checked).toBe(true);
  expect((boxes[1] as HTMLInputElement).checked).toBe(false);
  ui.rerender(<MarkdownBody text={text} />);
  expect((boxes[0] as HTMLInputElement).checked).toBe(false);
  expect((screen.getAllByRole("checkbox")[0] as HTMLInputElement).disabled).toBe(true);
});

it("has no implicit navigation, remote images or raw HTML controls", () => {
  const onLink = vi.fn();
  const ui = render(<MarkdownBody text={'[PR](https://github.com/a/b/pull/3) [relative](/path) ![Logo](https://example.org/img)\n\n<input type="checkbox">'} onLink={onLink} />);
  expect(ui.container.querySelector("img, a, input")).toBeNull();
  expect(screen.getAllByRole("button")).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "PR" }));
  expect(onLink).toHaveBeenCalledExactlyOnceWith("https://github.com/a/b/pull/3");
});
