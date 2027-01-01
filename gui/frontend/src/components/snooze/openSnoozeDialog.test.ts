import { createElement } from "react";
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ThreadView } from "@/api/threads";

const unsnoozeThread = vi.hoisted(() => vi.fn(() => Promise.resolve(true)));
vi.mock("@/stores/threadActions", async (orig) => ({ ...(await orig<typeof import("@/stores/threadActions")>()), unsnoozeThread }));

const { SnoozeUntil, presentSnooze } = await import("./openSnoozeDialog");
const { AppDialogOutlet } = await import("@/components/dialog/AppDialogOutlet");
const { openedDialogs } = await import("@/lib/openDialog");
const { presentInPalette } = await import("@/keys/bindings");
const { useThreadsStore } = await import("@/stores/threads");
const { useUiStore } = await import("@/stores/ui");

/** What the Snooze until dialog was opened with, while it shows (in the app's outlet); undefined when it does not. */
const shown = () => openedDialogs.getState().find((e) => e.open && e.definition === (SnoozeUntil as unknown))?.props;

const thread = (id: string, snoozedUntilMs: number | null) => ({ id, name: id, projectId: "", worktreePath: "", workspaceId: "", linkedPullRequests: [], snoozedUntilMs }) as unknown as ThreadView;

beforeEach(() => {
  useThreadsStore.setState({ byId: { a: thread("a", null), b: thread("b", 5_000) }, order: ["a", "b"] });
  render(createElement(AppDialogOutlet));
});

afterEach(async () => {
  cleanup();
  await Promise.resolve();
  vi.clearAllMocks();
});

describe("presentSnooze (thread.snooze's presenter)", () => {
  it("opens the custom dialog for a thread that is not snoozed", async () => {
    expect(presentSnooze("a")).toBe(true);
    await Promise.resolve();
    expect(shown()).toEqual({ threadId: "a", ids: [], untilMs: null, asked: null });
    expect(unsnoozeThread).not.toHaveBeenCalled();
  });

  it("unsnoozes a snoozed thread", async () => {
    expect(presentSnooze("b")).toBe(true);
    await Promise.resolve();
    expect(unsnoozeThread).toHaveBeenCalledWith("b");
    expect(shown()).toBeUndefined();
  });

  it("unsnoozes a saved thread, which has no wake time", async () => {
    useThreadsStore.setState({ byId: { c: { ...thread("c", null), savedAtMs: 5_000 } }, order: ["c"] });
    expect(presentSnooze("c")).toBe(true);
    await Promise.resolve();
    expect(unsnoozeThread).toHaveBeenCalledWith("c");
    expect(shown()).toBeUndefined();
  });

  it("falls back without a thread", () => {
    expect(presentSnooze("")).toBe(false);
    expect(presentSnooze("nope")).toBe(false);
  });

  it("replaces the palette's prompts for the selected thread", async () => {
    useUiStore.setState({ selection: { kind: "thread", id: "a" } });
    expect(presentInPalette("thread.snooze")).toBe(true);
    await Promise.resolve();
    expect(shown()).toMatchObject({ threadId: "a" });
  });
});
