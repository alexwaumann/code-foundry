import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CONFIRM_ARM_MS } from "@/lib/useArmed";
import { Dialog, DialogBody, DialogButton, DialogButtons, DialogContent, DialogHeader, DialogNotice, DialogStep, DialogTitle } from "./dialog";
import { RadioGroup, RadioGroupChoice } from "./radio-group";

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

describe("the frame (DialogContent width)", () => {
  /** A framed form: a field, a left group, Cancel and the main button. */
  function Form({ onMain, field = true, disabled = false, guarded = false }: { onMain: () => void; field?: boolean; disabled?: boolean; guarded?: boolean }) {
    return (
      <Dialog open>
        <DialogContent width={448} guarded={guarded} data-testid="content" aria-describedby={undefined}>
          <DialogHeader><DialogTitle>New workspace</DialogTitle></DialogHeader>
          <DialogBody>
            <form onSubmit={(e) => { e.preventDefault(); onMain(); }}>
              {field && <input aria-label="Name" />}
              <button type="submit" hidden>send</button>
            </form>
          </DialogBody>
          <DialogNotice tone="error">Not created.</DialogNotice>
          <DialogButtons start={<DialogButton>Open folder</DialogButton>}>
            <DialogButton>Cancel</DialogButton>
            <DialogButton main disabled={disabled} onClick={onMain}>Create</DialogButton>
          </DialogButtons>
        </DialogContent>
      </Dialog>
    );
  }

  it("a note is a muted line at the row's left, before its buttons", () => {
    render(
      <Dialog open>
        <DialogContent width={448} aria-describedby={undefined}>
          <DialogHeader><DialogTitle>Registries</DialogTitle></DialogHeader>
          <DialogButtons note="Saved as you change it">
            <DialogButton main>Close</DialogButton>
          </DialogButtons>
        </DialogContent>
      </Dialog>,
    );
    const row = document.querySelector("[data-slot=dialog-buttons]");
    const note = row?.firstElementChild;
    expect(note?.getAttribute("data-slot")).toBe("dialog-buttons-note");
    expect(note?.textContent).toBe("Saved as you change it");
    expect(note?.className).toContain("text-cf-text-muted");
    expect(note?.nextElementSibling?.textContent).toBe("Close");
  });

  it("gives the keyboard to its first field when it opens, never a button", () => {
    render(<Form onMain={vi.fn()} />);
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Name" }));
  });

  it("with no field, gives it to the dialog itself", () => {
    render(<Form onMain={vi.fn()} field={false} />);
    expect(document.activeElement).toBe(screen.getByTestId("content"));
  });

  it("⌘Enter presses the main button, from a field too; plain Enter does not, nor sends the form", () => {
    const main = vi.fn();
    render(<Form onMain={main} />);
    const field = screen.getByRole("textbox", { name: "Name" });
    const enter = fireEvent.keyDown(field, { key: "Enter" });
    expect(enter).toBe(false); // its default, the form's submission, is prevented
    expect(main).not.toHaveBeenCalled();
    fireEvent.keyDown(field, { key: "Enter", metaKey: true });
    expect(main).toHaveBeenCalledOnce();
    fireEvent.keyDown(screen.getByTestId("content"), { key: "Enter", metaKey: true, repeat: true });
    expect(main).toHaveBeenCalledOnce();
  });

  it("⌘Enter presses nothing while the main button is disabled", () => {
    const main = vi.fn();
    render(<Form onMain={main} disabled />);
    fireEvent.keyDown(screen.getByTestId("content"), { key: "Enter", metaKey: true });
    expect(main).not.toHaveBeenCalled();
  });

  it("⌘Enter on a radio presses the main button; plain Enter there does not", () => {
    const main = vi.fn();
    render(
      <Dialog open>
        <DialogContent width={448} data-testid="content" aria-describedby={undefined}>
          <DialogTitle>Edit action</DialogTitle>
          <RadioGroup defaultValue="play" aria-label="Icon">
            <RadioGroupChoice value="play">Play</RadioGroupChoice>
            <RadioGroupChoice value="box">Box</RadioGroupChoice>
          </RadioGroup>
          <DialogButtons>
            <DialogButton main onClick={main}>Save</DialogButton>
          </DialogButtons>
        </DialogContent>
      </Dialog>,
    );
    const radio = screen.getByRole("radio", { name: "Play" });
    fireEvent.keyDown(radio, { key: "Enter" });
    expect(main).not.toHaveBeenCalled();
    fireEvent.keyDown(radio, { key: "Enter", metaKey: true });
    expect(main).toHaveBeenCalledOnce();
  });

  it("leaves a button's own Enter to it", () => {
    render(<Form onMain={vi.fn()} />);
    const cancel = screen.getByRole("button", { name: "Cancel" });
    expect(fireEvent.keyDown(cancel, { key: "Enter" })).toBe(true);
  });

  it("draws the row: the left group, then the others, the main one last; the notice above it in its tone", () => {
    render(<Form onMain={vi.fn()} />);
    const row = screen.getByTestId("content").querySelector("[data-slot=dialog-buttons]");
    expect([...(row?.querySelectorAll("button") ?? [])].map((b) => b.textContent)).toEqual(["Open folder", "Cancel", "Create"]);
    expect(screen.getByRole("alert").textContent).toBe("Not created.");
    expect(screen.getByRole("alert").className).toContain("text-cf-error-text");
    expect(screen.getByTestId("content").querySelector("svg")).toBeNull();
  });

  describe("guarded", () => {
    beforeEach(() => { vi.useFakeTimers(); });
    afterEach(() => { vi.useRealTimers(); });

    it("its main button takes no press for a moment and looks the same meanwhile; its others take one at once", () => {
      const main = vi.fn();
      render(<Form onMain={main} guarded field={false} />);
      const create = screen.getByRole("button", { name: "Create" });
      const look = create.className;
      expect(create.getAttribute("aria-disabled")).toBe("true");
      fireEvent.click(create);
      expect(main).not.toHaveBeenCalled();
      expect(screen.getByRole("button", { name: "Cancel" }).getAttribute("aria-disabled")).toBeNull();
      act(() => { vi.advanceTimersByTime(CONFIRM_ARM_MS + 10); });
      expect(create.className).toBe(look);
      fireEvent.click(create);
      expect(main).toHaveBeenCalledOnce();
    });
  });

  it("draws a × only when asked for", () => {
    const { rerender } = render(<Dialog open><DialogContent width={560} aria-describedby={undefined}><DialogTitle>Picture</DialogTitle></DialogContent></Dialog>);
    expect(screen.queryByRole("button", { name: "Close" })).toBeNull();
    rerender(<Dialog open><DialogContent width={560} closeButton aria-describedby={undefined}><DialogTitle>Picture</DialogTitle></DialogContent></Dialog>);
    expect(screen.getByRole("button", { name: "Close" })).toBeTruthy();
  });
});

