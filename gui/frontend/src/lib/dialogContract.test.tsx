/**
 * The dialog contract, run against both hosts: the app's Dialog (components/ui/dialog.tsx) and a
 * page's (pagelib/dialog.tsx), drawn over the page itself as in a page with no windows of its own.
 * What either host does on its own (the page's window, the app's keyboard return) is tested beside it;
 * what the contract says of every dialog is here, once, for both.
 */
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { useState, type ComponentProps, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import * as AppHost from "@/components/ui/dialog";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Toaster, toast } from "@/components/ui/sonner";
import { dialogSettings, newDialogCloser, type DialogOptions } from "@/lib/dialogFrame";
import type { DialogHeight, DialogWidth } from "@/lib/dialogPolicy";
import { DialogError, type DialogCancelReason, type DialogResult } from "@/lib/dialogResult";
import { DialogOutlet } from "@/lib/DialogOutlet";
import { defineDialog, openDialog, useBeforeClose, type DialogDefinition, type DialogRenderProps } from "@/lib/openDialog";
import type { DialogCancelReason as DaemonReason, DialogStatus, PickerChoice, PickerResult, QuestionChoice, QuestionResult, Tone } from "@/pagelib/operations";
import { CONFIRM_ARM_MS } from "@/lib/useArmed";
import * as PageHost from "@/pagelib/dialog";
import * as PageLibrary from "@/pagelib/openDialog";
import { dropToasterTimers } from "@/test/toaster";

type Parts = Pick<typeof PageHost, "DialogBody" | "DialogButton" | "DialogButtons" | "DialogClose" | "DialogHeader" | "DialogNotice" | "DialogStep" | "DialogTitle">;
type RootProps = DialogOptions & { open?: boolean; onOpenChange?: (open: boolean, reason?: DialogCancelReason) => void; children: ReactNode };
type ContentProps = { width?: DialogWidth; height?: DialogHeight; children: ReactNode };

interface Host extends Parts {
  name: string;
  Dialog: (p: RootProps) => ReactNode;
  DialogContent: (p: ContentProps) => ReactNode;
  /** Its main button takes no press in the dialog's first moment unless the caller asks (the app's `guarded`). */
  guardedByDefault: boolean;
  /** The dialog once it is on screen. */
  shown: () => Promise<HTMLElement>;
  /** A press with the pointer on its backdrop: the main button's unless `init` says another. */
  pressBackdrop: (init?: Press) => Promise<void>;
}

const app: Host = {
  ...AppHost,
  name: "the app's Dialog",
  Dialog: (p) => <AppHost.Dialog {...p} />,
  DialogContent: ({ children, ...p }) => <AppHost.DialogContent aria-describedby={undefined} {...p}>{children}</AppHost.DialogContent>,
  guardedByDefault: false,
  shown: () => waitFor(() => {
    const el = document.querySelector<HTMLElement>('[role="dialog"]');
    if (!el) throw new Error("no dialog");
    return el;
  }),
  pressBackdrop: async (init) => {
    // Radix listens for a press outside from the moment after it opened, and tells of it at its click.
    await act(async () => { await new Promise((done) => { setTimeout(done, 0); }); });
    const backdrop = document.querySelector<HTMLElement>('[data-slot="dialog-overlay"]');
    if (!backdrop) throw new Error("no backdrop");
    press(backdrop, init);
  },
};

const page: Host = {
  ...PageHost,
  name: "a page's Dialog",
  Dialog: (p) => <PageHost.Dialog {...p} />,
  DialogContent: (p) => <PageHost.DialogContent {...p} />,
  guardedByDefault: true,
  shown: () => waitFor(() => {
    const el = document.querySelector<HTMLElement>('[data-slot="dialog-content"][data-drawn]');
    if (!el) throw new Error("the dialog did not draw");
    return el;
  }),
  pressBackdrop: async (init) => {
    // Layers in it (a popover) listen for a press outside from the moment after they opened.
    await act(async () => { await new Promise((done) => { setTimeout(done, 0); }); });
    const backdrop = document.querySelector<HTMLElement>("[data-dialog-backdrop]");
    if (!backdrop) throw new Error("no backdrop");
    press(backdrop, init);
  },
};

type Press = { button?: number; ctrlKey?: boolean };

/** A press as WebKit sends it: a click only for the main button (the others send auxclick or contextmenu). */
function press(el: HTMLElement, init: Press = {}) {
  fireEvent.pointerDown(el, init);
  fireEvent.pointerUp(el, init);
  if ((init.button ?? 0) === 0) fireEvent.click(el, init);
}

/** A key on what has the keyboard, as the user presses it. */
function key(init: KeyboardEventInit) {
  const target = document.activeElement ?? document.body;
  act(() => {
    target.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }));
    target.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true, cancelable: true, ...init }));
  });
}

