// @vitest-environment node
import { setTimeout as sleep } from "node:timers/promises";
import { create } from "@bufbuild/protobuf";
import { expect, it } from "vitest";
import { UiContextSchema } from "../src/gen/codefoundry/v1/command_pb";
import { ThreadReportStatus } from "../src/gen/codefoundry/v1/thread_lifecycle_pb";
import type { PendingRequests, ThreadListResult, TranscriptPage } from "../src/pagelib/operations";
import { pageReads } from "./pageReads";
import { HELLO_THREAD } from "./plugins";
import { pageResource, watchPageResource } from "./pageResources";
import { World } from "./world";

const caller = { path: "", view: "", check: () => {} };

/** A world with a thread in one of its scripted states. */
function reads(state: "permission" | "question" | "streaming" | "long" | "agents" = "long") {
  const world = new World(), stop = new AbortController();
  const id = [...world.threads.values()].find((t) => !t.archivedAt && t.projectId && t.createdBy === "")?.id ?? "";
  world.logs.load(id, state);
  const query = (resource: string, args: object, select: string[] = []) => ({ resource, argsJson: JSON.stringify(args), select });
  return {
    world, id, stop,
    read: async <T>(resource: string, args: object = {}, select?: string[]) => JSON.parse(await pageResource(world, caller, query(resource, args, select), stop.signal)) as T,
    watch: (resource: string, args: object, select?: string[]) => {
      const values = watchPageResource(world, caller, query(resource, args, select), stop.signal);
      return async () => {
        const { value } = await values.next() as { value: { dataJson?: string; error?: string } };
        return value.dataJson === undefined ? value : JSON.parse(value.dataJson) as unknown;
      };
    },
  };
}

it("answers every read of threads in the form that is declared", async () => {
  const { id, read } = reads("agents");
  const { items } = await read<TranscriptPage>("thread.transcript", { id });
  // What a read needs beside the thread; the rest need nothing else.
  const args: Record<string, object> = {
    "thread.item": { id, item: items[0]?.id }, "thread.search": { query: "the" }, "thread.placement": { projects: ["repo-cf"], branch: "main" },
    "thread.pull-request-owner": { id, repo: "alexwaumann/code-foundry", number: 142 }, "thread.list": {}, "thread.commands.builtin": {}, "thread.removed": {},
  };
  const names = [...pageReads.keys()].filter((name) => name.startsWith("thread.") && name !== "thread.attachment");
  for (const name of names) expect(await read(name, args[name] ?? { id }), name).toBeTypeOf("object");
});

it("pages through thread.read back from its end and on from its start", async () => {
  const { id, world } = reads();
  type Page = Pick<TranscriptPage, "items" | "before" | "after"> & { mark?: string };
  const page = async (args: Record<string, string>) => {
    const out = await world.invoke("thread.read", create(UiContextSchema), { id, ...args });
    return JSON.parse(typeof out === "string" ? "" : out.resultJson) as Page;
  };
  const all = await page({ limit: "0" });
  expect([all.before, all.after, all.mark]).toEqual([undefined, undefined, all.items.at(-1)?.id]);
  const some = all.items.slice(-5);
  const last = await page({ limit: "2" });
  const middle = await page({ limit: "3", before: last.before ?? "" });
  expect([...middle.items, ...last.items]).toEqual(some);
  expect(await page({ limit: "2", after: middle.after ?? "" })).toEqual(last);
  expect((await page({ after: all.mark ?? "" })).items).toEqual([]);
});

it("pages through a conversation in both directions", async () => {
  const { id, read } = reads();
  const all = await read<TranscriptPage>("thread.transcript", { id, limit: 200 });
  const last = await read<TranscriptPage>("thread.transcript", { id, limit: 3 });
  expect(last).toMatchObject({ items: all.items.slice(-3), before: last.items[0]?.id });
  expect(last).not.toHaveProperty("after");
  const before = await read<TranscriptPage>("thread.transcript", { id, limit: 2, before: last.before });
  expect(before).toMatchObject({ items: all.items.slice(-5, -3), before: before.items[0]?.id, after: before.items[1]?.id });
  const after = await read<TranscriptPage>("thread.transcript", { id, after: before.after });
  expect(after).toMatchObject({ items: last.items, before: last.before, etag: last.etag });
  expect(after).not.toHaveProperty("after");
  const said = await read<TranscriptPage>("thread.transcript", { id, kinds: ["user-message"] });
  expect(new Set(said.items.map((i) => i.kind))).toEqual(new Set(["user-message"]));
  await expect(read("thread.transcript", { id, before: "gone" })).rejects.toThrow("no longer in the conversation");
  await expect(read("thread.transcript", { id, kinds: ["prose"] })).rejects.toThrow('kinds has "prose"');
});

