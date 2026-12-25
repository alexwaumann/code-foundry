// @vitest-environment node
import { create } from "@bufbuild/protobuf";
import { Code, ConnectError } from "@connectrpc/connect";
import { expect, it, vi } from "vitest";
import { CallOrigin, UiContextSchema } from "../src/gen/codefoundry/v1/command_pb";
import { HELLO_DEV_PATH } from "./pluginManifests";
import { World } from "./world";

/** Thread `thread`'s own CLI calls `name`. */
async function call(world: World, thread: string, name: string, args: Record<string, string>) {
  const ctx = create(UiContextSchema, { activeThreadId: thread, origin: CallOrigin.CLI });
  const out = await world.invoke(name, ctx, { ...args, reason: "to try it" }, false, true);
  return typeof out === "string" ? { message: out } : out;
}

/** What is sent to the threads from now on: the wakes. */
function sent(world: World): string[] {
  const out: string[] = [];
  const send = world.logs.send.bind(world.logs);
  world.logs.send = (...a: Parameters<typeof send>) => {
    out.push(a[1]);
    return send(...a);
  };
  return out;
}

it("asks before a sandboxed thread enables a plugin, and a yes enables what the card showed", async () => {
  const world = new World();
  const wakes = sent(world);
  expect((await call(world, "s-3", "plugin.enable", { plugin: "acme-data" })).message).toMatch(/^This waits for the user's yes \(request rq-/);
  expect(world.plugins.pluginMsg("acme-data")?.enabled).toBe(false);
  const [r] = world.requests.list("s-3");
  expect(r).toMatchObject({ title: "Enable the plugin Acme Data 1.2.0?", summary: "Enable the plugin acme-data", allow: "Enable", inThread: false });
  expect(r?.note).toMatch(/^It comes from .*run(s)? programs as you/);

  world.requests.answer(r?.id ?? "", { allow: true, inThread: false, message: "" });
  await vi.waitFor(() => { expect(wakes.length).toBe(1); });
  expect(wakes[0]).toContain("it is done");
  expect(world.plugins.pluginMsg("acme-data")?.enabled).toBe(true);
});

it("asks before a dev plugin's build starts to run outside the sandbox, and not again while it runs", async () => {
  const world = new World();
  const wakes = sent(world);
  await call(world, "s-3", "plugin.install", { ref: HELLO_DEV_PATH, enable: "true", watch: "true" });
  const [r] = world.requests.list("s-3");
  expect(r).toMatchObject({ title: "Run the build of the plugin Hello 0.1.0 outside the sandbox?", command: "make build", allow: "Run the build", inThread: true });
  world.requests.answer(r?.id ?? "", { allow: true, inThread: false, message: "" });
  await vi.waitFor(() => { expect(wakes.length).toBe(1); });
  expect(world.plugins.pluginMsg("hello")?.devWatch).toBe(true);
  // It runs now: the same call asks nothing.
  expect((await call(world, "s-3", "plugin.install", { ref: HELLO_DEV_PATH, enable: "true", watch: "true" })).message).toContain("watching");

  // A thread out of the sandbox is not asked.
  world.requests.setSandboxed("s-4", false);
  expect((await call(world, "s-4", "plugin.install", { ref: HELLO_DEV_PATH, enable: "true", build: "npm run build", watch: "true" })).message).toContain("npm run build");
});

it("refuses to enable a dev plugin whose build cannot be read, and asks nothing", async () => {
  const world = new World();
  await world.invoke("plugin.enable", create(UiContextSchema, { origin: CallOrigin.CLI }), { plugin: "hello", enabled: "false" }, false, true);
  vi.spyOn(world.plugins, "dev").mockImplementation(() => {
    throw new ConnectError(`invalid argument: ${HELLO_DEV_PATH}: no plugin.json`, Code.InvalidArgument);
  });
  const err = await call(world, "s-3", "plugin.enable", { plugin: "hello" }).catch((e: unknown) => e);
  expect(err).toBeInstanceOf(ConnectError);
  expect((err as ConnectError).code).toBe(Code.InvalidArgument);
  expect((err as ConnectError).rawMessage).toMatch(/^what enabling the plugin hello would build cannot be read from .*, so nothing was asked: invalid argument: .*no plugin\.json$/);
  expect(world.requests.list("s-3")).toEqual([]);
  expect(world.plugins.pluginMsg("hello")?.enabled).toBe(false);
});

it("asks before a sandboxed thread installs a skill, saying where it comes from", async () => {
  const world = new World();
  await call(world, "s-3", "skill.install", { skill: "dbt-model" });
  const [r] = world.requests.list("s-3");
  expect(r).toMatchObject({ title: "Install the skill dbt-model?", allow: "Install",
    note: "It comes from the marketplace ai-marketplace (enterprise), by Data Platform. Claude Code loads it in every new session, in Code Foundry and outside it." });
});
