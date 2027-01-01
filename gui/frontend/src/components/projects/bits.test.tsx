import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Broom } from "lucide-react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { tooltipText } from "@/test/tooltip";
import { HeaderButton, SectionHeader } from "./bits";

afterEach(cleanup);

/** jsdom has no layout: the label reads as cut (its text wider than its box) or as fitting. */
function cut(label: HTMLElement, isCut: boolean) {
  Object.defineProperty(label, "clientWidth", { configurable: true, value: 60 });
  Object.defineProperty(label, "clientHeight", { configurable: true, value: 18 });
  Object.defineProperty(label, "scrollWidth", { configurable: true, value: isCut ? 120 : 60 });
  Object.defineProperty(label, "scrollHeight", { configurable: true, value: 18 });
  label.style.overflowX = "hidden";
  label.style.overflowY = "hidden";
}

describe("HeaderButton", () => {
  it.each([
    ["cut by a narrow pane: the tooltip shows the whole label", true, "Clean up…"],
    ["whole: no tooltip, as it would repeat the label", false, null],
  ])("%s", (_name, isCut, want) => {
    const onClick = vi.fn();
    render(<SectionHeader label="Worktrees without threads" count={2} right={<HeaderButton variant="ghost" icon={<Broom />} label="Clean up…" data-testid="b" onClick={onClick} />} />);
    const button = screen.getByTestId("b");
    const label = button.querySelector<HTMLElement>(".truncate");
    expect(label?.textContent).toBe("Clean up…");
    cut(label as HTMLElement, isCut);
    expect(tooltipText(button)).toBe(want);
    fireEvent.click(button);
    expect(onClick).toHaveBeenCalledOnce();
  });
});
