import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { CONFIRM_ARM_MS } from "@/lib/useArmed";
import {
  Dialog,
  DialogBody,
  DialogButton,
  DialogButtons,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogStep,
  DialogTitle,
  DialogTrigger,
  type DialogCancelReason,
} from "./dialog";

function must<T>(value: T | null | undefined, what: string): T {
  if (value == null) throw new Error("no " + what);
  return value;
}

/** The page client's dialogWindows (pageClient.js), with a frame for the window the page would open. */
function fakeWindows({ refuse = "", inPane = false } = {}) {
  const frames: HTMLIFrameElement[] = [];
  const on: { request: (reason: string) => void; gone: () => void }[] = [];
  const api = {
    open: vi.fn((hooks: { request: (reason: string) => void; gone: () => void }) => {
      if (refuse) return Promise.resolve({ ok: false as const, error: refuse });
      on.push(hooks);
      if (inPane) return Promise.resolve({ ok: true as const, key: "p1", window: null });
      const frame = document.createElement("iframe");
      document.body.append(frame);
      // jsdom lays nothing out: every element of the window is on screen (dialog.tsx's usable for Tab),
      // and a step out of sight is told by its inert.
      const win = frame.contentWindow as unknown as typeof window;
      win.Element.prototype.getClientRects = () => ({ length: 1 }) as DOMRectList;
      // As the app lays its window out, over the whole app.
      Object.defineProperty(win, "innerWidth", { value: 1200 });
      Object.defineProperty(win, "innerHeight", { value: 800 });
      win.requestAnimationFrame = (run) => window.setTimeout(() => { run(0); }, 0);
      win.cancelAnimationFrame = (id) => { window.clearTimeout(id); };
      frames.push(frame);
      return Promise.resolve({ ok: true as const, key: "d" + String(frames.length), window: must(frame.contentWindow, "window") });
    }),
    drawn: vi.fn(),
    close: vi.fn(),
  };
  (window as unknown as { cfView?: unknown }).cfView = { dialogWindows: api };
  const doc = () => must(frames.at(-1)?.contentDocument, "dialog document");
  return { api, on, doc };
}

/** Until the dialog drew into its window (its stylesheets and fonts first, then two frames). */
async function drawn(doc: () => Document) {
  return waitFor(() => {
    const frame = doc().querySelector<HTMLElement>('[data-slot="dialog-content"][data-drawn]');
    if (!frame) throw new Error("the dialog did not draw");
    return frame;
  });
}

function key(doc: Document, init: KeyboardEventInit) {
  const target = doc.activeElement ?? doc.body;
  act(() => { target.dispatchEvent(new (doc.defaultView as unknown as typeof window).KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init })); });
}

/** Past the dialog's first moment, in which its main and destructive buttons take no press. */
async function armed() {
  await act(async () => { await new Promise((done) => { setTimeout(done, CONFIRM_ARM_MS + 50); }); });
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  delete (window as unknown as { cfView?: unknown }).cfView;
  document.body.replaceChildren();
});

function Release({ onClose = vi.fn(), keep = false }: { onClose?: (reason?: DialogCancelReason) => void; keep?: boolean }) {
  const [open, setOpen] = useState(true);
  const [deleting, setDeleting] = useState(false);
  const [saved, setSaved] = useState("");
  return (
    <>
      <p>{saved}</p>
      <Dialog open={open} onOpenChange={(next, reason) => { onClose(reason); if (!keep) setOpen(next); }}>
        <DialogContent>
          <DialogStep shown={!deleting}>
            <DialogHeader><DialogTitle>Edit v0.30.0</DialogTitle></DialogHeader>
            <DialogBody><input aria-label="Notes" defaultValue="" /></DialogBody>
            <DialogButtons start={<DialogButton onClick={() => { setDeleting(true); }}>Delete release…</DialogButton>}>
              <DialogClose asChild><DialogButton>Cancel</DialogButton></DialogClose>
              <DialogButton main onClick={() => { setSaved("saved"); setOpen(false); }}>Save</DialogButton>
            </DialogButtons>
          </DialogStep>
          <DialogStep shown={deleting} onBack={() => { setDeleting(false); }}>
            <DialogHeader><DialogTitle>Delete v0.30.0?</DialogTitle></DialogHeader>
            <DialogBody><DialogDescription>It cannot be undone.</DialogDescription></DialogBody>
            <DialogButtons>
              <DialogButton onClick={() => { setDeleting(false); }}>Back</DialogButton>
              <DialogButton main destructive onClick={() => { setSaved("deleted"); setOpen(false); }}>Delete</DialogButton>
            </DialogButtons>
          </DialogStep>
        </DialogContent>
      </Dialog>
    </>
  );
}

