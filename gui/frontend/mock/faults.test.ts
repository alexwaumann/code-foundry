// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
import { recordFault, setMockTest, takeFaults } from "./faults";

afterEach(() => {
  takeFaults();
  setMockTest("");
});

it("keeps what was thrown under the test that ran, once, and says so at once", () => {
  const said = vi.spyOn(console, "error").mockImplementation(() => undefined);
  setMockTest("threads › archives");
  recordFault(new Error("thread not found: s-1"));
  setMockTest("threads › snoozes");
  recordFault("a string");
  expect(takeFaults()).toEqual([
    { test: "threads › archives", error: expect.stringContaining("thread not found: s-1") as unknown },
    { test: "threads › snoozes", error: "a string" },
  ]);
  expect(takeFaults()).toEqual([]);
  expect(said.mock.calls[0]?.[0]).toContain('while "threads › archives" ran');
  said.mockRestore();
});
