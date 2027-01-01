import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from "./context-menu";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "./dropdown-menu";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/** A page's ⋯ menu, whose Comment asks the app for its dialog, which takes the keyboard. */
function Menu({ onPick }: { onPick?: () => void }) {
  return <>
    <DropdownMenu>
      <DropdownMenuTrigger>Actions</DropdownMenuTrigger>
      <DropdownMenuContent><DropdownMenuItem onSelect={onPick}>Comment</DropdownMenuItem></DropdownMenuContent>
    </DropdownMenu>
    <textarea aria-label="Elsewhere" />
  </>;
}

const open = async () => {
  fireEvent.pointerDown(screen.getByText("Actions"), { button: 0, ctrlKey: false, pointerType: "mouse" });
  return screen.findByText("Comment");
};
const pick = async () => {
  fireEvent.click(await open());
  await waitFor(() => { expect(screen.queryByText("Comment")).toBeNull(); });
};
/** The app's dialog took the keyboard: the page's document no longer has the focus. */
const leave = () => { vi.spyOn(document, "hasFocus").mockReturnValue(false); };
/** The keyboard came back to the page: its window's focus. */
const comeBack = () => {
  vi.restoreAllMocks();
  act(() => { window.dispatchEvent(new Event("focus")); });
};

describe("a menu closing", () => {
  it("with the keyboard still in its document, gives its trigger the focus back", async () => {
    render(<Menu />);
    await pick();
    expect(document.activeElement).toBe(screen.getByText("Actions"));
  });

  it("after its item gave the keyboard elsewhere, focuses nothing: its trigger has the focus once the keyboard is back", async () => {
    render(<Menu onPick={leave} />);
    await pick();
    expect(document.activeElement).toBe(document.body);
    comeBack();
    expect(document.activeElement).toBe(screen.getByText("Actions"));
  });

  it("with the keyboard back and somewhere in the document already, its trigger takes nothing", async () => {
    render(<Menu onPick={leave} />);
    await pick();
    screen.getByLabelText("Elsewhere").focus();
    comeBack();
    expect(document.activeElement).toBe(screen.getByLabelText("Elsewhere"));
  });
});

describe("a menu whose component took its close over (it prevented Radix's hand back)", () => {
  const takeOver = (e: Event) => { e.preventDefault(); };

  it("a dropdown that left the keyboard on nothing: its trigger", async () => {
    render(<>
      <DropdownMenu>
        <DropdownMenuTrigger>More</DropdownMenuTrigger>
        <DropdownMenuContent onCloseAutoFocus={takeOver}><DropdownMenuItem>Logs</DropdownMenuItem></DropdownMenuContent>
      </DropdownMenu>
    </>);
    fireEvent.pointerDown(screen.getByText("More"), { button: 0, ctrlKey: false, pointerType: "mouse" });
    fireEvent.click(await screen.findByText("Logs"));
    await waitFor(() => { expect(screen.queryByText("Logs")).toBeNull(); });
    await waitFor(() => { expect(document.activeElement).toBe(screen.getByText("More")); });
  });

  it("a context menu, which has no trigger to go back to: what had the keyboard as it opened", async () => {
    render(<>
      <ContextMenu>
        <ContextMenuTrigger><div data-testid="row" tabIndex={0}>Port renderer</div></ContextMenuTrigger>
        <ContextMenuContent onCloseAutoFocus={takeOver}><ContextMenuItem>Snooze</ContextMenuItem></ContextMenuContent>
      </ContextMenu>
    </>);
    screen.getByTestId("row").focus();
    fireEvent.contextMenu(screen.getByTestId("row"));
    fireEvent.click(await screen.findByText("Snooze"));
    await waitFor(() => { expect(screen.queryByText("Snooze")).toBeNull(); });
    await waitFor(() => { expect(document.activeElement).toBe(screen.getByTestId("row")); });
  });
});
