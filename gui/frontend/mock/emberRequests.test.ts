// @vitest-environment node
import { create } from "@bufbuild/protobuf";
import { Code } from "@connectrpc/connect";
import { expect, it } from "vitest";
import { timestampFromDate } from "@bufbuild/protobuf/wkt";
import { CallOrigin, UiContextSchema } from "../src/gen/codefoundry/v1/command_pb";
import { EmberBoardSchema } from "../src/gen/codefoundry/v1/ember_pb";
import { MessageDelivery, MessageOrigin } from "../src/gen/codefoundry/v1/thread_pb";
import { ThreadState, ThreadStatus } from "../src/gen/codefoundry/v1/thread_lifecycle_pb";
import { EMBER_THREAD } from "./ember";
import { RELEASE_DECISION, RELEASE_ITEM } from "./emberChat";
import { World } from "./world";

function fixture() {
  const world = new World();
  const user = create(UiContextSchema, { activeView: "thread", activeThreadId: EMBER_THREAD });
  const run = async (name: string, args: Record<string, string> = {}, ctx = user) => {
    const res = await world.invoke(name, ctx, args, false, true);
    if (typeof res === "string") throw new Error("expected JSON");
    return JSON.parse(res.resultJson) as unknown;
  };
  const board = () => create(EmberBoardSchema, world.ember.board());
  return { world, run, board };
}

it("joins the fixture to the real user row, both roots and their pieces, with a decision", async () => {
  const { run, world, board } = fixture();
  await run("settings.set", { key: "ember.enabled", value: "true" });
  const r = board().requests[0];
  expect(r).toMatchObject({ id: RELEASE_ITEM, itemId: RELEASE_ITEM, taskIds: ["t-1a2b3c4d", "t-9c0d1e2f"], decisionIds: [RELEASE_DECISION], followupIds: [] });
  expect(r?.createdAt?.seconds).toBeLessThan(r?.updatedAt?.seconds ?? 0n);
  const anchor = world.logs.itemsOf(EMBER_THREAD).find((i) => i.id === r?.itemId);
  expect(anchor?.payload?.case === "userMessage" && anchor.payload.value.text).toContain("release notes for 0.20");
  expect(await run("ember.request.list", { query: "cf/release-notes-prs" })).toMatchObject({ items: [{ id: RELEASE_ITEM }], more: false });
  expect(await run("ember.request.get", { id: RELEASE_ITEM })).toMatchObject({
    messages: [{ kind: "origin" }, { kind: "decision", itemId: RELEASE_DECISION }],
    tasks: [{ threadId: "s-ember-notes" }, { outcome: "42 PRs in docs/release-notes/prs.txt" }, { id: "t-5e6f7a8b" }, { threadId: "s-ember-wails" }],
  });
  for (const ctx of [{ origin: CallOrigin.PAGE, activeThreadId: EMBER_THREAD }, { origin: CallOrigin.PLUGIN }, { origin: CallOrigin.CLI, activeThreadId: "s-worker" }]) {
    await expect(run("ember.request.messages", {}, create(UiContextSchema, ctx))).rejects.toThrow("is Ember's own");
  }
});

it("groups by explicit links and valid delivered user markers and republishes the board", async () => {
  const { world, run, board } = fixture();
  world.ember.reset(true);
  await run("settings.set", { key: "ember.enabled", value: "true" });
  const orig = world.logs.send(EMBER_THREAD, "Redesign search", []).id ?? "";
  expect(board().requests).toEqual([]);
  const resident = create(UiContextSchema, { origin: CallOrigin.CLI, activeThreadId: EMBER_THREAD });
  await run("ember.request.add", { id: orig, title: "Search" }, resident);
  const parent = await run("ember.task.add", { title: "Header" }) as { id: string };
  const child = await run("ember.task.add", { title: "Input", parent: parent.id }) as { id: string };
  await run("ember.request.link", { id: orig, task: child.id });
  const docs = await run("ember.task.add", { title: "Docs", request: orig }) as { id: string };
  expect(board().requests[0]?.taskIds).toEqual([parent.id, docs.id]);
  const stop = new AbortController();
  const stream = world.ember.watch(stop.signal);
  await stream.next();
  const at = new Date(Date.now() + 10_000);
  world.logs.script(EMBER_THREAD, (s) => {
    const text = `Continue request [${orig}]\nUse blue`;
    s.it({ case: "userMessage", value: { text } }, { id: "later", at });
    s.it({ case: "userMessage", value: { text, sentByThreadId: "s-worker" } });
    s.it({ case: "userMessage", value: { text, origin: MessageOrigin.WAKE } });
    s.it({ case: "userMessage", value: { text, delivery: MessageDelivery.QUEUED } });
    s.it({ case: "userMessage", value: { text: `Review request [${orig}]\nApproved` } }, { id: "review" });
  }, true);
  const update = await stream.next();
  stop.abort();
  if (update.done) throw new Error("missing board change");
  expect(create(EmberBoardSchema, update.value).requests[0]?.updatedAt).toEqual(timestampFromDate(at));
  expect(await run("ember.request.get", { id: orig })).toMatchObject({
    messages: [{ itemId: orig }, { itemId: "later", kind: "follow-up" }, { itemId: "review", kind: "decision" }],
  });
  expect(await run("ember.request.messages", { query: "blue" })).toMatchObject({ items: [{ itemId: "later", requestId: orig }] });
});

