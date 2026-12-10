/**
 * A plugin's copy action (docs/notes/toast-success-rule.md): from a visible control the
 * element shows the copy check for COPIED_MS and nothing is toasted; from a menu, which
 * closed as it ran, "Copied" is toasted; a failed copy toasts "Copy failed". The check's
 * colour in both schemes is e2e/copy-feedback.spec.ts's.
 */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Notice } from "@/lib/notify";
import type { ViewNode } from "@/api/plugin";
import { emptyContext } from "@/stores/context";
import { COPIED_MS } from "@/lib/useCopied";
import { usePluginCopiedStore } from "@/stores/pluginCopied";
import { ViewContext, type ViewCtx } from "./context";
import { NodeList } from "./NodeList";

const copyText = vi.hoisted(() => vi.fn<(text: string) => Promise<void>>(() => Promise.resolve()));
vi.mock("@/lib/clipboard", () => ({ copyText }));
const notify = vi.hoisted(() => vi.fn<(n: Notice) => number>(() => 1));
vi.mock("@/lib/notify", async (orig) => ({ ...(await orig<typeof import("@/lib/notify")>()), notify }));

const ctx: ViewCtx = { watchKey: "w", instance: "p/s/global", viewTab: "", uiContext: emptyContext, inert: false };
const COPY = { copy: "CF-407" };

function nodes(list: ViewNode[]) {
  return render(
    <ViewContext.Provider value={ctx}>
      <NodeList nodes={list} />
    </ViewContext.Provider>,
  );
}

/** Lets the copy's promise land (and Radix's close, for a menu). */
async function settle() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
}

/** Lets the check's moment pass. */
function lapse() {
  act(() => {
    vi.advanceTimersByTime(COPIED_MS);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  usePluginCopiedStore.setState({ copied: {} });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("a copy from a visible control: the check in place, no toast", () => {
  it("a labelled button swaps its icon for the check", async () => {
    nodes([{ key: "bar", actions: { buttons: [{ key: "b", label: "Copy key", icon: "clipboard", action: COPY }] } }]);
    const button = screen.getByTestId("plugin-button");
    fireEvent.click(button);
    await settle();
    expect(copyText).toHaveBeenCalledWith("CF-407");
    expect(button.dataset.copied).toBe("true");
    expect(button.querySelector("[data-copied]")?.getAttribute("class")).toContain("text-cf-success-text");
    expect(button.textContent).toBe("Copy key");
    expect(notify).not.toHaveBeenCalled();
    lapse();
    expect(button.dataset.copied).toBeUndefined();
  });

  it("a recopy restarts the moment", async () => {
    nodes([{ key: "bar", actions: { buttons: [{ key: "b", label: "Copy key", action: COPY }] } }]);
    const button = screen.getByTestId("plugin-button");
    fireEvent.click(button);
    await settle();
    act(() => {
      vi.advanceTimersByTime(COPIED_MS - 100);
    });
    fireEvent.click(button);
    await settle();
    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(button.dataset.copied).toBe("true");
    lapse();
    expect(button.dataset.copied).toBeUndefined();
  });

  it("a failed copy shows no check and toasts Copy failed", async () => {
    copyText.mockRejectedValueOnce(new Error("denied"));
    nodes([{ key: "bar", actions: { buttons: [{ key: "b", label: "Copy key", action: COPY }] } }]);
    fireEvent.click(screen.getByTestId("plugin-button"));
    await settle();
    expect(screen.getByTestId("plugin-button").dataset.copied).toBeUndefined();
    expect(notify).toHaveBeenCalledExactlyOnceWith({ level: "error", title: "Copy failed" });
  });
});

describe("a copy from a menu: the menu closed as it ran, so a toast", () => {
  it("a row's ⋯ item toasts Copied and marks nothing", async () => {
    nodes([{ key: "l", list: { rows: [{ key: "a", title: "CF-407", menu: { items: [{ key: "copy", label: "Copy key", action: COPY }] } }] } }]);
    fireEvent.pointerDown(screen.getByTestId("plugin-more"), { button: 0, ctrlKey: false });
    fireEvent.click(screen.getByRole("menuitem", { name: "Copy key" }));
    await settle();
    await settle();
    expect(copyText).toHaveBeenCalledWith("CF-407");
    expect(notify).toHaveBeenCalledExactlyOnceWith({ level: "success", title: "Copied" });
    expect(screen.queryByTestId("plugin-copied")).toBeNull();
  });
});
