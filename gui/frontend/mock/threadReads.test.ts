// @vitest-environment node
import { setTimeout as sleep } from "node:timers/promises";
import { create } from "@bufbuild/protobuf";
import { expect, it } from "vitest";
import { UiContextSchema } from "../src/gen/codefoundry/v1/command_pb";
import { ThreadReportStatus } from "../src/gen/codefoundry/v1/thread_lifecycle_pb";
import type { ThreadListResult, ThreadRequestDetail, TranscriptPage } from "../src/pagelib/operations";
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
  const { items } = await read<TranscriptPage>("thread.read", { thread: id });
  // What a read needs beside the thread; those of 1.0.0 name it with thread, the older ones with id.
  const args: Record<string, object> = {
    "thread.read": { thread: id, item: items[0]?.id }, "thread.agents": { thread: id }, "thread.subscriptions": { thread: id },
    "thread.search": { query: "the" }, "thread.placement": { projects: ["repo-cf"], branch: "main" },
    "thread.list": { removed: "include" }, "thread.commands.builtin": {}, "usage.get": { thread: id },
  };
  // thread.request names a request, which this world has none of: its own test has one.
  const names = [...pageReads.keys()].filter((name) => (name.startsWith("thread.") || name === "usage.get") && name !== "thread.request");
  for (const name of names) expect(await read(name, args[name] ?? { id }), name).toBeTypeOf("object");
  expect((await read<TranscriptPage>("thread.read", { thread: id, item: items[0]?.id })).items).toEqual([expect.objectContaining({ id: items[0]?.id })]);
});

it("reads a request whole with its suggestions as records, and no other item", async () => {
  const { id, read } = reads("permission");
  const { items } = await read<TranscriptPage>("thread.read", { thread: id, kinds: ["permission"] });
  const ask = items.at(-1);
  const got = await read<ThreadRequestDetail>("thread.request", { thread: id, item: ask?.id });
  expect(got.item.id).toBe(ask?.id);
  expect(got.item.request?.suggestions).toEqual([{ kind: "add-rules", rules: [{ tool: "Bash", content: "git push:*" }], behavior: "allow", directories: [], destination: "session" }]);
  expect(got.terminal).toBeUndefined();
  const text = (await read<TranscriptPage>("thread.read", { thread: id, kinds: ["assistant-text"] })).items[0];
  await expect(read("thread.request", { thread: id, item: text?.id })).rejects.toThrow("is no request");
  await expect(read("thread.request", { thread: id, item: "gone" })).rejects.toThrow("no such item");
});

it("thread.search --role user takes thread, noProject and full as the window sends them, its defaults not given", async () => {
  const { id, world } = reads();
  const search = async (args: Record<string, string>) => {
    const out = await world.invoke("thread.search", create(UiContextSchema), { role: "user", ...args });
    return JSON.parse(typeof out === "string" ? "" : out.resultJson) as { prompts: { items: { threadId: string }[]; more: boolean } };
  };
  const one = await search({ thread: id, full: "true", limit: "50" });
  expect(one.prompts.items.length).toBeGreaterThan(0);
  expect(new Set(one.prompts.items.map((p) => p.threadId))).toEqual(new Set([id]));
  await expect(search({ full: "true", limit: "51" })).rejects.toThrow("limit must be 1 to 50");
  await expect(search({ "no-project": "true", projects: "repo-cf" })).rejects.toThrow("not with --projects");
  await expect(world.invoke("thread.search", create(UiContextSchema), { query: "x", full: "true" })).rejects.toThrow("goes with --role user");
});