function button(name: string): HTMLButtonElement {
  const found = Array.from(document.querySelectorAll("button")).find((b) => b.textContent === name || b.getAttribute("aria-label") === name);
  if (!found) throw new Error("no button " + name);
  return found;
}

function gone() {
  return document.querySelector('[data-slot="dialog-content"]') === null;
}

/** Past the dialog's first moment, in which a guarded one's main button takes no press. */
async function armed() {
  await act(async () => { await new Promise((done) => { setTimeout(done, CONFIRM_ARM_MS + 50); }); });
}

beforeEach(() => {
  // jsdom lays nothing out: every element is on screen for the page host's Tab.
  vi.spyOn(Element.prototype, "getClientRects").mockReturnValue({ length: 1 } as DOMRectList);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

describe.each([app, page])("$name", (host) => {
  const { Dialog, DialogContent, DialogHeader, DialogTitle, DialogBody, DialogButtons, DialogButton, DialogClose, DialogNotice, DialogStep } = host;

  /** A framed form as the app's and pages' dialogs are: a title, a field, Cancel and the main button. */
  function Form({ onClose = vi.fn(), onMain = vi.fn(), keep = false, field = true, cancel = true, width, height, children, ...options }: DialogOptions & {
    onClose?: (reason?: DialogCancelReason) => void;
    onMain?: () => void;
    keep?: boolean;
    field?: boolean;
    cancel?: boolean;
    width?: DialogWidth;
    height?: DialogHeight;
    children?: ReactNode;
  }) {
    const [open, setOpen] = useState(true);
    return (
      <Dialog open={open} onOpenChange={(next, reason) => { if (!next) onClose(reason); if (!keep) setOpen(next); }} {...options}>
        <DialogContent width={width} height={height}>
          <DialogHeader><DialogTitle>New workspace</DialogTitle></DialogHeader>
          <DialogBody>
            {field && <input aria-label="Name" />}
            {children}
          </DialogBody>
          {cancel && (
            <DialogButtons>
              <DialogClose asChild><DialogButton>Cancel</DialogButton></DialogClose>
              <DialogButton main onClick={onMain}>Create</DialogButton>
            </DialogButtons>
          )}
        </DialogContent>
      </Dialog>
    );
  }

  describe("where it sits and how wide", () => {
    it("is framed, upper, 448 wide and has no × by default", async () => {
      render(<Form />);
      const d = await host.shown();
      expect(d.dataset.framed).toBeDefined();
      expect(d.dataset.position).toBe("upper");
      expect(d.dataset.width).toBe("448");
      // Never wider than the window (jsdom drops the calc() around 100% - 2rem).
      expect(d.style.maxWidth).toMatch(/^min\(448px, (calc\()?100% - 2rem\)?\)$/);
      expect(d.className).toContain("top-[14vh]");
      expect(document.querySelector('[data-slot="dialog-x"]')).toBeNull();
    });

    it.each([
      ["md", "560"],
      ["lg", "720"],
      [500, "500"],
    ] as const)("takes width %s as %spx, never wider than the window", async (width, px) => {
      render(<Form width={width} />);
      const d = await host.shown();
      expect(d.dataset.width).toBe(px);
      expect(d.style.maxWidth).toContain(`min(${px}px, `);
    });

    it("sits in the middle with position center", async () => {
      render(<Form position="center" />);
      const d = await host.shown();
      expect(d.dataset.position).toBe("center");
      expect(d.className).toContain("-translate-y-1/2");
    });

    it("is bounded by the window and scrolls past it, with a height of its own too", async () => {
      render(<Form height={300} />);
      const d = await host.shown();
      expect(d.style.height).toBe("300px");
      expect(d.className).toContain("max-h-[calc(86vh-2rem)]");
      expect(d.className).toContain("overflow-y-auto");
    });
  });

  describe("the close path and its reasons", () => {
    it.each<[string, DialogCancelReason, () => Promise<void> | void]>([
      ["its Cancel", "cancel", () => { fireEvent.click(button("Cancel")); }],
      ["Escape", "escape", () => { key({ key: "Escape" }); }],
      ["a press on the backdrop", "outside", () => host.pressBackdrop()],
      ["its ×", "close", () => { fireEvent.click(button("Close")); }],
    ])("closes on %s, saying %s, once", async (_, reason, act) => {
      const onClose = vi.fn();
      render(<Form onClose={onClose} closeButton />);
      await host.shown();
      await act();
      await waitFor(() => { expect(gone()).toBe(true); });
      expect(onClose).toHaveBeenCalledExactlyOnceWith(reason);
    });

    it("keeps open when the owner keeps `open`, and asks again next time", async () => {
      const onClose = vi.fn();
      render(<Form onClose={onClose} keep />);
      await host.shown();
      key({ key: "Escape" });
      key({ key: "Escape" });
      expect(gone()).toBe(false);
      expect(onClose.mock.calls).toEqual([["escape"], ["escape"]]);
    });

    it("does not close on Escape while an input method composes", async () => {
      const onClose = vi.fn();
      render(<Form onClose={onClose} />);
      await host.shown();
      key({ key: "Escape", isComposing: true });
      expect(onClose).not.toHaveBeenCalled();
      expect(gone()).toBe(false);
    });

    it("a press on the backdrop with a popover open in it closes the popover only", async () => {
      const onClose = vi.fn();
      render(
        <Form onClose={onClose}>
          <Popover>
            <PopoverTrigger asChild><button type="button">Branch</button></PopoverTrigger>
            <PopoverContent>main</PopoverContent>
          </Popover>
        </Form>,
      );
      await host.shown();
      fireEvent.click(button("Branch"));
      await waitFor(() => { expect(document.querySelector('[data-slot="popover-content"]')).not.toBeNull(); });
      await host.pressBackdrop();
      await waitFor(() => { expect(document.querySelector('[data-slot="popover-content"]')).toBeNull(); });
      expect(onClose).not.toHaveBeenCalled();
      expect(gone()).toBe(false);
      await host.pressBackdrop();
      await waitFor(() => { expect(gone()).toBe(true); });
      expect(onClose).toHaveBeenCalledExactlyOnceWith("outside");
    });
  });

  describe("layers in it", () => {
    // Both hosts are a layer in Radix's stack: the one on top takes Escape.
    it("Escape with a popover open in it closes the popover only", async () => {
      const onClose = vi.fn();
      render(
        <Form onClose={onClose}>
          <Popover>
            <PopoverTrigger asChild><button type="button">Branch</button></PopoverTrigger>
            <PopoverContent>main</PopoverContent>
          </Popover>
        </Form>,
      );
      await host.shown();
      fireEvent.click(button("Branch"));
      await waitFor(() => { expect(document.querySelector('[data-slot="popover-content"]')).not.toBeNull(); });
      key({ key: "Escape" });
      await waitFor(() => { expect(document.querySelector('[data-slot="popover-content"]')).toBeNull(); });
      expect(onClose).not.toHaveBeenCalled();
      key({ key: "Escape" });
      await waitFor(() => { expect(gone()).toBe(true); });
      expect(onClose).toHaveBeenCalledExactlyOnceWith("escape");
    });
  });

  describe("a press outside", () => {
    it("closes only with the main button, not with the right or middle one, nor with Control", async () => {
      const onClose = vi.fn();
      render(<Form onClose={onClose} />);
      await host.shown();
      for (const init of [{ button: 2 }, { button: 1 }, { button: 0, ctrlKey: true }]) {
        await host.pressBackdrop(init);
        expect(gone(), JSON.stringify(init)).toBe(false);
      }
      expect(onClose).not.toHaveBeenCalled();
      await host.pressBackdrop();
      await waitFor(() => { expect(gone()).toBe(true); });
      expect(onClose).toHaveBeenCalledExactlyOnceWith("outside");
    });

    describe("on a toast", () => {
      dropToasterTimers();

      // The Toaster is the app's, and a page's own (@cf/ui's), in the dialog's document.
      it("is none: its × and its button leave the dialog open, with what was typed and the keyboard in it", async () => {
        const onClose = vi.fn();
        const undo = vi.fn();
        render(<><Form onClose={onClose} /><Toaster /></>);
        await host.shown();
        const name = document.querySelector<HTMLInputElement>('input[aria-label="Name"]');
        if (!name) throw new Error("no field");
        await waitFor(() => { expect(document.activeElement).toBe(name); });
        fireEvent.change(name, { target: { value: "shop" } });
        act(() => {
          toast("Theme applied", { closeButton: true });
          toast("Thread moved", { action: { label: "Undo", onClick: undo } });
        });
        // Radix listens for a press outside from the moment after it opened.
        await act(async () => { await new Promise((done) => { setTimeout(done, 0); }); });
        for (const label of ["Close toast", "Undo"]) {
          const on = await waitFor(() => button(label));
          // Sonner captures the pointer for a swipe, which jsdom has not.
          Object.assign(on, { setPointerCapture: () => undefined, releasePointerCapture: () => undefined, hasPointerCapture: () => false });
          press(on);
          await act(async () => { await new Promise((done) => { setTimeout(done, 0); }); });
          expect(gone(), label).toBe(false);
          expect(name.value, label).toBe("shop");
          expect(document.activeElement, label).toBe(name);
        }
        expect(undo).toHaveBeenCalledOnce();
        expect(onClose).not.toHaveBeenCalled();
        await host.pressBackdrop();
        await waitFor(() => { expect(gone()).toBe(true); });
        expect(onClose).toHaveBeenCalledExactlyOnceWith("outside");
      });
    });
  });

  describe("the options", () => {
    it("stays on a press outside with dismissOnOutsideClick off; Escape still closes", async () => {
      const onClose = vi.fn();
      render(<Form onClose={onClose} dismissOnOutsideClick={false} />);
      await host.shown();
      await host.pressBackdrop();
      expect(gone()).toBe(false);
      key({ key: "Escape" });
      await waitFor(() => { expect(gone()).toBe(true); });
      expect(onClose).toHaveBeenCalledExactlyOnceWith("escape");
    });

    it("stays on Escape with dismissOnEscape off while a button shows the way out", async () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      const onClose = vi.fn();
      render(<Form onClose={onClose} dismissOnEscape={false} />);
      await host.shown();
      key({ key: "Escape" });
      expect(gone()).toBe(false);
      expect(onClose).not.toHaveBeenCalled();
      expect(warn).not.toHaveBeenCalled();
    });

    it("closes on Escape all the same, with a warning, when no button shows a way out", async () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      const onClose = vi.fn();
      render(<Form onClose={onClose} dismissOnEscape={false} cancel={false} />);
      await host.shown();
      key({ key: "Escape" });
      await waitFor(() => { expect(gone()).toBe(true); });
      expect(onClose).toHaveBeenCalledExactlyOnceWith("escape");
      expect(warn).toHaveBeenCalledOnce();
    });
  });

  describe("onBeforeClose", () => {
    it("is asked with the reason, and false keeps it open", async () => {
      const ask = vi.fn(() => false);
      const onClose = vi.fn();
      render(<Form onClose={onClose} onBeforeClose={ask} />);
      await host.shown();
      key({ key: "Escape" });
      fireEvent.click(button("Cancel"));
      expect(ask.mock.calls).toEqual([["escape"], ["cancel"]]);
      expect(onClose).not.toHaveBeenCalled();
      expect(gone()).toBe(false);
    });

    it("may answer later; requests meanwhile are not asked again, and it closes once on yes", async () => {
      let answer: (ok: boolean) => void = () => undefined;
      const ask = vi.fn(() => new Promise<boolean>((done) => { answer = done; }));
      const onClose = vi.fn();
      render(<Form onClose={onClose} onBeforeClose={ask} />);
      await host.shown();
      key({ key: "Escape" });
      key({ key: "Escape" });
      fireEvent.click(button("Cancel"));
      expect(ask).toHaveBeenCalledOnce();
      expect(gone()).toBe(false);
      await act(async () => { answer(true); await Promise.resolve(); });
      await waitFor(() => { expect(gone()).toBe(true); });
      expect(onClose).toHaveBeenCalledExactlyOnceWith("escape");
    });

    it("keeps it open when it throws, and says so in the console", async () => {
      const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
      const onClose = vi.fn();
      render(<Form onClose={onClose} onBeforeClose={() => { throw new Error("unsaved"); }} />);
      await host.shown();
      key({ key: "Escape" });
      expect(gone()).toBe(false);
      expect(onClose).not.toHaveBeenCalled();
      expect(error).toHaveBeenCalledOnce();
    });
  });

  describe("keys and steps", () => {
    it("gives the keyboard to its first field as it opens", async () => {
      render(<Form />);
      await host.shown();
      await waitFor(() => { expect(document.activeElement?.getAttribute("aria-label")).toBe("Name"); });
    });

    it(host.guardedByDefault ? "presses its main button with ⌘Enter once armed, never with Enter" : "presses its main button with ⌘Enter at once, never with Enter", async () => {
      const onMain = vi.fn();
      render(<Form onMain={onMain} />);
      await host.shown();
      await waitFor(() => { expect(document.activeElement?.getAttribute("aria-label")).toBe("Name"); });
      key({ key: "Enter" });
      expect(onMain).not.toHaveBeenCalled();
      key({ key: "Enter", metaKey: true });
      expect(onMain).toHaveBeenCalledTimes(host.guardedByDefault ? 0 : 1);
      await armed();
      key({ key: "Enter", metaKey: true });
      expect(onMain).toHaveBeenCalledTimes(host.guardedByDefault ? 1 : 2);
    });

    function Steps({ onClose = vi.fn(), onBeforeClose }: { onClose?: (reason?: DialogCancelReason) => void; onBeforeClose?: DialogOptions["onBeforeClose"] }) {
      const [open, setOpen] = useState(true);
      const [deleting, setDeleting] = useState(false);
      return (
        <Dialog open={open} onOpenChange={(next, reason) => { if (!next) onClose(reason); setOpen(next); }} onBeforeClose={onBeforeClose}>
          <DialogContent>
            <DialogStep shown={!deleting}>
              <DialogHeader><DialogTitle>Edit v0.30.0</DialogTitle></DialogHeader>
              <DialogButtons>
                <DialogButton onClick={() => { setDeleting(true); }}>Delete…</DialogButton>
              </DialogButtons>
            </DialogStep>
            <DialogStep shown={deleting} onBack={() => { setDeleting(false); }}>
              <DialogHeader><DialogTitle>Delete v0.30.0?</DialogTitle></DialogHeader>
              <DialogButtons>
                <DialogButton onClick={() => { setDeleting(false); }}>Back</DialogButton>
              </DialogButtons>
            </DialogStep>
          </DialogContent>
        </Dialog>
      );
    }

    it("is named by the title of the step that shows, each title with an id of its own", async () => {
      render(<Steps />);
      const d = await host.shown();
      const name = () => document.getElementById(d.getAttribute("aria-labelledby") ?? "")?.textContent;
      const ids = Array.from(document.querySelectorAll('[data-slot="dialog-title"]'), (t) => t.id);
      expect(new Set(ids).size).toBe(2);
      expect(name()).toBe("Edit v0.30.0");
      fireEvent.click(button("Delete…"));
      await waitFor(() => { expect(name()).toBe("Delete v0.30.0?"); });
    });

    it("goes back a step on Escape, without asking onBeforeClose or closing", async () => {
      const ask = vi.fn(() => true);
      const onClose = vi.fn();
      render(<Steps onClose={onClose} onBeforeClose={ask} />);
      await host.shown();
      fireEvent.click(button("Delete…"));
      key({ key: "Escape" });
      expect(ask).not.toHaveBeenCalled();
      expect(onClose).not.toHaveBeenCalled();
      expect(document.querySelector('[data-shown="true"] [data-slot="dialog-title"]')?.textContent).toBe("Edit v0.30.0");
      key({ key: "Escape" });
      await waitFor(() => { expect(gone()).toBe(true); });
      expect(ask).toHaveBeenCalledExactlyOnceWith("escape");
      expect(onClose).toHaveBeenCalledExactlyOnceWith("escape");
    });
  });

  describe("its parts", () => {
    it("shows a notice in each of four tones; an error is an alert, the others a status", async () => {
      render(
        <Dialog open>
          <DialogContent>
            <DialogTitle>Notices</DialogTitle>
            <DialogNotice tone="info">Runs on main.</DialogNotice>
            <DialogNotice tone="success">Published.</DialogNotice>
            <DialogNotice tone="warning">Unsaved.</DialogNotice>
            <DialogNotice tone="error">Not published.</DialogNotice>
          </DialogContent>
        </Dialog>,
      );
      await host.shown();
      const notices = Array.from(document.querySelectorAll<HTMLElement>('[data-slot="dialog-notice"]'));
      expect(notices.map((n) => [n.dataset.tone, n.getAttribute("role")])).toEqual([
        ["info", "status"],
        ["success", "status"],
        ["warning", "status"],
        ["error", "alert"],
      ]);
      for (const n of notices) expect(n.className).toContain(`text-cf-${String(n.dataset.tone)}-text`);
    });

    it("a pending button takes no press, says it is busy in its pending words, and keeps the keyboard", async () => {
      const onPublish = vi.fn();
      function Publishing() {
        const [busy, setBusy] = useState(false);
        return (
          <Dialog open>
            <DialogContent>
              <DialogTitle>Publish</DialogTitle>
              <DialogButtons>
                <DialogButton onClick={() => { setBusy(true); }}>Start</DialogButton>
                <DialogButton main pending={busy} pendingLabel="Publishing…" onClick={onPublish}>Publish</DialogButton>
              </DialogButtons>
            </DialogContent>
          </Dialog>
        );
      }
      render(<Publishing />);
      await host.shown();
      await armed();
      const main = button("Publish");
      main.focus();
      fireEvent.click(button("Start"));
      main.focus();
      expect(main.getAttribute("aria-busy")).toBe("true");
      expect(main.textContent).toBe("Publishing…");
      expect(main.disabled).toBe(false);
      fireEvent.click(main);
      key({ key: "Enter", metaKey: true });
      expect(onPublish).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(main);
    });
  });

  it("settles once when its owner goes while it asks onBeforeClose: nothing after", async () => {
    let answer: (ok: boolean) => void = () => undefined;
    const onClose = vi.fn();
    const { unmount } = render(<Form onClose={onClose} onBeforeClose={() => new Promise<boolean>((done) => { answer = done; })} />);
    await host.shown();
    key({ key: "Escape" });
    unmount();
    await act(async () => { answer(true); await Promise.resolve(); });
    expect(onClose).not.toHaveBeenCalled();
    expect(gone()).toBe(true);
  });

  describe("openDialog", () => {
    /** What its Edit dialog checks before it closes (useBeforeClose), as the render on screen has it. */
    interface EditProps { name: string; check?: (reason: DialogCancelReason, typed: string) => boolean | Promise<boolean> }

    function Edit({ props, resolve, cancel }: DialogRenderProps<EditProps, string>) {
      const [name, setName] = useState(props.name);
      useBeforeClose((reason) => props.check?.(reason, name) ?? true);
      return (
        <DialogContent>
          <DialogHeader><DialogTitle>Rename</DialogTitle></DialogHeader>
          <DialogBody><input aria-label="Name" value={name} onChange={(e) => { setName(e.target.value); }} /></DialogBody>
          <DialogButtons>
            <DialogButton onClick={cancel}>Cancel</DialogButton>
            <DialogButton main onClick={() => { resolve(name); }}>Rename</DialogButton>
          </DialogButtons>
        </DialogContent>
      );
    }
    const Rename = defineDialog(Edit);

    /** Opens `definition` in this host's outlet, drawn; its result in a box, so that awaiting this does not await it. */
    async function opened<P, R>(definition: DialogDefinition<P, R>, props: P, options?: Parameters<typeof openDialog>[2]): Promise<{ result: Promise<DialogResult<R>> }> {
      render(<DialogOutlet Dialog={Dialog} />);
      let result!: Promise<DialogResult<R>>;
      act(() => { result = openDialog(definition, props, options); });
      await host.shown();
      return { result };
    }

    const field = () => document.querySelector<HTMLInputElement>('input[aria-label="Name"]');

    it("shows what it was given, and resolves once with its answer, asking no check", async () => {
      const onBeforeClose = vi.fn(() => true);
      const check = vi.fn(() => true);
      const { result } = await opened(Rename, { name: "v0.30.0", check }, { onBeforeClose });
      expect(field()?.value).toBe("v0.30.0");
      fireEvent.change(field() as HTMLInputElement, { target: { value: "v0.31.0" } });
      await armed();
      fireEvent.click(button("Rename"));
      await expect(result).resolves.toEqual({ status: "resolved", data: "v0.31.0" });
      await waitFor(() => { expect(gone()).toBe(true); });
      expect(onBeforeClose).not.toHaveBeenCalled();
      expect(check).not.toHaveBeenCalled();
    });

    it.each<[string, DialogCancelReason, () => Promise<void> | void]>([
      ["cancel()", "cancel", () => { fireEvent.click(button("Cancel")); }],
      ["Escape", "escape", () => { key({ key: "Escape" }); }],
      ["a press on the backdrop", "outside", () => host.pressBackdrop()],
    ])("is cancelled by %s, saying %s", async (_, reason, close) => {
      const { result } = await opened(Rename, { name: "a" });
      await close();
      await expect(result).resolves.toEqual({ status: "cancelled", reason });
      await waitFor(() => { expect(gone()).toBe(true); });
    });

    it("takes the caller's options: its place, and no close on a press outside", async () => {
      const { result } = await opened(Rename, { name: "a" }, { position: "center", dismissOnOutsideClick: false });
      expect((await host.shown()).dataset.position).toBe("center");
      await host.pressBackdrop();
      expect(gone()).toBe(false);
      key({ key: "Escape" });
      await expect(result).resolves.toEqual({ status: "cancelled", reason: "escape" });
    });

    it("opened again while it is open: busy, and the open one gets the keyboard back", async () => {
      await opened(Rename, { name: "a" });
      const outside = document.createElement("button");
      document.body.append(outside);
      outside.focus();
      let again!: Promise<DialogResult<string>>;
      act(() => { again = openDialog(Rename, { name: "b" }); });
      await expect(again).rejects.toMatchObject({ name: "DialogError", code: "busy" });
      expect(document.activeElement).toBe(field());
      expect(field()?.value).toBe("a");
    });

    it("is taken back by its signal: cancelled with aborted, asking no check; one aborted before does not open", async () => {
      const taken = new AbortController();
      const onBeforeClose = vi.fn(() => false);
      const check = vi.fn(() => false);
      const { result } = await opened(Rename, { name: "a", check }, { signal: taken.signal, onBeforeClose });
      act(() => { taken.abort(); });
      await expect(result).resolves.toEqual({ status: "cancelled", reason: "aborted" });
      await waitFor(() => { expect(gone()).toBe(true); });
      expect(onBeforeClose).not.toHaveBeenCalled();
      expect(check).not.toHaveBeenCalled();
      await expect(openDialog(Rename, { name: "a" }, { signal: taken.signal })).resolves.toEqual({ status: "cancelled", reason: "aborted" });
      expect(gone()).toBe(true);
    });

    it("ends with owner-gone when its outlet goes, asking no check", async () => {
      const check = vi.fn(() => false);
      const { result } = await opened(Rename, { name: "a", check });
      cleanup();
      await expect(result).resolves.toEqual({ status: "cancelled", reason: "owner-gone" });
      expect(check).not.toHaveBeenCalled();
    });

    it("rejects what is not a definition as invalid", async () => {
      await expect(openDialog({} as DialogDefinition<void, void>, undefined)).rejects.toMatchObject({ code: "invalid" });
    });

    describe("useBeforeClose", () => {
      it("asks the dialog's own check first, then the caller's: either's false keeps it open", async () => {
        const order: string[] = [];
        let own = false;
        let theirs = false;
        const { result } = await opened(Rename, { name: "a", check: (reason) => { order.push("own " + reason); return own; } }, {
          onBeforeClose: (reason) => { order.push("caller " + reason); return theirs; },
        });
        key({ key: "Escape" });
        expect(order).toEqual(["own escape"]);
        own = true;
        key({ key: "Escape" });
        expect(order).toEqual(["own escape", "own escape", "caller escape"]);
        expect(gone()).toBe(false);
        theirs = true;
        fireEvent.click(button("Cancel"));
        await expect(result).resolves.toEqual({ status: "cancelled", reason: "cancel" });
      });

      it("keeps it open when its check throws, and says so in the console; a later answer waits for it", async () => {
        const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
        const caller = vi.fn(() => true);
        let answer: (ok: boolean) => void = () => undefined;
        let throws = true;
        const { result } = await opened(Rename, {
          name: "a",
          check: () => {
            if (throws) throw new Error("not now");
            return new Promise<boolean>((done) => { answer = done; });
          },
        }, { onBeforeClose: caller });
        key({ key: "Escape" });
        expect(gone()).toBe(false);
        expect(error).toHaveBeenCalled();
        throws = false;
        key({ key: "Escape" });
        expect(caller).not.toHaveBeenCalled();
        await act(async () => { answer(true); await Promise.resolve(); });
        await expect(result).resolves.toEqual({ status: "cancelled", reason: "escape" });
        expect(caller).toHaveBeenCalledExactlyOnceWith("escape");
      });

      it("reads the state of the render on screen", async () => {
        const seen: string[] = [];
        const { result } = await opened(Rename, { name: "a", check: (_reason, typed) => { seen.push(typed); return typed === ""; } });
        fireEvent.change(field() as HTMLInputElement, { target: { value: "ab" } });
        key({ key: "Escape" });
        fireEvent.change(field() as HTMLInputElement, { target: { value: "" } });
        key({ key: "Escape" });
        expect(seen).toEqual(["ab", ""]);
        await expect(result).resolves.toEqual({ status: "cancelled", reason: "escape" });
      });
    });
  });

  // The dialog's own check is its root's, so it works in a Dialog that no call opened, on both hosts.
  describe("useBeforeClose in a declared Dialog", () => {
    it("goes with its component, and works in the declarative Dialog too", async () => {
      function Part({ keeps }: { keeps: () => boolean }) {
        useBeforeClose(() => !keeps());
        return null;
      }
      const onClose = vi.fn();
      let keeps = true;
      function Declared() {
        const [part, setPart] = useState(true);
        return (
          <Dialog open onOpenChange={(_open, reason) => { onClose(reason); }}>
            <DialogContent>
              <DialogTitle>Publish</DialogTitle>
              {part && <Part keeps={() => keeps} />}
              <DialogButtons>
                <DialogButton onClick={() => { setPart(false); }}>Drop</DialogButton>
              </DialogButtons>
            </DialogContent>
          </Dialog>
        );
      }
      render(<Declared />);
      await host.shown();
      key({ key: "Escape" });
      expect(onClose).not.toHaveBeenCalled();
      fireEvent.click(button("Drop"));
      key({ key: "Escape" });
      expect(onClose).toHaveBeenCalledExactlyOnceWith("escape");
      keeps = false;
    });

    it("throws outside a dialog, saying where it belongs", () => {
      function Loose() {
        useBeforeClose(() => true);
        return null;
      }
      vi.spyOn(console, "error").mockImplementation(() => undefined);
      expect(() => render(<Loose />)).toThrow(/useBeforeClose: called outside a dialog/);
    });
  });
});

