// @vitest-environment node
import { create } from "@bufbuild/protobuf";
import { Code } from "@connectrpc/connect";
import { expect, it } from "vitest";
import { timestampFromDate } from "@bufbuild/protobuf/wkt";
import { CallOrigin, UiContextSchema } from "../src/gen/codefoundry/v1/command_pb";
import { EmberBoardSchema } from "../src/gen/codefoundry/v1/ember_pb";
import { MessageDelivery, MessageOrigin } from "../src/gen/codefoundry/v1/thread_pb";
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
  await run("ember.enable");
  const r = board().requests[0];
  expect(r).toMatchObject({ id: RELEASE_ITEM, itemId: RELEASE_ITEM, taskIds: ["t-1a2b3c4d", "t-9c0d1e2f"], decisionIds: [RELEASE_DECISION], followupIds: [] });
  expect(r?.createdAt?.seconds).toBeLessThan(r?.updatedAt?.seconds ?? 0n);
  const anchor = world.logs.itemsOf(EMBER_THREAD).find((i) => i.id === r?.itemId);
  expect(anchor?.payload?.case === "userMessage" && anchor.payload.value.text).toContain("release notes for 0.20");
  expect(await run("ember.request.list", { query: "cf/release-notes-prs" })).toMatchObject([{ id: RELEASE_ITEM }]);
  expect(await run("ember.request.show", { id: RELEASE_ITEM })).toMatchObject({
    messages: [{ kind: "origin" }, { kind: "decision", itemId: RELEASE_DECISION }],
    tasks: [{ threadId: "s-ember-notes" }, { outcome: "42 PRs in docs/release-notes/prs.txt" }, { id: "t-5e6f7a8b" }, { threadId: "s-ember-wails" }],
  });
  for (const ctx of [{ origin: CallOrigin.PAGE, activeThreadId: EMBER_THREAD }, { origin: CallOrigin.PLUGIN }, { origin: CallOrigin.CLI, activeThreadId: "s-worker" }]) {
    await expect(run("ember.request.messages", {}, create(UiContextSchema, ctx))).rejects.toMatchObject({ code: Code.PermissionDenied });
  }
});

it("groups by explicit links and valid delivered user markers and republishes the board", async () => {
  const { world, run, board } = fixture();
  world.ember.reset(true);
  await run("ember.enable");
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
  await run("ember.reseed");
  expect(await run("ember.request.show", { id: orig })).toMatchObject({
    messages: [{ itemId: orig }, { itemId: "later", kind: "followup" }, { itemId: "review", kind: "decision" }],
  });
  expect(await run("ember.request.messages", { query: "blue" })).toMatchObject([{ itemId: "later", requestId: orig }]);
});
