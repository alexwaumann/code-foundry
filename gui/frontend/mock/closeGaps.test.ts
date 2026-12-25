// @vitest-environment node
import { create } from "@bufbuild/protobuf";
import { expect, it } from "vitest";
import { CallOrigin, UiContextSchema } from "../src/gen/codefoundry/v1/command_pb";
import { ConfirmNeeded, World } from "./world";

/** Thread `thread`'s own CLI calls `name`, with its --yes when yes. */
async function call(world: World, thread: string, name: string, args: Record<string, string>, yes = false) {
  const ctx = create(UiContextSchema, { activeThreadId: thread, origin: CallOrigin.CLI });
  const out = await world.invoke(name, ctx, { ...args, reason: "to go on" }, yes ? "yes" : false, true);
  return typeof out === "string" ? { message: out } : out;
}

it("asks before a sandboxed thread sets up, turns on or updates a skill, as before it installs one", async () => {
  const world = new World();
  for (const [name, args, want] of [
    ["skill.setup", { skill: "jira-sync" }, { title: "Run the setup script of the skill jira-sync outside the sandbox?", command: "/bin/sh install.sh", allow: "Run setup",
      call: { command: "skill.setup", args: { skill: "jira-sync" } } }],
    ["skill.enable", { skill: "sql-helper" }, { title: "Enable the skill sql-helper?", allow: "Enable",
      note: "It comes from the marketplace ai-marketplace (enterprise), by Jane Doe. Claude Code loads it in every new session, in Code Foundry and outside it.",
      call: { command: "skill.enable", args: { skill: "sql-helper", kind: "skill", enabled: "true" } } }],
    ["skill.update", { skill: "enterprise-data" }, { title: "Update the Claude Code plugin enterprise-data?", allow: "Update",
      call: { command: "skill.update", args: { skill: "enterprise-data@ai-marketplace", kind: "plugin" } } }],
    ["plugin.update", { plugin: "test-watcher" }, { title: "Update the plugin test-watcher?", allow: "Update",
      note: "From 0.0.9 to 0.1.0, from the registry https://github.com/alexwaumann/code-foundry-plugins. The new version starts at once, and it can read your files and run programs as you.",
      call: { command: "plugin.update", args: { plugin: "test-watcher" } } }],
  ] as const) {
    expect((await call(world, "s-3", name, args)).message).toMatch(/^This waits for the user's yes/);
    const r = world.requests.list("s-3").find((q) => q.action === name);
    expect(r).toMatchObject(want);
  }
  expect(world.requests.list("s-3").find((q) => q.action === "skill.update")?.note).toContain("It goes from 1.3.2 to 1.4.0.");

  // Turning one off, one that is on, a skill with nothing on offer and a list of updates ask nothing.
  const before = world.requests.list("s-3").length;
  await call(world, "s-3", "skill.enable", { skill: "pr-review" });
  await call(world, "s-3", "skill.update", { skill: "pr-review" });
  await call(world, "s-3", "skill.update", { check: "true" });
  await call(world, "s-3", "plugin.update", { check: "true" });
  expect(world.requests.list("s-3")).toHaveLength(before);
});

it("asks before a sandboxed thread starts a shell's own program again, and not for a login shell", async () => {
  const world = new World();
  expect((await call(world, "s-3", "terminal.new", { replace: "t-top" })).message).toMatch(/^This waits/);
  expect(world.requests.list("s-3")[0]).toMatchObject({ title: "Run this command outside the sandbox?", command: "top", inThread: true, run: { argv: ["top"] } });
  expect(world.terms.has("t-top")).toBe(true);
  expect((await call(world, "s-3", "terminal.new", { replace: "t-s1-shell" })).message).toContain("replaced terminal t-s1-shell");
  expect(world.requests.list("s-3")).toHaveLength(1);
});

it("asks a thread out of the sandbox for the consent to a plugin, which its --yes does not give", async () => {
  const world = new World();
  world.requests.setSandboxed("s-4", false);
  expect((await call(world, "s-4", "plugin.enable", { plugin: "acme-data" }, true)).message).toMatch(/^This waits/);
  expect(world.requests.list("s-4")[0]).toMatchObject({ action: "plugin.enable", allow: "Enable" });
  expect(world.plugins.pluginMsg("acme-data")?.enabled).toBe(false);
});

it("takes a page's yes up front for no question that a sandboxed thread's page has to ask", async () => {
  const world = new World();
  const page = create(UiContextSchema, { activeThreadId: "s-3", origin: CallOrigin.PAGE });
  const err = await Promise.resolve().then(async () => world.invoke("terminal.new", page, { run: "make release" }, "yes", true)).catch((e: unknown) => e);
  expect(err).toBeInstanceOf(ConfirmNeeded);
  expect((err as ConfirmNeeded).message).toContain("make release");
});
