import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useUiStore } from "@/stores/ui";
import { cmdInPage, digitsJumpToThreads, installJumpHold, JUMP_HOLD_MS, useJumpHintsOn, useJumpHoldStore } from "./jumpHold";

/**
 * cmd held alone shows cmd+1..9's numbers: after JUMP_HOLD_MS, never for a chord,
 * gone at once on anything else.
 */

const CLOSED = { open: false, query: "", commandName: null, page: "commands" as const, returnTo: "content" as const };

const key = (type: "keydown" | "keyup", init: KeyboardEventInit) => {
  window.dispatchEvent(new KeyboardEvent(type, { bubbles: true, cancelable: true, ...init }));
};
const metaDown = (init: KeyboardEventInit = {}) => {
  key("keydown", { key: "Meta", code: "MetaLeft", metaKey: true, ...init });
};
const metaUp = () => {
  key("keyup", { key: "Meta", code: "MetaLeft", metaKey: false });
};
const held = () => useJumpHoldStore.getState().held;
const wait = (ms: number) => {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
};

let uninstall: () => void = () => undefined;

beforeEach(() => {
  vi.useFakeTimers();
  useJumpHoldStore.setState({ held: false });
  useUiStore.setState({ palette: CLOSED, renamingThreadId: null });
  uninstall = installJumpHold();
});

afterEach(() => {
  uninstall();
  document.body.replaceChildren();
  vi.useRealTimers();
});

describe("holding cmd", () => {
  it("shows the numbers after 250ms held alone, and hides them on its release", () => {
    metaDown();
    wait(JUMP_HOLD_MS - 1);
    expect(held()).toBe(false);
    wait(1);
    expect(held()).toBe(true);
    metaUp();
    expect(held()).toBe(false);
  });

  it("a quick press shows nothing", () => {
    metaDown();
    wait(100);
    metaUp();
    wait(JUMP_HOLD_MS);
    expect(held()).toBe(false);
  });

  it.each<[string, () => void]>([
    ["another key (cmd+c)", () => {
      key("keydown", { key: "c", code: "KeyC", metaKey: true });
    }],
    ["a digit (cmd+1 jumps)", () => {
      key("keydown", { key: "1", code: "Digit1", metaKey: true });
    }],
    ["another modifier (ctrl+cmd+1 starts with ctrl)", () => {
      key("keydown", { key: "Control", code: "ControlLeft", metaKey: true, ctrlKey: true });
    }],
    ["shift", () => {
      key("keydown", { key: "Shift", code: "ShiftLeft", metaKey: true, shiftKey: true });
    }],
    ["a pointer press (cmd+click selects rows)", () => {
      window.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, metaKey: true }));
    }],
    ["the window losing focus", () => {
      window.dispatchEvent(new Event("blur"));
    }],
    ["the page hidden", () => {
      document.dispatchEvent(new Event("visibilitychange"));
    }],
    ["cmd's release", metaUp],
  ])("%s cancels the wait and hides the numbers at once", (_name, cancel) => {
    metaDown();
    wait(100);
    cancel();
    wait(JUMP_HOLD_MS);
    expect(held()).toBe(false);

    metaUp();
    metaDown();
    wait(JUMP_HOLD_MS);
    expect(held()).toBe(true);
    cancel();
    expect(held()).toBe(false);
  });

  it("after a chord the numbers wait for cmd to be pressed again", () => {
    metaDown();
    key("keydown", { key: "c", code: "KeyC", metaKey: true });
    key("keyup", { key: "c", code: "KeyC", metaKey: true });
    wait(JUMP_HOLD_MS * 4);
    expect(held()).toBe(false);
    metaUp();
    metaDown();
    wait(JUMP_HOLD_MS);
    expect(held()).toBe(true);
  });

  it.each<[string, KeyboardEventInit]>([
    ["ctrl", { ctrlKey: true }],
    ["alt", { altKey: true }],
    ["shift", { shiftKey: true }],
  ])("cmd pressed with %s held never starts the wait", (_name, mods) => {
    metaDown(mods);
    wait(JUMP_HOLD_MS * 2);
    expect(held()).toBe(false);
  });

  it("a repeat of the held key does not restart the wait", () => {
    metaDown();
    wait(200);
    metaDown({ repeat: true });
    wait(50);
    expect(held()).toBe(true);
  });

  it("a pointer moving without cmd hides them (cmd's release was missed); with cmd it does not", () => {
    metaDown();
    wait(JUMP_HOLD_MS);
    window.dispatchEvent(new MouseEvent("pointermove", { bubbles: true, metaKey: true }));
    expect(held()).toBe(true);
    window.dispatchEvent(new MouseEvent("pointermove", { bubbles: true, metaKey: false }));
    expect(held()).toBe(false);
  });

  it("not over an open dialog: cmd+1..9 do not jump behind it", () => {
    const dialog = document.createElement("div");
    dialog.setAttribute("data-slot", "dialog-content");
    dialog.setAttribute("data-state", "open");
    document.body.append(dialog);
    metaDown();
    wait(JUMP_HOLD_MS);
    expect(held()).toBe(false);
    // A closing one (Radix marks it closed) does not count.
    dialog.setAttribute("data-state", "closed");
    metaUp();
    metaDown();
    wait(JUMP_HOLD_MS);
    expect(held()).toBe(true);
  });

  it("uninstalled: hidden, and cmd does nothing", () => {
    metaDown();
    wait(JUMP_HOLD_MS);
    uninstall();
    expect(held()).toBe(false);
    metaDown();
    wait(JUMP_HOLD_MS);
    expect(held()).toBe(false);
  });
});

