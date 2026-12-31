import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { topModal } from "@/lib/modalFocus";
import { addPageDialog, updatePageDialog, usePageDialogsStore, type PageDialog } from "@/stores/pageDialogs";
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
    fireEvent.pointerDown(overlay, { button: 2 });
    expect(request).not.toHaveBeenCalled();
    fireEvent.pointerDown(overlay, { button: 0 });
    expect(request).toHaveBeenCalledExactlyOnceWith("outside");
  });

  it("dims nothing in the app's window, where the page's own window draws the backdrop", () => {
    render(<PageDialogs />);
    dialog();
    expect(document.querySelector('[data-slot="dialog-overlay"]')?.className).not.toContain("bg-cf-scrim");
  });
});
