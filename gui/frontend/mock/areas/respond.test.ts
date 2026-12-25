// @vitest-environment node
/** thread.respond assumes nothing, and what it and the waits answer, as the daemon's own do (internal/command commands_thread.go). */
import { create } from "@bufbuild/protobuf";
import { expect, it } from "vitest";
import { UiContextSchema } from "../../src/gen/codefoundry/v1/command_pb";
import { World } from "../world";

async function run(world: World, name: string, args: Record<string, string>) {
  const out = await world.invoke(name, create(UiContextSchema, {}), args);
  if (typeof out === "string") throw new Error(out);
  return JSON.parse(out.resultJson) as Record<string, unknown>;
}

it("answers a request only when told which and what", async () => {
  const world = new World();
  const asks = [...world.threads.keys()].map((id) => ({ id, pending: world.logs.pendingOf(id) })).find((t) => t.pending.length === 1 && !t.pending[0]?.question);
  if (!asks) throw new Error("no thread waits for a permission");
  const { id } = asks, request = asks.pending[0]?.requestId ?? "";
  const line = `answer with: code-foundry thread respond --thread ${id} --request ${request} allow`;
  await expect(run(world, "thread.respond", { thread: id })).rejects.toThrow(line);
  await expect(run(world, "thread.respond", { thread: id, message: "looks good" })).rejects.toThrow("--message is the reason of a deny and never allows a request");
  await expect(run(world, "thread.respond", { thread: id, answer: "Red" })).rejects.toThrow(`request ${request} is a permission and takes no --answer`);
  expect(world.logs.pendingOf(id)).toHaveLength(1);

  expect(await run(world, "thread.wait", { thread: id, until: "attention", after: "0", for: "1s" })).toMatchObject({ thread: { id }, ended: "reached", pending: [{ requestId: request, threadId: id }] });
  expect(await run(world, "thread.respond", { thread: id, decision: "deny", message: "not now" })).toMatchObject({ item: { request: { requestId: request, state: "denied" } }, pending: [] });
});
