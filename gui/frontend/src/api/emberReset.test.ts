// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
import { invokeCommand } from "./command";
import { listEmberArchives, readEmberArchive, reviewEmberReset } from "./emberReset";

vi.mock("./command", () => ({ invokeCommand: vi.fn() }));

afterEach(() => { vi.mocked(invokeCommand).mockReset(); });

it("reads a page of a previous chat after the one before, as ember.archive.read takes it", async () => {
  vi.mocked(invokeCommand).mockResolvedValue({ exitCode: 0, message: "", resultJson: JSON.stringify({ items: [], more: false }) });
  await readEmberArchive("a-1", 50);
  expect(vi.mocked(invokeCommand).mock.calls[0]?.slice(0, 1)).toEqual(["ember.archive.read"]);
  expect(vi.mocked(invokeCommand).mock.calls[0]?.[2]).toEqual({ id: "a-1", after: "50" });
});

const replies = (json: unknown) => vi.mocked(invokeCommand).mockResolvedValue({ exitCode: 0, message: "", resultJson: JSON.stringify(json) });

it("turns a page's times into milliseconds, and its next into the offset only while there is more", async () => {
  replies({ items: [{ at: "2026-12-17T09:30:00-06:00", user: true, text: "hi" }], more: true, next: 50 });
  expect(await readEmberArchive("a-1")).toEqual({ messages: [{ atMs: Date.parse("2026-12-17T15:30:00Z"), user: true, text: "hi" }], nextOffset: 50 });
  replies({ items: [], more: false });
  expect((await readEmberArchive("a-1", 50)).nextOffset).toBeNull();
});

it("lists previous chats from archives", async () => {
  replies({ archives: [{ id: "r1", at: "2026-12-17T15:30:00Z", messages: 3 }] });
  expect(await listEmberArchives()).toEqual([{ id: "r1", atMs: Date.parse("2026-12-17T15:30:00Z"), messages: 3 }]);
});

it("prepares a reset, with a thread left out read as none", async () => {
  replies({ token: "t", enabled: true, messages: 0, memories: 0, requests: 0, tasks: 0, followUps: 0, questions: 0, timers: 0, proposals: 0, blockers: [{ title: "Run", detail: "d" }] });
  const review = await reviewEmberReset();
  expect(vi.mocked(invokeCommand).mock.calls[0]?.[0]).toBe("ember.reset.prepare");
  expect(review).toMatchObject({ token: "t", threadId: "", blockers: [{ title: "Run", detail: "d", threadId: "" }] });
});