it("pages through thread.read back from its end and on from its start", async () => {
  const { id, world } = reads();
  type Page = Pick<TranscriptPage, "items" | "before" | "after"> & { mark?: string };
  const page = async (args: Record<string, string>) => {
    const out = await world.invoke("thread.read", create(UiContextSchema), { thread: id, ...args });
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
  const all = await read<TranscriptPage>("thread.read", { thread: id, limit: 200 });
  const last = await read<TranscriptPage>("thread.read", { thread: id, limit: 3 });
  expect(last).toMatchObject({ items: all.items.slice(-3), before: last.items[0]?.id });
  expect(last).not.toHaveProperty("after");
  const before = await read<TranscriptPage>("thread.read", { thread: id, limit: 2, before: last.before });
  expect(before).toMatchObject({ items: all.items.slice(-5, -3), before: before.items[0]?.id, after: before.items[1]?.id });
  const after = await read<TranscriptPage>("thread.read", { thread: id, after: before.after });
  expect(after).toMatchObject({ items: last.items, before: last.before, etag: last.etag });
  expect(after).not.toHaveProperty("after");
  const said = await read<TranscriptPage>("thread.read", { thread: id, kinds: ["user-message"] });
  expect(new Set(said.items.map((i) => i.kind))).toEqual(new Set(["user-message"]));
  await expect(read("thread.read", { thread: id, before: "gone" })).rejects.toThrow("no longer in the conversation");
  await expect(read("thread.read", { thread: id, kinds: ["prose"] })).rejects.toThrow('kinds has "prose"');
});

it("says what a thread waits for, of one and of all", async () => {
  const { id, read } = reads("permission");
  const { pending: requests } = await read<ThreadListResult>("thread.list", { thread: [id] });
  expect(requests).toMatchObject([{ threadId: id, kind: "permission", summary: expect.stringMatching(/./) as string }]);
  expect((await read<ThreadListResult>("thread.list", { limit: 500 })).pending).toContainEqual(requests[0]);
});

it("says what each thread needs the user for, and lists those that need them (Thread.Needs)", async () => {
  const { world, id, read } = reads("permission");
  const rows = async (args: object) => (await read<ThreadListResult>("thread.list", { limit: 500, ...args })).items;
  expect((await rows({ thread: [id] }))[0]).toMatchObject({ needs: "permission", needsAnswer: true });
  const [all, needing, not] = [await rows({}), await rows({ needs: true }), await rows({ needs: false })];
  expect(needing.map((t) => t.id)).toContain(id);
  for (const t of needing) expect(t.needs, t.id).toBeTruthy();
  for (const t of not) expect(t.needs, t.id).toBeUndefined();
  expect([...needing, ...not].map((t) => t.id).toSorted()).toEqual(all.map((t) => t.id).toSorted());
  // Put away, an ask still needs the user; a finished turn needs nothing.
  const s = world.threads.get(id);
  if (!s) throw new Error("no thread");
  s.savedAt = new Date();
  expect((await rows({ thread: [id] }))[0]).toMatchObject({ needs: "permission", needsAnswer: true });
  s.statusReason = "finished";
  expect((await rows({ thread: [id] }))[0]?.needs).toBeUndefined();
  s.savedAt = null;
  expect((await rows({ thread: [id] }))[0]).toMatchObject({ needs: "done" });
  expect((await rows({ thread: [id] }))[0]?.needsAnswer).toBeUndefined();
});

it("gives a watch what concerns it", async () => {
  const { world, id, stop, watch } = reads();
  const other = [...world.threads.values()].find((t) => t.id !== id && !t.archivedAt && t.projectId)?.id ?? "";
  const one = watch("thread.list", { thread: [id] }, ["items.name"]), said = watch("thread.read", { thread: id, limit: 1 }, ["items.text"]);
  expect(await one()).toEqual({ items: [{ name: world.threads.get(id)?.name }] });
  await said();
  const [named, spoken] = [one(), said()];
  await world.invoke("thread.rename", undefined, { thread: other, name: "another" });
  await sleep(150);
  await world.invoke("thread.rename", undefined, { thread: id, name: "mine" });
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
  const one = async (thread: string) => (await read<ThreadListResult>("thread.list", { thread: [thread] })).items;
  expect(await one(child.id)).toMatchObject([{ createdByThreadId: id, report: { data: { pr: 412 } } }]);
  expect(await one(HELLO_THREAD)).toMatchObject([{ plugin: "hello" }]);
  expect((await one(id))[0]).not.toHaveProperty("createdByThreadId");
  // Of the reports: those of a status, and none for the threads without one.
  const reported = async (report: string) => (await read<ThreadListResult>("thread.list", { report, limit: 500 })).items.map((t) => t.id);
  expect(await reported("done")).toContain(child.id);
  expect(await reported("none")).not.toContain(child.id);
  expect((await reported("any")).toSorted()).toEqual((await read<ThreadListResult>("thread.list", { limit: 500 })).items.map((t) => t.id).toSorted());

  const open = await world.invoke("thread.open", create(UiContextSchema, { activeView: "thread" }), { thread: id, focus: "true" }, false, true);
  if (typeof open === "string") throw new Error(open);
  expect(JSON.parse(open.resultJson)).toEqual({ existing: expect.any(Boolean) as boolean, focused: true });
  expect(open).toHaveProperty("layoutRevision", BigInt(world.layout.rev));
});