it("recalls the folded conversation without grouping neighbors, and separates old results from current ones", async () => {
  const { world, run, board } = fixture();
  world.ember.reset(true);
  await run("settings.set", { key: "ember.enabled", value: "true" });
  const first = world.logs.send(EMBER_THREAD, "Plan a violet launch", []).id ?? "";
  await run("ember.request.add", { id: first, title: "Violet rollout" });
  world.logs.script(EMBER_THREAD, (s) => {
    s.it({ case: "assistantText", value: { text: "Hidden draft" } }, { id: "draft" });
    s.tool("Read", {}, { output: "Hidden data" });
    s.it({ case: "assistantText", value: { text: "Because support is staffed" } }, { id: "reply" });
    s.it({ case: "turnEnd", value: {} });
    s.it({ case: "userMessage", value: { text: `Review request [${first}]\nHold until Friday` } }, { id: "decide" });
    s.it({ case: "userMessage", value: { text: "Hidden wake", origin: MessageOrigin.WAKE } });
    s.it({ case: "userMessage", value: { text: "Hidden steer", delivery: MessageDelivery.QUEUED } });
    s.it({ case: "userMessage", value: { text: "Other violet launch" } }, { id: "other" });
    s.it({ case: "assistantText", value: { text: "Hidden open turn" } });
  }, true);
  const task = await run("ember.task.add", { title: "Deploy", request: first }) as { id: string };
  await run("ember.task.done", { id: task.id, outcome: "Initial release" });
  await run("ember.task.edit", { id: task.id, state: "doing" });
  await run("ember.task.done", { id: task.id, outcome: "Revised release" });
  const before = board().requests;
  expect(await run("ember.recall", { query: "hidden" })).toEqual({ items: [], more: false });
  expect(await run("ember.recall", { query: "violet Friday" })).toMatchObject({ items: [{ kind: "decision", itemId: "decide", requestId: first }] });
  expect(await run("ember.recall", { query: "release" })).toMatchObject({
    items: [{ kind: "task", text: "Revised release", taskId: task.id }, { kind: "version", text: "Initial release", version: 1, requestId: first }],
  });
  expect(await run("ember.recall", { query: "violet", limit: "1" })).toMatchObject({ more: true });
  expect(await run("ember.recall", { around: "reply" })).toEqual({ items: [
    expect.objectContaining({ itemId: first }), { itemId: "reply", kind: "reply", text: "Because support is staffed", createdAt: expect.any(String) as unknown },
    expect.objectContaining({ itemId: "decide" }), { itemId: "other", kind: "user", text: "Other violet launch", createdAt: expect.any(String) as unknown },
  ], more: false });
  expect(board().requests).toEqual(before);
  await expect(run("ember.recall", { around: "draft" })).rejects.toMatchObject({ code: Code.NotFound });
  await expect(run("ember.recall", { around: "reply", limit: "1" })).rejects.toThrow("alone");
  await expect(run("ember.recall", {}, create(UiContextSchema, { origin: CallOrigin.CLI, activeThreadId: "s-worker" }))).rejects.toThrow("is Ember's own");
});

it("gives each worker on the board what it needs the user for, as thread.list does, and the team its own", () => {
  const { world, board } = fixture();
  world.addEmberWorkers();
  const worker = board().tasks.find((t) => t.thread?.id === "s-ember-notes")?.thread;
  expect(worker).toMatchObject({ needs: "", needsAnswer: false });
  world.setThreadStatus("s-ember-notes", ThreadStatus.NEEDS_ATTENTION, "question: 0.20 or 0.21?");
  expect(board().tasks.find((t) => t.thread?.id === "s-ember-notes")?.thread).toMatchObject({ needs: "question", needsAnswer: true });
  world.setThreadStatus("s-ember-notes", ThreadStatus.NEEDS_ATTENTION, "budget reached");
  expect(board().tasks.find((t) => t.thread?.id === "s-ember-notes")?.thread).toMatchObject({ needs: "budget", needsAnswer: false });
  const live = (d: { state: ThreadState }) => d.state === ThreadState.CONNECTED;
  const lead = board().tasks.find((t) => t.thread?.descendants.some(live))?.thread;
  const member = lead?.descendants.find(live);
  if (!lead || !member) throw new Error("no team on the board");
  world.setThreadStatus(member.id, ThreadStatus.NEEDS_ATTENTION, "permission: Bash rm -rf dist");
  const after = board().tasks.find((t) => t.thread?.id === lead.id)?.thread;
  expect(after?.descendants.find((d) => d.id === member.id)).toMatchObject({ needs: "permission", needsAnswer: true });
});
