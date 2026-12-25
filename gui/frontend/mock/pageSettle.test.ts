// @vitest-environment node
import { create } from "@bufbuild/protobuf";
import { Code } from "@connectrpc/connect";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ChangePageWatchesRequestSchema, SettlePageWatchesRequestSchema } from "../src/gen/codefoundry/v1/plugin_pb";
import { HOME } from "./filesystem";
import { changePageWatches, settlePageWatches, watchPage } from "./pageWatches";
import { World } from "./world";

const stop = { at: new AbortController() };
beforeEach(() => { stop.at = new AbortController(); });
afterEach(() => { stop.at.abort(); vi.useRealTimers(); });

it("says which message has what an action did, as the daemon does", async () => {
  const world = new World();
  const stream = watchPage(world, "s", () => ({ path: HOME + "/a.html", view: "v", check: () => {} }), stop.at.signal);
  const next = async () => {
    const { values = [], number = 0n } = ((await stream.next()).value ?? {}) as { values?: { id: bigint; dataJson?: string }[]; number?: bigint };
    return { number, values: Object.fromEntries(values.map(({ id, dataJson = "null" }) => [String(id), JSON.parse(dataJson) as unknown])) };
  };
  const settle = async () => (await settlePageWatches(world, create(SettlePageWatchesRequestSchema, { session: "s" }))).number;
  const thread = [...world.threads.values()].find(t => !t.archivedAt && t.projectId && !t.createdBy);
  if (!thread) throw new Error("no thread");
  expect((await next()).number).toBe(0n);
  expect(await settle()).toBe(0n);
  const watch = (id: bigint, resource: string, args: object, select: string[]) => ({ id, resource, argsJson: JSON.stringify(args), select });
  changePageWatches(world, create(ChangePageWatchesRequestSchema, { session: "s", start: [
    watch(1n, "thread.list", { thread: [thread.id], archived: "only" }, ["items.id"]), watch(2n, "thread.list", { thread: [thread.id] }, ["items.archivedAt"])] }));
  let last = 0n;
  for (const shown = new Set<string>(); shown.size < 2;) {
    const { number, values } = await next();
    expect(number).toBe(++last);
    for (const id of Object.keys(values)) shown.add(id);
  }
  expect(await settle()).toBe(last);
  for (const archived of [true, false, true]) {
    world.archiveThread(thread.id, archived);
    expect(await settle()).toBe(++last);
    const { number, values } = await next();
    expect([number, values["1"]]).toEqual([last, { items: archived ? [{ id: thread.id }] : [] }]);
    expect(Boolean((values["2"] as { items: { archivedAt?: string }[] }).items[0]?.archivedAt)).toBe(archived);
  }

  // The message is sent though the page has ended what it was about.
  world.archiveThread(thread.id, false);
  expect(await settle()).toBe(++last);
  changePageWatches(world, create(ChangePageWatchesRequestSchema, { session: "s", end: [1n, 2n] }));
  expect(await next()).toEqual({ number: last, values: {} });
  stop.at.abort();
  await stream.next();
  await expect(settle()).rejects.toThrow(expect.objectContaining({ code: Code.NotFound }) as Error);
});
