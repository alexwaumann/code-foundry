import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Notice } from "@/lib/notify";

const invokeCommand = vi.hoisted(() => vi.fn());
vi.mock("@/api/command", async (orig) => ({ ...(await orig<typeof import("@/api/command")>()), invokeCommand }));
const notify = vi.hoisted(() => vi.fn<(n: Notice) => string>(() => "id"));
vi.mock("@/lib/notify", () => ({ notify, notifyProgress: vi.fn(), dismissNotice: vi.fn() }));

const { startWayBack } = await import("./wayBack");
const { runCommandForResult } = await import("./commands");
const { useDictationStore } = await import("./dictation");
const { threadContext } = await import("./threadActions");

/** The commands invoked, as name + args. */
const invoked = () => invokeCommand.mock.calls.map((c) => ({ name: c[0] as string, args: c[2] as Record<string, string> }));
/** The toasts shown. */
const toasts = () => notify.mock.calls.map((c) => c[0]);

let stop: () => void = () => {};
beforeEach(() => {
  vi.clearAllMocks();
  invokeCommand.mockResolvedValue({ message: "done", resultJson: "" });
  stop = startWayBack();
});
afterEach(() => {
  stop();
});

describe("what a command that no longer asks says, with its way back", () => {
  it("the dictation model removed: Download again", async () => {
    useDictationStore.setState({ snapshot: { model: { downloaded: true, sizeBytes: 874_000_000, download: null } } } as never);
    await runCommandForResult("dictation.model.remove", {}, { quiet: true });
    expect(toasts().map((t) => [t.title, t.action?.label])).toEqual([["Removed the dictation model (0.9 GB)", "Download again"]]);
    toasts()[0]?.action?.onClick();
    await vi.waitFor(() => {
      expect(invoked().at(-1)?.name).toBe("dictation.model.download");
    });
  });

  it("a download stopped resumes later: nothing to take back", async () => {
    useDictationStore.setState({ snapshot: { model: { downloaded: false, sizeBytes: 874_000_000, download: { receivedBytes: 1, totalBytes: 2, bytesPerSecond: 0 } } } } as never);
    await runCommandForResult("dictation.model.remove", {}, { quiet: true });
    expect(toasts()).toEqual([]);
  });

  it("Claude restarted, and the shells that Stop waiting stopped, without a way back", async () => {
    invokeCommand.mockResolvedValueOnce({ message: "restarting Claude for thread x", resultJson: JSON.stringify({ restarted: true }) });
    await runCommandForResult("thread.restart", {}, { ctx: threadContext("s-1") });
    invokeCommand.mockResolvedValueOnce({ message: "removed", resultJson: JSON.stringify({ removed: [], failed: [], stoppedShells: [{ taskId: "b1", command: "make gui-e2e" }] }) });
    await runCommandForResult("thread.unsubscribe", { thread: "s-1", all: "true", shells: "true" }, { ctx: threadContext("s-1"), quiet: true });
    expect(toasts()).toEqual([expect.objectContaining({ title: "Restarted Claude" }), expect.objectContaining({ title: "Stopped make gui-e2e" })]);
    expect(toasts().every((t) => t.action === undefined)).toBe(true);
  });

  it("a page's or a plugin's call shows nothing of its own: it was asked", async () => {
    useDictationStore.setState({ snapshot: { model: { downloaded: true, sizeBytes: 874_000_000, download: null } } } as never);
    await runCommandForResult("dictation.model.remove", {}, { caller: "a page", quiet: true });
    expect(toasts()).toEqual([]);
  });
});
