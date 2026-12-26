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
    expect(settledReply("s", { asked: { id: "q", caller: "", title: "", message: "", label: "", tone: "", expiresAtMs: 0 } })).toBeUndefined();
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

  it("has no number from a daemon that sent none, as one before settle does", async () => {
    mocks.invoke.mockResolvedValueOnce({ message: "", resultJson: "{}", exitCode: 0 });
    const view = await actPage(page, "plugin.demo.add", "{}", { threadId: "", yes: false, signal, settle: "s" });
    expect(view).not.toHaveProperty("settled");
    expect(settledReply("s", view)).toBeUndefined();
  });
});