it("says what a thread waits for, of one and of all", async () => {
  const { id, read } = reads("permission");
  const { items: requests } = await read<PendingRequests>("thread.pending", { id });
  expect(requests).toMatchObject([{ threadId: id, kind: "permission", summary: expect.stringMatching(/./) as string }]);
  expect((await read<PendingRequests>("thread.pending")).items).toContainEqual(requests[0]);
});

it("gives a watch what concerns it", async () => {
  const { world, id, stop, watch } = reads();
  const other = [...world.threads.values()].find((t) => t.id !== id && !t.archivedAt && t.projectId)?.id ?? "";
  const one = watch("thread.list", { ids: [id] }, ["items.name"]), said = watch("thread.transcript", { id, limit: 1 }, ["items.text"]);
  expect(await one()).toEqual({ items: [{ name: world.threads.get(id)?.name }] });
  await said();
  const [named, spoken] = [one(), said()];
  await world.invoke("thread.rename", undefined, { id: other, name: "another" });
  await sleep(150);
  await world.invoke("thread.rename", undefined, { id, name: "mine" });
  // The first value after the two names is the one of this thread's own.
  expect(await named).toEqual({ items: [{ name: "mine" }] });
  world.logs.stream(id, "One");
  // Text that comes in pieces is one value for all of them.
  for (const piece of [" two", " three", " four"]) world.logs.delta(id, piece);
  expect(await spoken).toEqual({ items: [{ text: "One two three four" }] });
  stop.abort();
});

it("counts and cuts a list, and says how deep each thread is below another", async () => {
  const { world, read } = reads();
  world.addLiveCount();
  const tree = await read<ThreadListResult>("thread.list", { descendantsOf: "s-lc-lead" });
  expect(tree.items.map((t, i) => [t.id, tree.depths[i]])).toEqual(expect.arrayContaining([["s-lc-lead", 0], ["s-lc-row", 1], ["s-lc-snap", 2]]));
  expect(await read<ThreadListResult>("thread.list", { descendantsOf: "s-lc-lead", limit: 1 })).toMatchObject({ items: [{}], more: true, total: tree.items.length });
});

it("leaves archived threads and the app's own agents out until they are asked for", async () => {
  const { world, id, read } = reads();
  const put = [...world.threads.values()].find((t) => t.id !== id && !t.archivedAt && !t.owner && !t.resident);
  if (!put) throw new Error("only one thread");
  put.archivedAt = new Date();
  const ids = async (args: object) => (await read<ThreadListResult>("thread.list", { limit: 500, ...args })).items.map((t) => t.id);
  const [open, included, only] = [await ids({}), await ids({ archived: "include" }), await ids({ archived: "only" })];
  expect(open).not.toContain(put.id);
  expect(only).toContain(put.id);
  expect(only.some((one) => open.includes(one))).toBe(false);
  expect(included.toSorted()).toEqual([...open, ...only].toSorted());
  expect((await ids({ sidebar: true })).concat(await ids({ sidebar: false })).toSorted()).toEqual(open.toSorted());
  for (const args of [{ archived: true }, { resident: true }, { labels: "a" }, { onlyArchived: true }]) await expect(ids(args), JSON.stringify(args)).rejects.toThrow("thread.list");
});

it("names who made a thread and what it reported, and opens it as a navigation does", async () => {
  const { world, id, read } = reads();
  const child = [...world.threads.values()].find((t) => t.id !== id && !t.archivedAt && !t.owner);
  if (!child) throw new Error("only one thread");
  child.createdBy = id;
  child.report = { status: ThreadReportStatus.DONE, summary: "Opened it", data: '{"pr":412}', at: new Date() };
  expect(await read("thread.get", { id: child.id })).toMatchObject({ createdByThreadId: id, report: { data: { pr: 412 } } });
  expect(await read("thread.get", { id: HELLO_THREAD })).toMatchObject({ plugin: "hello" });
  expect(await read("thread.get", { id })).not.toHaveProperty("createdByThreadId");

  const open = await world.invoke("thread.open", create(UiContextSchema, { activeView: "thread" }), { id, focus: "true" }, false, true);
  if (typeof open === "string") throw new Error(open);
  expect(JSON.parse(open.resultJson)).toEqual({ existing: expect.any(Boolean) as boolean, focused: true });
  expect(open).toHaveProperty("layoutRevision", BigInt(world.layout.rev));
});
