// @vitest-environment node
import { create } from "@bufbuild/protobuf";
import { beforeEach, expect, it } from "vitest";
import { CallOrigin, UiContextSchema } from "../src/gen/codefoundry/v1/command_pb";
import type { Answer } from "./invoke";
import { buildIndex, surfaceElements } from "./pluginSurface";
import { ConfirmNeeded, World } from "./world";

const page = create(UiContextSchema, { origin: CallOrigin.PAGE, pagePath: "/p.html" });
const unnamed = create(UiContextSchema, { origin: CallOrigin.PAGE });
let world: World;
beforeEach(() => { world = new World(); });

/** The question the call is asked, "" for one that ran. */
async function question(name: string, args: Record<string, string>, ctx: typeof page, answer: Answer) {
  try {
    await world.invoke(name, ctx, args, answer, true);
    return "";
  } catch (err) {
    if (!(err instanceof ConfirmNeeded)) throw err;
    return err.title;
  }
}

// internal/command/yes_test.go's rules, which the mock's Registry.Invoke has too.
it("takes a page's yes as the daemon does: not from nobody, and never for consent", async () => {
  expect(await question("search.clear", {}, page, false)).not.toBe("");
  expect(await question("search.clear", {}, unnamed, "yes")).not.toBe("");
  expect(await question("search.clear", {}, page, "yes")).toBe("");
  expect(world.invocations.at(-1)).toMatchObject({ name: "search.clear", confirmed: false, yes: true });
  expect(await question("plugin.install", { ref: "o/hello", enable: "true" }, page, "yes")).not.toBe("");
});

it("lists a button's own yes", () => {
  const merge = (key: string, yes?: boolean) => ({ key, label: key, action: { command: { name: "pr.merge", ...(yes && { yes }) } } });
  const idx = buildIndex({ nodes: [{ key: "a", actions: { buttons: [merge("now", true), merge("ask")] } }] } as never);
  expect(surfaceElements(idx).map((e) => [e.key, e.yes])).toEqual([["now", true], ["ask", undefined]]);
});