describe("where the numbers may show", () => {
  it.each<[string, Partial<ReturnType<typeof useUiStore.getState>>, boolean]>([
    ["nothing open", {}, true],
    ["the command palette open", { palette: { ...CLOSED, open: true } }, false],
    ["the project picker open (it takes cmd+1..9)", { palette: { ...CLOSED, open: true, page: "projects" } }, false],
    ["a thread being renamed", { renamingThreadId: "s-1" }, false],
  ])("%s: %s", (_name, ui, want) => {
    useUiStore.setState(ui);
    useJumpHoldStore.setState({ held: true });
    const { result } = renderHook(() => useJumpHintsOn());
    expect(result.current).toBe(want);
  });

  it("never while cmd is not held", () => {
    const { result } = renderHook(() => useJumpHintsOn());
    expect(result.current).toBe(false);
  });

  it("the jump's own condition is the numbers': no palette, no rename, no dialog", () => {
    const ui = { palette: CLOSED, renamingThreadId: null };
    expect(digitsJumpToThreads(ui)).toBe(true);
    expect(digitsJumpToThreads({ ...ui, palette: { ...CLOSED, open: true } })).toBe(false);
    expect(digitsJumpToThreads({ ...ui, palette: { ...CLOSED, open: true, page: "projects" } })).toBe(false);
    expect(digitsJumpToThreads({ ...ui, renamingThreadId: "s-1" })).toBe(false);
    const dialog = document.createElement("div");
    dialog.setAttribute("data-slot", "dialog-content");
    dialog.setAttribute("data-state", "open");
    document.body.append(dialog);
    expect(digitsJumpToThreads(ui)).toBe(false);
    dialog.remove();
    // A popover is not a dialog over the window: the sidebar stays in view and the jump works.
    const popover = document.createElement("div");
    popover.setAttribute("role", "dialog");
    popover.setAttribute("data-slot", "popover-content");
    popover.setAttribute("data-state", "open");
    document.body.append(popover);
    expect(digitsJumpToThreads(ui)).toBe(true);
    popover.remove();
  });
});

describe("holding cmd in a page that has the keyboard", () => {
  it("shows the numbers after 250ms, as in the shell, and hides them on the window's word", () => {
    cmdInPage(true);
    wait(JUMP_HOLD_MS - 1);
    expect(held()).toBe(false);
    // The window says it again for nothing new (another modifier let go): the wait goes on.
    cmdInPage(true);
    wait(1);
    expect(held()).toBe(true);
    cmdInPage(false);
    expect(held()).toBe(false);
  });

  it("a quick press shows nothing", () => {
    cmdInPage(true);
    wait(100);
    cmdInPage(false);
    wait(JUMP_HOLD_MS);
    expect(held()).toBe(false);
  });

  it("not over an open dialog", () => {
    const dialog = document.createElement("div");
    dialog.setAttribute("data-slot", "dialog-content");
    dialog.setAttribute("data-state", "open");
    document.body.append(dialog);
    cmdInPage(true);
    wait(JUMP_HOLD_MS);
    expect(held()).toBe(false);
  });

  it("uninstalled: does nothing", () => {
    uninstall();
    cmdInPage(true);
    wait(JUMP_HOLD_MS);
    expect(held()).toBe(false);
  });
});
