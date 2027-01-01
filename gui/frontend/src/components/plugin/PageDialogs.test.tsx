import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { topModal } from "@/lib/modalFocus";
import { addPageDialog, removePageDialog, updatePageDialog, usePageDialogsStore, type PageDialog } from "@/stores/pageDialogs";
import { PageDialogs } from "./PageDialogs";

function dialog(over: Partial<PageDialog> = {}) {
  const native = vi.fn<(packet: Record<string, unknown>) => void>();
  const request = vi.fn<(reason: string) => void>();
  const d: PageDialog = { id: "doc:d1", docId: "doc", key: "d1", opened: true, drawn: false, inPane: false, native, request, ...over };
  act(() => { addPageDialog(d); });
  const layouts = () => native.mock.calls.map(([p]) => p).filter((p) => p.type === "dialog-layout");
  return { native, request, layouts };
}

/** One of the app's own dialogs, as components/ui/dialog.tsx marks its content. */
function appDialog() {
  const el = document.createElement("div");
  el.dataset.slot = "dialog-content";
  el.dataset.state = "open";
  act(() => { document.body.append(el); });
  return el;
}

afterEach(() => {
  cleanup();
  usePageDialogsStore.setState({ list: [] });
  document.body.replaceChildren();
});

describe("PageDialogs", () => {
  it("is the app's top modal while open, so that the app's chords wait and pages under it are blocked", () => {
    render(<PageDialogs />);
    dialog();
    expect(topModal()?.dataset.pluginDialog).toBe("doc:d1");
  });

  it("is no layer until the window opened its view", () => {
    render(<PageDialogs />);
    dialog({ opened: false });
    expect(topModal()).toBeNull();
  });

  it("tells the window where to lay the dialog, and to show it once the page drew it", () => {
    render(<PageDialogs />);
    const { layouts } = dialog();
    expect(layouts().at(-1)).toMatchObject({ type: "dialog-layout", key: "d1", top: true, shown: false });
    act(() => { updatePageDialog("doc:d1", { drawn: true }); });
    expect(layouts().at(-1)).toMatchObject({ top: true, shown: true });
  });

  it("has the window cut a hole where a toast floats over it, rounded as its corners, and the dialog whole again once it went", async () => {
    render(<PageDialogs />);
    const { layouts } = dialog({ drawn: true });
    expect(layouts().at(-1)).toMatchObject({ exclude: [] });
    const toast = document.createElement("li");
    toast.dataset.sonnerToast = "";
    toast.style.borderTopLeftRadius = "8px";
    toast.getBoundingClientRect = () => ({ x: 900, y: 700, width: 356, height: 64 }) as DOMRect;
    act(() => { document.body.append(toast); });
    await act(async () => { await new Promise((done) => { requestAnimationFrame(done); }); });
    expect(layouts().at(-1)).toMatchObject({ exclude: [{ x: 900, y: 700, w: 356, h: 64, r: 8 }] });
    act(() => { toast.remove(); });
    await act(async () => { await new Promise((done) => { requestAnimationFrame(done); }); });
    expect(layouts().at(-1)).toMatchObject({ exclude: [] });
  });

  it("goes under one of the app's questions and takes no input meanwhile, and comes on top after it", async () => {
    render(<PageDialogs />);
    const { layouts, request } = dialog({ drawn: true });
    const question = appDialog();
    await act(async () => { await Promise.resolve(); });
    expect(layouts().at(-1)).toMatchObject({ top: false, shown: true });
    fireEvent.keyDown(window, { key: "Escape" });
    expect(request).not.toHaveBeenCalled();
    act(() => { question.dataset.state = "closed"; });
    await act(async () => { await Promise.resolve(); });
    expect(layouts().at(-1)).toMatchObject({ top: true });
    fireEvent.keyDown(window, { key: "Escape" });
    expect(request).toHaveBeenCalledExactlyOnceWith("escape");
  });

  it("asks the page to close on a press beside its pane in a browser, which dims the rest", () => {
    render(<PageDialogs />);
    const { request } = dialog({ inPane: true });
    const overlay = document.querySelector<HTMLElement>('[data-slot="dialog-overlay"][data-plugin-dialog="doc:d1"]');
    if (!overlay) throw new Error("no overlay");
    expect(overlay.className).toContain("bg-cf-scrim");
    // The right and middle buttons, and Control with the main one (the secondary click), as on a dialog's own backdrop.
    fireEvent.pointerDown(overlay, { button: 2 });
    fireEvent.pointerDown(overlay, { button: 1 });
    fireEvent.pointerDown(overlay, { button: 0, ctrlKey: true });
    expect(request).not.toHaveBeenCalled();
    fireEvent.pointerDown(overlay, { button: 0 });
    expect(request).toHaveBeenCalledExactlyOnceWith("outside");
  });

  it("dims nothing in the app's window, where the page's own window draws the backdrop", () => {
    render(<PageDialogs />);
    dialog();
    expect(document.querySelector('[data-slot="dialog-overlay"]')?.className).not.toContain("bg-cf-scrim");
  });

  describe("hides the rest of the app from VoiceOver", () => {
    /** The app under it, and one of its own dialogs (Radix's, which hides the app too). */
    function app() {
      const main = document.createElement("main");
      document.body.append(main);
      const hidden = () => main.getAttribute("aria-hidden") === "true";
      const question = render(<Question open={false} />);
      const show = (open: boolean) => { question.rerender(<Question open={open} />); };
      return { hidden, show };
    }
    function Question({ open }: { open: boolean }) {
      return (
        <Dialog open={open}>
          <DialogContent aria-describedby={undefined}><DialogTitle>Restart?</DialogTitle></DialogContent>
        </Dialog>
      );
    }

    it("while a page's dialog is open", () => {
      const { hidden } = app();
      render(<PageDialogs />);
      dialog();
      expect(hidden()).toBe(true);
      act(() => { removePageDialog("doc:d1"); });
      expect(hidden()).toBe(false);
    });

    // The two hide it together (one copy of aria-hidden): with two, each would show what the other hid.
    it("with one of the app's dialogs over it that closes again, until the page's closes", () => {
      const { hidden, show } = app();
      render(<PageDialogs />);
      dialog();
      show(true);
      show(false);
      expect(hidden()).toBe(true);
      act(() => { removePageDialog("doc:d1"); });
      expect(hidden()).toBe(false);
    });

    it("with the page's dialog closing under one of the app's, until that closes", () => {
      const { hidden, show } = app();
      render(<PageDialogs />);
      dialog();
      show(true);
      act(() => { removePageDialog("doc:d1"); });
      expect(hidden()).toBe(true);
      show(false);
      expect(hidden()).toBe(false);
    });

    it("but the toasts, of which the way out is one", () => {
      const { hidden } = app();
      const toaster = document.createElement("div");
      toaster.dataset.slot = "toaster";
      document.body.append(toaster);
      render(<PageDialogs />);
      dialog();
      expect(hidden()).toBe(true);
      expect(toaster.hasAttribute("aria-hidden")).toBe(false);
    });

    it("not in a browser, where the page's dialog is in its frame in the app's document", () => {
      const { hidden } = app();
      render(<PageDialogs />);
      dialog({ inPane: true });
      expect(hidden()).toBe(false);
    });
  });
});
