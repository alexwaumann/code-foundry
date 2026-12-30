import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Dialog, DialogContent, DialogTitle } from "./dialog";

// jsdom runs no animations: with a name for the closed content's, Radix keeps it until it ends.
beforeEach(() => {
  const computed = window.getComputedStyle.bind(window);
  vi.spyOn(window, "getComputedStyle").mockImplementation((el, pseudo) => new Proxy(computed(el, pseudo), {
    get: (style, key) => {
      if (key === "animationName") return (el as HTMLElement).dataset.state === "closed" ? "leaving" : "none";
      const value: unknown = Reflect.get(style, key, style);
      return typeof value === "function" ? value.bind(style) as unknown : value;
    },
  }));
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

/** Its exit animation ends: jsdom has no AnimationEvent, and Radix matches the animation's name. */
function ended(el: HTMLElement) {
  el.dispatchEvent(Object.assign(new Event("animationend", { bubbles: true }), { animationName: "leaving" }));
}

/** A question as the confirm store keeps it: there while asked, null once answered. */
function Asked({ onClosed }: { onClosed?: () => void }) {
  const [asked, setAsked] = useState<{ title: string; tone: string } | null>({ title: "Close #142?", tone: "neutral" });
  return (
    <Dialog open={asked !== null} onOpenChange={(open) => { if (!open) setAsked(null); }}>
      <DialogContent data-testid="content" data-tone={asked?.tone ?? "warning"} className={asked ? "asked" : "unasked"} onCloseAutoFocus={onClosed}>
        <DialogTitle>{asked?.title ?? ""}</DialogTitle>
        <button type="button" onClick={() => { setAsked(null); }}>{asked ? "Close" : "Confirm"}</button>
      </DialogContent>
    </Dialog>
  );
}

describe("DialogContent while it closes", () => {
  it("draws what it drew last while open, until its exit animation ends", () => {
    render(<Asked />);
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    const content = screen.getByTestId("content");
    expect(content.dataset.state).toBe("closed");
    // The state behind it is gone; what it draws is not.
    expect(screen.getByRole("heading").textContent).toBe("Close #142?");
    expect(screen.getByRole("button").textContent).toBe("Close");
    expect(content.dataset.tone).toBe("neutral");
    expect(content.className).toContain("asked");
    act(() => { ended(content); });
    expect(screen.queryByTestId("content")).toBeNull();
  });

  it("calls its current handlers, not those of its last open render", async () => {
    const first = vi.fn();
    const later = vi.fn();
    const { rerender } = render(<Asked onClosed={first} />);
    fireEvent.keyDown(screen.getByTestId("content"), { key: "Escape" });
    rerender(<Asked onClosed={later} />);
    act(() => { ended(screen.getByTestId("content")); });
    // Radix hands focus back a task after the content has gone.
    await act(() => new Promise((done) => setTimeout(done, 0)));
    expect(later).toHaveBeenCalledOnce();
    expect(first).not.toHaveBeenCalled();
  });

  it("opens again with what it is given then", () => {
    function Twice() {
      const [title, setTitle] = useState<string | null>("First?");
      return (
        <>
          <button type="button" onClick={() => { setTitle("Second?"); }}>again</button>
          <Dialog open={title !== null} onOpenChange={(open) => { if (!open) setTitle(null); }}>
            <DialogContent data-testid="content"><DialogTitle>{title ?? ""}</DialogTitle></DialogContent>
          </Dialog>
        </>
      );
    }
    render(<Twice />);
    fireEvent.keyDown(screen.getByTestId("content"), { key: "Escape" });
    act(() => { ended(screen.getByTestId("content")); });
    fireEvent.click(screen.getByRole("button", { name: "again" }));
    expect(screen.getByRole("heading").textContent).toBe("Second?");
  });

  it("keeps an uncontrolled dialog's own open state", () => {
    render(
      <Dialog defaultOpen>
        <DialogContent data-testid="content"><DialogTitle>Help</DialogTitle></DialogContent>
      </Dialog>,
    );
    fireEvent.keyDown(screen.getByTestId("content"), { key: "Escape" });
    expect(screen.getByTestId("content").dataset.state).toBe("closed");
    act(() => { ended(screen.getByTestId("content")); });
    expect(screen.queryByTestId("content")).toBeNull();
  });
});
