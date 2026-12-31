// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
import { invokeCommand } from "@/api/command";
import { reviewEmberReset } from "./emberReset";

vi.mock("@/api/command", () => ({ invokeCommand: vi.fn() }));

afterEach(() => { vi.mocked(invokeCommand).mockReset(); });

const replies = (json: unknown) => vi.mocked(invokeCommand).mockResolvedValue({ exitCode: 0, message: "", resultJson: JSON.stringify(json) });

it("prepares a reset, with a thread left out read as none", async () => {
  replies({ token: "t", enabled: true, messages: 0, memories: 0, requests: 0, tasks: 0, followUps: 0, questions: 0, timers: 0, proposals: 0, earlierChats: 0, blockers: [{ title: "Run", detail: "d" }] });
  const review = await reviewEmberReset();
  expect(vi.mocked(invokeCommand).mock.calls[0]?.[0]).toBe("ember.reset.prepare");
  expect(review).toMatchObject({ token: "t", threadId: "", blockers: [{ title: "Run", detail: "d", threadId: "" }] });
});
