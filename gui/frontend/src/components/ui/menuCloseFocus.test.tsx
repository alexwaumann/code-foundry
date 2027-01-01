import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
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
