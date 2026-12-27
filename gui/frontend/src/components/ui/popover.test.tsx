import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Popover, PopoverContent, PopoverTrigger } from "./popover";

afterEach(cleanup);

/** The keyboard went elsewhere in the app, as the page's host says (pageHost.js, browserPageRelay.js). */
const leave = () => {
  act(() => { window.dispatchEvent(new Event("cf-keyboard-left")); });
};
/** The user went to another app: the window's blur alone. */
const otherApp = () => {
  act(() => { window.dispatchEvent(new Event("blur")); });
};

function Picker({ onOpenChange }: { onOpenChange?: (open: boolean) => void }) {
  return <Popover onOpenChange={onOpenChange}>
    <PopoverTrigger>Side</PopoverTrigger>
    <PopoverContent><input aria-label="Ref" /></PopoverContent>
  </Popover>;
}

/** A popover with the user's own words in it, kept open as the app's line comment is. */
function Comment() {
  return <Popover>
    <PopoverTrigger>Comment</PopoverTrigger>
    <PopoverContent onInteractOutside={(e) => { e.preventDefault(); }}><textarea aria-label="Note" /></PopoverContent>
  </Popover>;
}

describe("a popover in a page", () => {
  it("closes when the keyboard went elsewhere in the app, and does not focus its trigger again", async () => {
    const changed = vi.fn();
    render(<Picker onOpenChange={changed} />);
    fireEvent.click(screen.getByText("Side"));
    expect(await screen.findByLabelText("Ref")).toBeTruthy();
    leave();
    await waitFor(() => { expect(screen.queryByLabelText("Ref")).toBeNull(); });
    expect(changed).toHaveBeenLastCalledWith(false);
    // Focused again it would take the keyboard back from what the user pressed.
    await new Promise((done) => setTimeout(done, 20));
    expect(document.activeElement).not.toBe(screen.getByText("Side"));
  });

  it("closed by the user, it still gives the focus back to its trigger", async () => {
    render(<Picker />);
    fireEvent.click(screen.getByText("Side"));
    fireEvent.keyDown(await screen.findByLabelText("Ref"), { key: "Escape" });
    await waitFor(() => { expect(screen.queryByLabelText("Ref")).toBeNull(); });
    await waitFor(() => { expect(document.activeElement).toBe(screen.getByText("Side")); });
  });

  it("a controlled one tells its owner, and a closed one hears nothing", () => {
    const changed = vi.fn();
    const { rerender } = render(<Popover open={false} onOpenChange={changed}><PopoverTrigger>Side</PopoverTrigger><PopoverContent>Refs</PopoverContent></Popover>);
    leave();
    expect(changed).not.toHaveBeenCalled();
    rerender(<Popover open onOpenChange={changed}><PopoverTrigger>Side</PopoverTrigger><PopoverContent>Refs</PopoverContent></Popover>);
    leave();
    expect(changed).toHaveBeenCalledExactlyOnceWith(false);
  });

  it("one with the user's words that keeps itself open on an interaction outside keeps them", async () => {
    render(<Comment />);
    fireEvent.click(screen.getByText("Comment"));
    fireEvent.change(await screen.findByLabelText("Note"), { target: { value: "half a thought" } });
    leave();
    expect(screen.getByLabelText<HTMLTextAreaElement>("Note").value).toBe("half a thought");
  });

  it("switching to another app closes nothing", async () => {
    render(<Picker />);
    fireEvent.click(screen.getByText("Side"));
    expect(await screen.findByLabelText("Ref")).toBeTruthy();
    otherApp();
    expect(screen.getByLabelText("Ref")).toBeTruthy();
  });
});
