// @vitest-environment node
import { create } from "@bufbuild/protobuf";
import { expect, it } from "vitest";
import { UiContextSchema } from "../src/gen/codefoundry/v1/command_pb";
import { World } from "./world";

it("a space that has gone is refused as the daemon refuses it: the command's name, then the resolver's words", async () => {
  const world = new World();
  const ctx = create(UiContextSchema, { activeView: "projects" });
  // An async caller: a throw before it returns its promise is a rejection too.
  const run = async () => world.invoke("space.remove", ctx, { space: "sp-gone0000", archive: "true" }, "yes", true);
  await expect(run()).rejects.toMatchObject({
    kind: "notfound",
    message: 'space.remove: no space "sp-gone0000" (`code-foundry layout get` lists them)',
  });
});