describe("a page's openDialog (pagelib/openDialog.ts)", () => {
  type Windows = { open: (on: { request: (reason: string) => void; gone: () => void }) => Promise<unknown>; drawn: () => void; close: () => void };
  const Plain = defineDialog(({ resolve }: DialogRenderProps<void, boolean>) => (
    <PageHost.DialogContent>
      <PageHost.DialogHeader><PageHost.DialogTitle>Publish</PageHost.DialogTitle></PageHost.DialogHeader>
      <PageHost.DialogButtons><PageHost.DialogButton main onClick={() => { resolve(true); }}>Publish</PageHost.DialogButton></PageHost.DialogButtons>
    </PageHost.DialogContent>
  ));
  function windows(w: Windows | undefined) {
    (window as unknown as { cfView?: { dialogWindows?: Windows } }).cfView = w && { dialogWindows: w };
  }
  afterEach(() => { windows(undefined); });

  it("mounts its own outlet, and draws the dialog over the page", async () => {
    let result!: Promise<DialogResult<boolean>>;
    act(() => { result = PageLibrary.openDialog(Plain, undefined); });
    await page.shown();
    expect(document.querySelector("[data-dialog-outlet]")).not.toBeNull();
    await armed();
    fireEvent.click(button("Publish"));
    await expect(result).resolves.toEqual({ status: "resolved", data: true });
  });

  it.each([
    ["refused", "the page is not on screen"],
    ["no-window", "the dialog's window did not open"],
  ] as const)("rejects with %s, never cancelled, when its window does not open", async (code, error) => {
    const warn = vi.spyOn(console, "warn");
    windows({ open: () => Promise.resolve({ ok: false, code, error }), drawn: vi.fn(), close: vi.fn() });
    let result!: Promise<DialogResult<boolean>>;
    act(() => { result = PageLibrary.openDialog(Plain, undefined); });
    const failed = await result.then(() => null, (e: unknown) => e);
    expect(failed).toBeInstanceOf(DialogError);
    expect(failed).toMatchObject({ code, message: error });
    // Its caller hears why, so the page's console is told nothing.
    expect(warn).not.toHaveBeenCalled();
  });

  it("rejects with no-window when its page goes before the dialog was ever drawn", async () => {
    let gone: () => void = () => undefined;
    windows({
      open: (on) => {
        gone = on.gone;
        return new Promise(() => undefined);
      },
      drawn: vi.fn(),
      close: vi.fn(),
    });
    let result!: Promise<DialogResult<boolean>>;
    act(() => { result = PageLibrary.openDialog(Plain, undefined); });
    await act(async () => { await Promise.resolve(); });
    act(() => { gone(); });
    await expect(result).rejects.toMatchObject({ code: "no-window" });
  });
});

