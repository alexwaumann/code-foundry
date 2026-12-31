// @vitest-environment node
import { create } from "@bufbuild/protobuf";
import { ConnectError } from "@connectrpc/connect";
import { expect, it, vi } from "vitest";
import { CallOrigin, UiContextSchema } from "../../src/gen/codefoundry/v1/command_pb";
import { PageCallFailureSchema } from "../../src/gen/codefoundry/v1/plugin_pb";
import { commandList } from "../commandList";
import { World } from "../world";

const repo = "alexwaumann/code-foundry";
const cli = create(UiContextSchema, { origin: CallOrigin.CLI });

async function run(world: World, name: string, args: Record<string, string>) {
  const out = await world.invoke(name, cli, args);
  if (typeof out === "string") throw new Error(out);
  return { message: out.message, data: JSON.parse(out.resultJson) as unknown };
}
const failure = (p: Promise<unknown>) => p.then(
  () => { throw new Error("it was read"); },
  (err: unknown) => err instanceof ConnectError ? { text: err.rawMessage, code: err.findDetails(PageCallFailureSchema)[0]?.code } : { text: (err as Error).message });
const names = (l: { items: { name: string }[] }) => l.items.map((c) => c.name);

it("lists the commands by name, a line each, and one in full", async () => {
  const world = new World();
  const all = await run(world, "command.list", {});
  expect(all.message).toMatch(/^\d+ actions and \d+ reads \(R: a read, W: --watch follows it\)\. One in full: code-foundry command list <name>\.\n/);
  expect(all.message).toContain("\nworktree.list (RW): List Worktrees\n");
  expect(all.message).not.toContain("internal:");
  const items = (all.data as { items: { name: string; args: unknown[] }[] }).items;
  expect(items.map((c) => c.name)).toContain("plugin.hello.greet");
  expect(items.every((c) => c.args.length === 0)).toBe(true);
  expect((await run(world, "command.list", { all: "true" })).message).toMatch(/\nember\.followup\.answer: .* \(internal: user\)\n/);
  expect((await run(world, "command.list", { kind: "read" })).message).toMatch(/^\d+ reads \(W: --watch follows it\)\./);
  const one = await run(world, "command.list", { command: "worktree.list" });
  expect(one.message).toMatch(/^worktree\.list: List Worktrees \(a read that --watch follows, in Worktree\)\n[^]*\nWho may call it: anybody[^]*\nArguments:\n {2}--project <string>[^]*\nFields of --json \(--select\): [^]*items\.branch/);
});

it("asks for the registry once, however many commands the plugins have", () => {
  const world = new World();
  const asked = vi.spyOn(world, "listCommands");
  commandList(world, {});
  expect(asked).toHaveBeenCalledOnce();
});

it("gives a page and a plugin only what they may call", () => {
  const world = new World();
  const page = { outside: true };
  expect(names(commandList(world, { all: true }))).toContain("ember.followup.answer");
  expect(names(commandList(world, { all: true }, page))).not.toContain("ember.followup.answer");
  expect(() => commandList(world, { command: "ember.followup.answer" }, page)).toThrow('there is no command "ember.followup.answer" that a page or a plugin may call');
  expect(commandList(world, { command: "ember.followup.answer" }).items[0]?.internal).toBe("user");
});

it("lists what a menu offers of the plugins' commands", async () => {
  const world = new World();
  const thread = [...world.threads.keys()][0] ?? "";
  const menu = await run(world, "command.list", { menu: "thread", thread });
  expect((menu.data as { items: { plugin?: string; arg?: string }[] }).items.every((c) => c.plugin && c.arg)).toBe(true);
  expect(await failure(run(world, "command.list", { menu: "thread" }))).toEqual({ text: "a thread's menu needs thread", code: "invalid" });
  expect(await failure(run(world, "command.list", { thread }))).toEqual({ text: "thread, repo and number name the item of a menu: give menu too", code: "invalid" });
  expect(await failure(run(world, "command.list", { menu: "pr", repo, number: "1", all: "true" }))).toEqual({ text: "a menu offers the plugins' commands: not with command or all", code: "invalid" });
  expect(await failure(run(world, "command.list", { menu: "thread", thread: "s-none" }))).toEqual({ text: 'no thread "s-none"', code: "not-found" });
});

it("says why there is no such command", async () => {
  const world = new World();
  expect(await failure(run(world, "command.list", { command: "pr.nothing" }))).toEqual({ text: 'there is no command "pr.nothing"', code: "invalid" });
  expect(await failure(run(world, "command.list", { command: "pr.merge", kind: "read" }))).toEqual({ text: "pr.merge is not one of the reads", code: "invalid" });
});

it("reads with the fields selected", async () => {
  expect((await run(new World(), "pr.get", { repo, number: "142", select: "pullRequest.number,pullRequest.repo" })).data)
    .toEqual({ pullRequest: { number: 142, repo } });
});

it("selects only of what plugin.check reads", async () => {
  const cli = create(UiContextSchema, { origin: CallOrigin.CLI });
  const surface = async (args: Record<string, string>) => new World().invoke("plugin.check", cli, { plugin: "p", view: "s", select: "id", ...args });
  expect(await failure(surface({ model: "true" }))).toEqual({ text: "requires --read" });
  expect((await failure(surface({}))).text).toContain("choose one operation");
});
