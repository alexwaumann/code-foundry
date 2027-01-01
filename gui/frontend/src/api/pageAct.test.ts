import { describe, expect, it, vi } from "vitest";
import { actPage, settledReply, type PageActView } from "./pageAct";

const ran = (settled?: number): PageActView => ({ asked: null, message: "", resultJson: "", exitCode: 0, ...(settled !== undefined && { settled }) });

describe("settledReply", () => {
  it("is the reply's number for the stream that the act named", () => {
    expect(settledReply("s", ran(4))).toEqual({ session: "s", number: 4 });
    expect(settledReply("s", ran(0))).toEqual({ session: "s", number: 0 });
  });

  it("is none for an act that named no stream, brought no number, or asked", () => {
    expect(settledReply(undefined, ran(4))).toBeUndefined();
    expect(settledReply("", ran(4))).toBeUndefined();
    expect(settledReply("s", ran())).toBeUndefined();
    expect(settledReply("s", { asked: { id: "q", caller: "", title: "", message: "", detail: "", label: "", tone: "" } })).toBeUndefined();
  });
});

const mocks = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("./endpoint", () => ({ daemon: { client: () => mocks } }));

describe("actPage", () => {
  const page = { page: { case: "html" as const, value: { path: "/a.html" } } };
  const signal = new AbortController().signal;

  it("names the stream to settle, and takes the reply's number", async () => {
    mocks.invoke.mockResolvedValueOnce({ message: "", resultJson: "{}", exitCode: 0, settled: 7n });
    await expect(actPage(page, "plugin.demo.add", "{}", { threadId: "", yes: false, signal, settle: "s" })).resolves.toMatchObject({ asked: null, settled: 7 });
    expect(mocks.invoke).toHaveBeenLastCalledWith(expect.objectContaining({ settle: "s", gesture: true }), { signal });
  });

  // The window's word that the page's own dialog is on top, which makes its question that dialog's child.
  it("says over_page_dialog only when the window found the page's dialog on top", async () => {
    mocks.invoke.mockResolvedValue({ message: "", resultJson: "{}", exitCode: 0 });
    await actPage(page, "dialog.show", "{}", { threadId: "", yes: false, signal, overPageDialog: true });
    expect(mocks.invoke).toHaveBeenLastCalledWith(expect.objectContaining({ name: "dialog.show", overPageDialog: true, gesture: true }), { signal });
    await actPage(page, "dialog.show", "{}", { threadId: "", yes: false, signal });
    expect(mocks.invoke.mock.lastCall?.[0]).not.toHaveProperty("overPageDialog");
  });

  it("has no number from a daemon that sent none, as one before settle does", async () => {
    mocks.invoke.mockResolvedValueOnce({ message: "", resultJson: "{}", exitCode: 0 });
    const view = await actPage(page, "plugin.demo.add", "{}", { threadId: "", yes: false, signal, settle: "s" });
    expect(view).not.toHaveProperty("settled");
    expect(settledReply("s", view)).toBeUndefined();
  });
});

describe("the tab that a page's navigation opened", () => {
  const page = { page: { case: "html" as const, value: { path: "/a.html" } } };
  const signal = new AbortController().signal;
  const end = (reply: { data: unknown }) => Promise.resolve({ ok: true as const, data: reply.data });
  const act = (opened: () => void) => ({ command: "pr.open", argsJson: "{}", yes: false, threadId: "", opened });

  it("is the window's, from the reply that names it: the page gets the data alone", async () => {
    const { runPageAct } = await import("./pageActRun");
    mocks.invoke.mockResolvedValueOnce({ message: "", resultJson: '{"existing":true,"focused":true}', exitCode: 0, layoutRevision: 9n, layoutTab: "t-pr" });
    const opened = vi.fn();
    await expect(runPageAct(page, act(opened), signal, end)).resolves.toEqual({ ok: true, data: { existing: true, focused: true } });
    expect(opened).toHaveBeenCalledExactlyOnceWith({ tabId: "t-pr", revision: 9 });
  });

  it("is none from a reply that names none: it did not take the focus, or the daemon is older", async () => {
    const { runPageAct } = await import("./pageActRun");
    mocks.invoke.mockResolvedValueOnce({ message: "", resultJson: '{"existing":true,"focused":true}', exitCode: 0, layoutRevision: 0n, layoutTab: "" });
    const opened = vi.fn();
    await runPageAct(page, act(opened), signal, end);
    expect(opened).not.toHaveBeenCalled();
  });
});