describe("the close path itself (newDialogCloser), as both hosts run it", () => {
  function closer(options: DialogOptions = {}) {
    const commit = vi.fn();
    const closer = newDialogCloser();
    const live = { settings: dialogSettings(options), onBeforeClose: options.onBeforeClose, commit };
    closer.opened();
    return { c: { request: (reason: DialogCancelReason) => { closer.request(() => live, reason); } }, commit };
  }

  it.each<DialogCancelReason>(["owner-gone", "aborted"])("closes on %s at once, without asking onBeforeClose or the options", (reason) => {
    const ask = vi.fn(() => false);
    const { c, commit } = closer({ onBeforeClose: ask, dismissOnEscape: false, dismissOnOutsideClick: false });
    c.request(reason);
    expect(ask).not.toHaveBeenCalled();
    expect(commit).toHaveBeenCalledExactlyOnceWith(reason);
  });

  it("closes on owner-gone while onBeforeClose is still answering, and its late yes closes nothing more", async () => {
    let answer: (ok: boolean) => void = () => undefined;
    const { c, commit } = closer({ onBeforeClose: () => new Promise<boolean>((done) => { answer = done; }) });
    c.request("escape");
    c.request("owner-gone");
    answer(true);
    await Promise.resolve();
    expect(commit).toHaveBeenCalledExactlyOnceWith("owner-gone");
  });
});

// The daemon's shapes (proto, generated) and the foundation's, which stay two because the page library's
// ui types cannot take in operations.ts: the same six reasons, a question's and a pick's answer is a
// DialogResult, and a question's notice takes the frame's tones, so that none needs a mapping.
describe("the daemon's dialog shapes", () => {
  it("are the foundation's: reasons, results and notice tones", () => {
    expectTypeOf<DialogCancelReason>().toEqualTypeOf<DaemonReason>();
    expectTypeOf<DialogResult<QuestionChoice>["status"]>().toEqualTypeOf<DialogStatus>();
    expectTypeOf<DialogResult<QuestionChoice>>().toExtend<QuestionResult>();
    expectTypeOf<DialogResult<PickerChoice>>().toExtend<PickerResult>();
    expectTypeOf<NonNullable<ComponentProps<typeof PageHost.DialogNotice>["tone"]>>().toEqualTypeOf<Tone>();
    expectTypeOf<NonNullable<ComponentProps<typeof AppHost.DialogNotice>["tone"]>>().toEqualTypeOf<Tone>();
  });
});