describe("Dialog (pagelib/dialog.tsx)", () => {
  it("draws its frame in its own window, titled, the field with the keyboard, and says once it is drawn", async () => {
    const { api, doc } = fakeWindows();
    render(<Release />);
    const frame = await drawn(doc);
    expect(frame.getAttribute("role")).toBe("dialog");
    expect(doc().getElementById(frame.getAttribute("aria-labelledby") ?? "")?.textContent).toBe("Edit v0.30.0");
    expect(doc().activeElement?.getAttribute("aria-label")).toBe("Notes");
    // Its backdrop takes a press beside the frame, and draws nothing: the app draws the dim under the
    // window, with its toasts over it (components/plugin/PageDialogs.tsx).
    const backdrop = must(doc().querySelector<HTMLElement>("[data-dialog-backdrop]"), "backdrop");
    expect(backdrop.className).not.toContain("bg-cf-scrim");
    expect(backdrop.className).not.toContain("backdrop-blur");
    // No ×: the row has its Cancel.
    expect(doc().querySelectorAll("button").length).toBe(5);
    expect(api.drawn).toHaveBeenCalledExactlyOnceWith("d1");
    // Nothing of it in the page's own document.
    expect(document.querySelector('[data-slot="dialog-content"]')).toBeNull();
  });

  it("presses its main button with ⌘Enter, not with Enter, and not in its first moment", async () => {
    const { doc } = fakeWindows();
    render(<Release />);
    await drawn(doc);
    const d = doc();
    key(d, { key: "Enter", metaKey: true });
    expect(screen.queryByText("saved")).toBeNull();
    await armed();
    key(d, { key: "Enter" });
    expect(screen.queryByText("saved")).toBeNull();
    key(d, { key: "Enter", metaKey: true });
    expect(screen.getByText("saved")).toBeTruthy();
  });

  it("takes ⌘Enter at once after the user typed in it: they see it", async () => {
    const { doc } = fakeWindows();
    render(<Release />);
    await drawn(doc);
    fireEvent.input(must(doc().querySelector("input"), "Notes"), { target: { value: "x" } });
    key(doc(), { key: "Enter", metaKey: true });
    expect(screen.getByText("saved")).toBeTruthy();
  });

  it("closes on Escape and on its Cancel, saying why, and a page that keeps `open` refuses it", async () => {
    const { doc, api } = fakeWindows();
    const onClose = vi.fn();
    render(<Release onClose={onClose} keep />);
    await drawn(doc);
    key(doc(), { key: "Escape" });
    fireEvent.click(must(doc().querySelector<HTMLElement>('[data-slot="dialog-close"]'), "Cancel"));
    expect(onClose.mock.calls).toEqual([["escape"], ["cancel"]]);
    expect(api.close).not.toHaveBeenCalled();
    expect(doc().querySelector('[data-slot="dialog-content"]')).not.toBeNull();
  });

  it("closes its window as it closes", async () => {
    const { doc, api } = fakeWindows();
    render(<Release />);
    await drawn(doc);
    key(doc(), { key: "Escape" });
    expect(api.close).toHaveBeenCalledExactlyOnceWith("d1");
  });

  it("comes round to the other end of what Tab reaches as the window asks: every control, or only fields with Keyboard navigation off", async () => {
    const { doc } = fakeWindows();
    render(<Release />);
    await drawn(doc);
    const d = doc();
    const wrap = (detail: { backward: boolean; keyboardNavigation: boolean }) => {
      act(() => { d.dispatchEvent(new (d.defaultView as unknown as typeof window).CustomEvent("cf:dialog-wrap", { detail })); });
      return d.activeElement?.textContent || d.activeElement?.getAttribute("aria-label");
    };
    expect(wrap({ backward: true, keyboardNavigation: true })).toBe("Save");
    expect(wrap({ backward: false, keyboardNavigation: true })).toBe("Notes");
    // Tab never reaches a button then: not the last one either.
    expect(wrap({ backward: true, keyboardNavigation: false })).toBe("Notes");
    expect(wrap({ backward: false, keyboardNavigation: false })).toBe("Notes");
  });

  it("leaves the keyboard in its field as a node in it goes (an error line, a pending label)", async () => {
    const { doc } = fakeWindows();
    render(<Release />);
    const frame = await drawn(doc);
    const d = doc();
    const notes = must(d.querySelector<HTMLInputElement>('input[aria-label="Notes"]'), "Notes");
    notes.focus();
    // The window is another view in the app: the page's own document has the keyboard on its body then,
    // where jsdom says its frame has it.
    vi.spyOn(Document.prototype, "activeElement", "get").mockReturnValue(document.body);
    const line = d.createElement("p");
    act(() => { frame.append(line); });
    await act(async () => { line.remove(); await Promise.resolve(); });
    expect(d.activeElement).toBe(notes);
  });

  it("passes the app's close requests on: Escape while the app had the keyboard, a press on the backdrop", async () => {
    const { doc, on } = fakeWindows();
    const onClose = vi.fn();
    render(<Release onClose={onClose} keep />);
    await drawn(doc);
    act(() => { on[0]?.request("escape"); });
    act(() => { on[0]?.request("outside"); });
    expect(onClose.mock.calls).toEqual([["escape"], ["outside"]]);
  });

  it("asks a second question in the same dialog, which Escape goes back from, keeping what was typed", async () => {
    const { doc } = fakeWindows();
    const onClose = vi.fn();
    render(<Release onClose={onClose} />);
    await drawn(doc);
    const d = doc();
    const notes = must(d.querySelector<HTMLInputElement>('input[aria-label="Notes"]'), "Notes");
    fireEvent.change(notes, { target: { value: "draft" } });
    fireEvent.click(must(Array.from(d.querySelectorAll("button")).find((b) => b.textContent === "Delete release…"), "Delete release…"));
    const shownTitle = () => d.querySelector('[data-shown="true"] [data-slot="dialog-title"]')?.textContent;
    expect(shownTitle()).toBe("Delete v0.30.0?");
    expect(d.querySelector('[data-shown="false"]')?.hasAttribute("inert")).toBe(true);
    key(d, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
    expect(shownTitle()).toBe("Edit v0.30.0");
    expect(notes.value).toBe("draft");
  });

  it("opens from its trigger, uncontrolled", async () => {
    const { doc, api } = fakeWindows();
    render(
      <Dialog>
        <DialogTrigger asChild><Button>Edit</Button></DialogTrigger>
        <DialogContent width={560}><DialogHeader><DialogTitle>Edit</DialogTitle></DialogHeader></DialogContent>
      </Dialog>,
    );
    expect(api.open).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    const frame = await drawn(doc);
    expect(frame.style.maxWidth).toContain("560px");
  });

  it("closes, saying it went, where it may not open, and when the app takes it away", async () => {
    fakeWindows({ refuse: "the page is not on screen" });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const refused = vi.fn();
    render(<Release onClose={refused} />);
    await act(async () => { await Promise.resolve(); });
    expect(refused).toHaveBeenCalledExactlyOnceWith("owner-gone");
    expect(warn).toHaveBeenCalled();
    cleanup();
    const { doc, on } = fakeWindows();
    const gone = vi.fn();
    render(<Release onClose={gone} />);
    await drawn(doc);
    act(() => { on[0]?.gone(); });
    expect(gone).toHaveBeenCalledExactlyOnceWith("owner-gone");
  });

  it("is drawn in the page over its pane in a browser, and says so once drawn", async () => {
    vi.spyOn(Element.prototype, "getClientRects").mockReturnValue({ length: 1 } as DOMRectList);
    const { api, on } = fakeWindows({ inPane: true });
    const onClose = vi.fn();
    render(<Release onClose={onClose} />);
    const frame = await drawn(() => document);
    expect(frame.closest("[data-dialog-root]")?.parentElement).toBe(document.body);
    // It dims the pane under it itself.
    expect(document.querySelector("[data-dialog-backdrop]")?.className).toContain("bg-cf-scrim");
    expect(api.drawn).toHaveBeenCalledExactlyOnceWith("p1");
    act(() => { on[0]?.gone(); });
    expect(onClose).toHaveBeenCalledExactlyOnceWith("owner-gone");
    expect(document.querySelector("[data-dialog-root]")).toBeNull();
  });

  // Radix hands the keyboard to a menu's trigger once the menu has gone, a task after its pick opened
  // this dialog: the dialog keeps no trap to take it back (shell/menuReturn.ts).
  it("opened from the page's own menu, keeps the keyboard in its field as the menu goes, and gives it back to the menu's trigger", async () => {
    vi.spyOn(Element.prototype, "getClientRects").mockReturnValue({ length: 1 } as DOMRectList);
    fakeWindows({ inPane: true });
    function FromMenu() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <DropdownMenu>
            <DropdownMenuTrigger asChild><Button>More</Button></DropdownMenuTrigger>
            <DropdownMenuContent><DropdownMenuItem onSelect={() => { setOpen(true); }}>Edit release…</DropdownMenuItem></DropdownMenuContent>
          </DropdownMenu>
          <Dialog open={open} onOpenChange={setOpen}>
            <DialogContent><DialogHeader><DialogTitle>Edit v0.30.0</DialogTitle></DialogHeader><DialogBody><input aria-label="Notes" /></DialogBody></DialogContent>
          </Dialog>
        </>
      );
    }
    render(<FromMenu />);
    const trigger = screen.getByRole("button", { name: "More" });
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Edit release…" }));
    await drawn(() => document);
    await waitFor(() => { expect(document.querySelector('[role="menu"]')).toBeNull(); });
    await act(async () => { await new Promise((done) => { setTimeout(done, 20); }); });
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Notes");
    key(document, { key: "Escape" });
    expect(document.querySelector("[data-dialog-root]")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("lies over the page itself in a page with no windows of its own, an HTML page or an artifact", async () => {
    vi.spyOn(Element.prototype, "getClientRects").mockReturnValue({ length: 1 } as DOMRectList);
    const onClose = vi.fn();
    render(<Release onClose={onClose} />);
    const frame = await drawn(() => document);
    expect(frame.closest("[data-dialog-root]")?.parentElement).toBe(document.body);
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Notes");
    key(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalledExactlyOnceWith("escape");
    expect(document.querySelector("[data-dialog-root]")).toBeNull();
  });
});
