import { afterEach, expect, it, vi } from "vitest";
import { invokeCommand } from "./command";
import { readEmberArchive } from "./emberReset";

vi.mock("./command", () => ({ invokeCommand: vi.fn() }));

afterEach(() => { vi.mocked(invokeCommand).mockReset(); });

it("reads a page of a previous chat after the one before, as ember.archive.read takes it", async () => {
  vi.mocked(invokeCommand).mockResolvedValue({ exitCode: 0, message: "", resultJson: JSON.stringify({ messages: [], nextOffset: null }) });
  await readEmberArchive("a-1", 50);
  expect(vi.mocked(invokeCommand).mock.calls[0]?.slice(0, 1)).toEqual(["ember.archive.read"]);
  expect(vi.mocked(invokeCommand).mock.calls[0]?.[2]).toEqual({ id: "a-1", after: "50" });
});
