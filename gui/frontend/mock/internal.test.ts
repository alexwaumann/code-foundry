// @vitest-environment node
import { create } from "@bufbuild/protobuf";
import { expect, it } from "vitest";
import { CallOrigin, UiContextSchema, type UiContext } from "../src/gen/codefoundry/v1/command_pb";
import { ConfirmNeeded, World } from "./world";

const PLUGIN = "test-watcher";
const window = create(UiContextSchema, { activeView: "thread" });
const page = create(UiContextSchema, { activeView: "thread", origin: CallOrigin.PAGE, pagePath: "/p.html" });
const cli = create(UiContextSchema, { origin: CallOrigin.CLI });

async function outcome(world: World, name: string, ctx: UiContext, args: Record<string, string> = {}, confirmed = false): Promise<unknown> {
  try {
    await world.invoke(name, ctx, args, confirmed, true);
    return "ran";
  } catch (err) {
    return err;
  }
}

// internal/command/internal_test.go's rules, which the mock's registry has too.
it("lists and runs what is the app's own for its window alone", async () => {
  const world = new World();
  const flags = (ctx: UiContext, name: string) => world.listCommands(ctx, true).find((c) => c.name === name)?.args.map((a) => a.name);
  for (const ctx of [page, cli]) {
    expect(flags(ctx, "search.seen")).toBeUndefined();
    expect(flags(ctx, "thread.send")).not.toContain("composer-text");
    expect(await outcome(world, "layout.threads-open-as.preview", ctx, { to: "tabs" })).toMatchObject({ kind: "unavailable", message: "layout.threads-open-as.preview is the app's own: only its window runs it" });
    expect(await outcome(world, "tab.close", ctx, { next: "s-1" })).toMatchObject({ kind: "invalid", message: 'tab.close: argument "next" is the app\'s own: only its window sets it' });
  }
  expect(flags(window, "search.seen")).toEqual(["search", "hit"]);
  expect(flags(window, "thread.send")).toContain("composer-text");
  expect(await outcome(world, "layout.threads-open-as.preview", window, { to: "tabs" })).toBe("ran");
  expect(flags(window, "search.report")).toBeUndefined();
});

it("takes what a question was about only from the answer to it", async () => {
  const world = new World();
  // One that another source took over has no consent yet.
  await world.invoke("plugin.uninstall", window, { name: PLUGIN }, true, true);
  await world.invoke("plugin.install", window, { ref: "someone/code-foundry-plugin-test-watcher", force: "true" }, true, true);
  expect(world.listCommands(window, true).find((c) => c.name === "plugin.enable")?.args.map((a) => a.name)).toEqual(["name", "reason"]);
  const question = await outcome(world, "plugin.enable", window, { name: PLUGIN });
  if (!(question instanceof ConfirmNeeded)) throw new Error(`not asked: ${String(question)}`);
  const digest = question.bind["consent-digest"] ?? "";
  expect(digest).toMatch(/^[0-9a-f]{32}\.[0-9a-f]{64}$/);
  expect(await outcome(world, "plugin.enable", window, { name: PLUGIN, "consent-digest": digest.slice(0, 32) }, true)).toMatchObject({ kind: "invalid" });
  expect(await outcome(world, "plugin.enable", window, { name: PLUGIN, ...question.bind }, true)).toBe("ran");
});
