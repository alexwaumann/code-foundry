// @vitest-environment node
import { create } from "@bufbuild/protobuf";
import { ConnectError } from "@connectrpc/connect";
import { expect, it } from "vitest";
import { UiContextSchema } from "../../src/gen/codefoundry/v1/command_pb";
import { PageCallFailureSchema } from "../../src/gen/codefoundry/v1/plugin_pb";
import { World } from "../world";

const failure = (p: Promise<unknown>) => p.then(
  () => { throw new Error("it was read"); },
  (err: unknown) => err instanceof ConnectError ? { text: err.rawMessage, code: err.findDetails(PageCallFailureSchema)[0]?.code } : { text: (err as Error).message });

// A caller built for an earlier version that reads by a name from before 1.0.0 learns the name
// of now, as an old command does (internal/command earlier_names_test.go).
it("says the call of now for a read by its earlier name", async () => {
  const world = new World();
  const run = async (name: string, args: Record<string, string>) => {
    const out = await world.invoke(name, create(UiContextSchema, {}), args);
    if (typeof out === "string") throw new Error(out);
    return out;
  };
  const was = 'there is no resource "plugin.get"; `plugin.get` is now `plugin.list <plugin>`';
  expect(await failure(run("data.read", { resource: "plugin.get" }))).toEqual({ text: was, code: "invalid" });
  expect((await failure(run("data.list", { resource: "plugin.get", paths: "true" }))).text).toContain(was);
});
