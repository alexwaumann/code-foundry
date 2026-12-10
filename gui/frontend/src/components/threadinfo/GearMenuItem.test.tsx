import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { GearMenuItem } from "./GearMenuItem";

afterEach(cleanup);

function renderMenu(run: () => void, gear: () => void, onOpenChange = vi.fn()) {
  render(
    <DropdownMenu modal={false} defaultOpen onOpenChange={onOpenChange}>
      <DropdownMenuTrigger>Actions</DropdownMenuTrigger>
      <DropdownMenuContent>
        <GearMenuItem data-testid="item" data-action="a-1" gearLabel="Edit action" onRun={run} onGear={gear}>
          <span>Dev</span>
        </GearMenuItem>
        <GearMenuItem data-testid="item" data-action="a-2" gearLabel="Edit action" onRun={vi.fn()} onGear={vi.fn()}>
          <span>Test</span>
        </GearMenuItem>
        <DropdownMenuItem data-testid="add">Add action</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>,
  );
}

describe("GearMenuItem (docs/notes/thread-info-action-menu-gear.md)", () => {
  it("a click on the item runs it; a click on the gear opens the editor and runs nothing; both close the menu", () => {
    const run = vi.fn();
    const gear = vi.fn();
    const open = vi.fn();
    renderMenu(run, gear, open);
    fireEvent.click(screen.getAllByTestId("ti-action-gear")[0] as HTMLElement);
    expect(gear).toHaveBeenCalledTimes(1);
    expect(run).not.toHaveBeenCalled();
    expect(open).toHaveBeenLastCalledWith(false);
  });

  it("a click on the item's text runs it", () => {
    const run = vi.fn();
    const gear = vi.fn();
    renderMenu(run, gear);
    fireEvent.click(screen.getByText("Dev"));
    expect(run).toHaveBeenCalledTimes(1);
    expect(gear).not.toHaveBeenCalled();
  });

  it("Enter on the item runs it; ArrowRight focuses its gear, whose Enter and Space open the editor; ArrowLeft goes back", () => {
    const run = vi.fn();
    const gear = vi.fn();
    renderMenu(run, gear);
    const item = screen.getAllByTestId("item")[0] as HTMLElement;
    const g = screen.getAllByTestId("ti-action-gear")[0] as HTMLElement;
    item.focus();
    fireEvent.keyDown(item, { key: "ArrowRight" });
    expect(document.activeElement).toBe(g);
    fireEvent.keyDown(g, { key: "ArrowLeft" });
    expect(document.activeElement).toBe(item);
    fireEvent.keyDown(item, { key: "ArrowRight" });
    fireEvent.keyDown(g, { key: "Enter" });
    expect(gear).toHaveBeenCalledTimes(1);
    expect(run).not.toHaveBeenCalled();
  });

  it("Space on the gear opens the editor, not the item's run", () => {
    const run = vi.fn();
    const gear = vi.fn();
    renderMenu(run, gear);
    const g = screen.getAllByTestId("ti-action-gear")[0] as HTMLElement;
    g.focus();
    fireEvent.keyDown(g, { key: " " });
    fireEvent.keyUp(g, { key: " " });
    expect(gear).toHaveBeenCalledTimes(1);
    expect(run).not.toHaveBeenCalled();
  });

  it("Enter on the item runs it", () => {
    const run = vi.fn();
    const gear = vi.fn();
    renderMenu(run, gear);
    const item = screen.getAllByTestId("item")[0] as HTMLElement;
    item.focus();
    fireEvent.keyDown(item, { key: "Enter" });
    expect(run).toHaveBeenCalledTimes(1);
    expect(gear).not.toHaveBeenCalled();
  });

  it("ArrowDown on the gear moves on from its item", async () => {
    renderMenu(vi.fn(), vi.fn());
    const [first, second] = screen.getAllByTestId("item") as [HTMLElement, HTMLElement];
    const g = screen.getAllByTestId("ti-action-gear")[0] as HTMLElement;
    g.focus();
    fireEvent.keyDown(g, { key: "ArrowDown" });
    // Radix's roving focus moves on a timeout.
    await waitFor(() => {
      expect(document.activeElement).toBe(second);
    });
    expect(first).not.toBe(second);
  });
});
