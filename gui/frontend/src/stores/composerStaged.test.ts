import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HeldItem } from "@/api/composer";

const blobs = vi.hoisted(() => new Map<string, Blob>());
const takeHeld = vi.hoisted(() => vi.fn<(threadId: string) => Promise<HeldItem[]>>());
vi.mock("@/api/composer", () => ({ takeHeld }));
vi.mock("./attachments", async (orig) => ({ ...(await orig<typeof import("./attachments")>()), readAttachmentFile: (path: string) => Promise.resolve(blobs.get(path) ?? null) }));

const { heldFor, mountComposer, resetHeld, useStagedTake } = await import("./composerStaged");
const { getDraft, updateDraft, useComposeStore } = await import("./compose");
const { threadDraftKey } = await import("./threadActions");
const { useUiStore, HOME } = await import("./ui");

/**
 * What composer.stage held coming into the draft. What the daemon holds, and who may stage, is
 * internal/command's TestComposerStage; the window putting it in a viewer's composer is e2e.
 */

const key = threadDraftKey("s1");
const png = (name: string) => new Blob([`png ${name}`], { type: "image/png" });
let unmount: () => void = () => undefined;

beforeEach(() => {
  useComposeStore.setState({ drafts: {} });
  useUiStore.setState({ selection: HOME, promptFocusSeq: 0 });
  unmount = mountComposer("s1");
});

afterEach(() => {
  unmount();
  resetHeld();
  takeHeld.mockReset();
  blobs.clear();
});

describe("heldFor", () => {
  it("fills an empty draft as it is, each staging on a line of its own, and focuses the prompt of the selected thread", async () => {
    useUiStore.setState({ selection: { kind: "thread", id: "s1" } });
    takeHeld.mockResolvedValueOnce([
      { text: "src/a.go:3-4\n> one\n> two\nwhy?", attachments: [] },
      { text: "and this", attachments: [] },
    ]);
    await heldFor("s1");
    expect(getDraft(key).text).toBe("src/a.go:3-4\n> one\n> two\nwhy?\nand this");
    expect(useUiStore.getState().promptFocusSeq).toBe(1);
  });

  it("goes on a new line after a draft that has text, and the keyboard stays where the user is", async () => {
    updateDraft(key, { text: "I was typing  \n" });
    takeHeld.mockResolvedValueOnce([{ text: "then this", attachments: [] }]);
    await heldFor("s1");
    expect(getDraft(key).text).toBe("I was typing\nthen this");
    expect(useUiStore.getState().promptFocusSeq).toBe(0);
  });

  it("attaches each file with its staged path; one the daemon no longer has is left out with the notice", async () => {
    blobs.set("/att/a.png", png("a"));
    takeHeld.mockResolvedValueOnce([{ text: "", attachments: [{ path: "/att/a.png", name: "a.png" }, { path: "/att/gone.png", name: "gone.png" }] }]);
    await heldFor("s1");
    const d = getDraft(key);
    expect(d.attachments.map((a) => [a.name, a.stagedPath, a.type])).toEqual([["a.png", "/att/a.png", "image/png"]]);
    expect(d.text).toBe("");
    expect(d.notice).toBe("gone.png: no longer staged; attach it again");
  });

  it("attaches as many as a message takes, and says how many were not", async () => {
    updateDraft(key, { attachments: Array.from({ length: 9 }, (_, i) => ({ id: `x${String(i)}`, name: "x.png", type: "image/png", size: 1, file: null, kind: "image" as const, url: null, stagedPath: `/att/x${String(i)}.png`, pages: null, thumb: null })) });
    blobs.set("/att/a.png", png("a"));
    blobs.set("/att/b.png", png("b"));
    takeHeld.mockResolvedValueOnce([{ text: "look", attachments: [{ path: "/att/a.png", name: "a.png" }, { path: "/att/b.png", name: "b.png" }] }]);
    await heldFor("s1");
    expect(getDraft(key).attachments).toHaveLength(10);
    expect(getDraft(key).notice).toBe("At most 10 attachments per message; 1 not attached");
  });

  it("takes nothing while no composer of the thread is mounted, and takes it when one mounts", async () => {
    unmount();
    await heldFor("s1");
    expect(takeHeld).not.toHaveBeenCalled();
    takeHeld.mockResolvedValueOnce([{ text: "kept", attachments: [] }]);
    const view = renderHook(() => {
      useStagedTake("s1");
    });
    await vi.waitFor(() => {
      expect(getDraft(key).text).toBe("kept");
    });
    view.unmount();
  });

  it("a composer that mounts asks nothing of the daemon for a thread that holds nothing", () => {
    const view = renderHook(() => {
      useStagedTake("s2");
    });
    expect(takeHeld).not.toHaveBeenCalled();
    view.unmount();
  });

  it("a stage that arrives during a take is taken once it ends, not by a second take at once", async () => {
    let answer: (items: HeldItem[]) => void = () => undefined;
    takeHeld.mockImplementationOnce(() => new Promise((r) => (answer = r)));
    takeHeld.mockResolvedValueOnce([{ text: "second", attachments: [] }]);
    const first = heldFor("s1");
    void heldFor("s1");
    expect(takeHeld).toHaveBeenCalledTimes(1);
    answer([{ text: "first", attachments: [] }]);
    await first;
    expect(takeHeld).toHaveBeenCalledTimes(2);
    expect(getDraft(key).text).toBe("first\nsecond");
  });

  it("waits for a send under way, so that it does not clear what came in", async () => {
    updateDraft(key, { phase: "starting" });
    takeHeld.mockResolvedValueOnce([{ text: "later", attachments: [] }]);
    const run = heldFor("s1");
    await vi.waitFor(() => {
      expect(takeHeld).toHaveBeenCalled();
    });
    expect(getDraft(key).text).toBe("");
    updateDraft(key, { phase: "idle", text: "" });
    await run;
    expect(getDraft(key).text).toBe("later");
  });

  it("a daemon that cannot be reached keeps what it holds, and the draft is left as it was until a composer mounts again", async () => {
    takeHeld.mockRejectedValueOnce(new Error("unreachable"));
    await heldFor("s1");
    expect(getDraft(key).text).toBe("");
    takeHeld.mockResolvedValueOnce([{ text: "back", attachments: [] }]);
    const view = renderHook(() => {
      useStagedTake("s1");
    });
    await vi.waitFor(() => {
      expect(getDraft(key).text).toBe("back");
    });
    view.unmount();
  });
});
