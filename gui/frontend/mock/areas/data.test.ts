// @vitest-environment node
import { create } from "@bufbuild/protobuf";
import type { HandlerContext } from "@connectrpc/connect";
import { ConnectError } from "@connectrpc/connect";
import { expect, it } from "vitest";
import { CallOrigin, UiContextSchema } from "../../src/gen/codefoundry/v1/command_pb";
import { WatchDataRequestSchema } from "../../src/gen/codefoundry/v1/data_pb";
import { PageCallFailureSchema } from "../../src/gen/codefoundry/v1/plugin_pb";
import { World } from "../world";
import { dataService } from "./data";

const repo = "alexwaumann/code-foundry";

async function run(world: World, name: string, args: Record<string, string>, thread = "") {
  const out = await world.invoke(name, create(UiContextSchema, { activeThreadId: thread }), args);
  if (typeof out === "string") throw new Error(out);
  return { message: out.message, data: JSON.parse(out.resultJson) as unknown };
}
const failure = (p: Promise<unknown>) => p.then(
  () => { throw new Error("it was read"); },
  (err: unknown) => err instanceof ConnectError ? { text: err.rawMessage, code: err.findDetails(PageCallFailureSchema)[0]?.code } : { text: (err as Error).message });

it("lists the resources a caller without a page can read, and what each takes", async () => {
  const world = new World();
  const all = await run(world, "data.list", {});
  expect((all.data as { items: { name: string }[] }).items.map((r) => r.name)).not.toContain("file.url");
  expect(all.message).toMatch(/^NAME +WATCH +ARGUMENTS +WHAT\n/);
  const one = await run(world, "data.list", { resource: "worktree.list", paths: "true" });
  expect(one.message).toMatch(/^worktree\.list \(read and watch\): [^]*\nfields:\n[^]*\n {2}items\.branch\n/);
  expect((await run(world, "data.list", { paths: "true" })).message).toContain("\n  items.branch\n");
  expect((await failure(run(world, "data.list", { resource: "file.url" }))).text).toContain("only for an open page");
});

it("reads a resource with the fields selected", async () => {
  const args = JSON.stringify({ repo, number: 142 });
  expect((await run(new World(), "data.read", { resource: "pr.get", args, select: "pullRequest.number,pullRequest.repo" })).data)
    .toEqual({ pullRequest: { number: 142, repo } });
});

it("takes the caller's thread where the arguments name none", async () => {
  const world = new World();
  const [mine = "", other = ""] = [...world.threads.keys()];
  world.logs.load(mine, "long");
  const items = async (args: object) => ((await run(world, "data.read", { resource: "thread.read", args: JSON.stringify(args), select: "items.id" }, mine)).data as { items: unknown[] }).items;
  expect(await items({})).toEqual(await items({ thread: mine }));
  expect(await items({})).not.toEqual(await items({ thread: other }));
  expect(await failure(run(world, "data.read", { resource: "thread.read" }))).toEqual({ text: "thread.read needs a thread", code: "invalid" });
});

it("says the code of a refusal", async () => {
  const world = new World();
  expect(await failure(run(world, "data.read", { resource: "pr.nothing" }))).toEqual({ text: 'there is no resource "pr.nothing"', code: "invalid" });
  // A read from before 1.0.0 says which one took its place.
  expect(await failure(run(world, "data.read", { resource: "thread.get" }))).toEqual({ text: 'there is no resource "thread.get"; `thread.get` is now `thread.list <thread>`', code: "invalid" });
  expect(await failure(run(world, "data.read", { resource: "worktree.list", args: '{"project":"gone"}' }))).toMatchObject({ code: "not-found" });
});

it("selects only of what plugin.check reads", async () => {
  const cli = create(UiContextSchema, { origin: CallOrigin.CLI });
  const surface = async (args: Record<string, string>) => new World().invoke("plugin.check", cli, { plugin: "p", view: "s", select: "id", ...args });
  expect(await failure(surface({ model: "true" }))).toEqual({ text: "requires --read" });
  expect((await failure(surface({}))).text).toContain("choose one operation");
});

it("watches a resource", async () => {
  const world = new World(), stop = new AbortController();
  const service = dataService(world);
  const watch = (resource: string, argsJson = "") =>
    (service.watch as (req: unknown, ctx: Pick<HandlerContext, "signal">) => AsyncIterable<object>)(create(WatchDataRequestSchema, { resource, argsJson, select: ["account.login"] }), { signal: stop.signal });
  const got: object[] = [];
  for await (const m of watch("pr.list")) { got.push(m); if (got.length === 2) stop.abort(); }
  expect(got).toEqual([{ heartbeat: {} }, { dataJson: JSON.stringify({ account: { login: world.gh.dashboard.viewer.login } }) }]);
  const refused = async () => { for await (const m of watch("thread.search")) void m; };
  expect(await failure(refused())).toEqual({ text: "thread.search cannot be watched, only read", code: "invalid" });
});