describe("one question right after another", () => {
  it("gives the next one the keyboard when it opens before the last one's exit is over", () => {
    function Asks() {
      const [asked, setAsked] = useState<string | null>("Keep this project?");
      return (
        <Dialog open={asked !== null}>
          <DialogContent width={448} data-testid="content" aria-describedby={undefined}>
            <DialogHeader><DialogTitle>{asked ?? ""}</DialogTitle></DialogHeader>
            <DialogButtons key={asked}>
              <DialogButton onClick={() => { setAsked(null); }}>Cancel</DialogButton>
              <DialogButton main destructive onClick={() => { setAsked(null); queueMicrotask(() => { setAsked("Delete this folder?"); }); }}>Delete folder</DialogButton>
            </DialogButtons>
          </DialogContent>
        </Dialog>
      );
    }
    render(<Asks />);
    const del = screen.getByRole("button", { name: "Delete folder" });
    del.focus();
    act(() => { del.click(); });
    return vi.waitFor(() => {
      expect(screen.getByRole("heading").textContent).toBe("Delete this folder?");
      expect(document.activeElement).toBe(screen.getByTestId("content"));
    });
  });
});

describe("DialogStep", () => {
  /** The edit dialog with its delete step, as the sketch has it. */
  function Edit({ onClose = vi.fn() }: { onClose?: () => void }) {
    const [asking, setAsking] = useState(false);
    return (
      <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
        <DialogContent width={448} data-testid="content" aria-describedby={undefined}>
          <DialogStep shown={!asking} data-testid="form">
            <DialogHeader><DialogTitle>Edit action</DialogTitle></DialogHeader>
            <DialogBody><input aria-label="Name" defaultValue="Install deps" /></DialogBody>
            <DialogButtons start={<DialogButton destructive onClick={() => { setAsking(true); }}>Delete…</DialogButton>}>
              <DialogButton>Cancel</DialogButton>
              <DialogButton main>Save</DialogButton>
            </DialogButtons>
          </DialogStep>
          <DialogStep shown={asking} onBack={() => { setAsking(false); }} data-testid="ask">
            <DialogHeader><DialogTitle>Delete “Install deps”?</DialogTitle></DialogHeader>
            <DialogButtons>
              <DialogButton onClick={() => { setAsking(false); }}>Back</DialogButton>
              <DialogButton main destructive>Delete</DialogButton>
            </DialogButtons>
          </DialogStep>
        </DialogContent>
      </Dialog>
    );
  }

  it("shows one step; the other stays mounted, out of reach", () => {
    render(<Edit />);
    expect(screen.getByTestId("form").hasAttribute("inert")).toBe(false);
    expect(screen.getByTestId("ask").hasAttribute("inert")).toBe(true);
    expect(screen.getByTestId("ask").getAttribute("aria-hidden")).toBe("true");
  });

  it("goes to the question with the dialog focused, and Escape comes back to the field, its text and cursor as they were", () => {
    const onClose = vi.fn();
    render(<Edit onClose={onClose} />);
    const name = screen.getByRole<HTMLInputElement>("textbox", { name: "Name" });
    fireEvent.change(name, { target: { value: "Install all deps" } });
    name.setSelectionRange(8, 11);
    fireEvent.click(screen.getByRole("button", { name: "Delete…" }));
    expect(screen.getByTestId("form").hasAttribute("inert")).toBe(true);
    expect(document.activeElement).toBe(screen.getByTestId("content"));
    fireEvent.keyDown(screen.getByTestId("content"), { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByTestId("ask").hasAttribute("inert")).toBe(true);
    expect(document.activeElement).toBe(name);
    expect(name.value).toBe("Install all deps");
    expect([name.selectionStart, name.selectionEnd]).toEqual([8, 11]);
    // With the form back, Escape closes the dialog.
    fireEvent.keyDown(screen.getByTestId("content"), { key: "Escape" });
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("⌘Enter presses the main button of the step that shows", () => {
    render(<Edit />);
    const save = vi.fn();
    screen.getByRole("button", { name: "Save" }).addEventListener("click", save);
    fireEvent.click(screen.getByRole("button", { name: "Delete…" }));
    const del = vi.fn();
    screen.getByRole("button", { name: "Delete", hidden: true }).addEventListener("click", del);
    fireEvent.keyDown(screen.getByTestId("content"), { key: "Enter", metaKey: true });
    expect(del).toHaveBeenCalledOnce();
    expect(save).not.toHaveBeenCalled();
  });
});
