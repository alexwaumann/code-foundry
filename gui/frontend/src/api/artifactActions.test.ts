import { timestampFromMs } from "@bufbuild/protobuf/wkt";
import { expect, it, vi } from "vitest";
import { runArtifactAction } from "./artifactActions";

const mocks = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("./endpoint", () => ({ daemon: { client: () => mocks } }));

const doc = { path: "/a.html", artifactId: "a", documentId: "d" };
const question = { id: "q", caller: "", title: "Reset", message: "Reset?", label: "Reset", tone: "", expiresAt: timestampFromMs(Date.now() + 60_000) };

it("names the page's stream on the act and on the yes, and hands on the number of the reply that ended it", async () => {
  mocks.invoke.mockResolvedValueOnce({ asked: question }).mockResolvedValueOnce({ message: "", resultJson: "", exitCode: 0, settled: 3n });
  const got = vi.fn();
  const result = await runArtifactAction(doc, { command: "plugin.demo.reset", argsJson: "{}", yes: false, threadId: "", settle: { session: "s", got } }, new AbortController().signal,
    async (reply, _signal, answer) => {
      expect(got).not.toHaveBeenCalled();
      if (!reply.ok || !reply.asked || !reply.question) throw new Error("no question");
      const yes = await answer.agree(reply.question);
      return { ok: true as const, data: yes.data };
    });
  expect(result).toMatchObject({ ok: true });
  expect(mocks.invoke.mock.calls.map(([c]) => (c as { settle?: string }).settle)).toEqual(["s", "s"]);
  expect(got).toHaveBeenCalledExactlyOnceWith({ session: "s", number: 3 });
});

it("hands on none when the reply brought none", async () => {
  mocks.invoke.mockResolvedValueOnce({ message: "", resultJson: "", exitCode: 0 });
  const got = vi.fn();
  await runArtifactAction(doc, { command: "plugin.demo.add", argsJson: "{}", yes: false, threadId: "", settle: { session: "s", got } }, new AbortController().signal,
    reply => Promise.resolve({ ok: true as const, data: reply.data }));
  expect(got).toHaveBeenCalledExactlyOnceWith(undefined);
});
