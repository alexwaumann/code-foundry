// @vitest-environment node
import { beforeEach, expect, it } from "vitest";
import { commandList } from "./commandList";
import { CommandError } from "./errors";
import { MockFiles } from "./files";
import { HELLO_DEV_PATH } from "./pluginManifests";
import { World } from "./world";

// internal/store/plugin/absent_test.go's rules, which the mock's Registry.Invoke and command.list
// by name have too: a command of a plugin that does not run says what it needs.
let world: World;
beforeEach(() => {
  world = new World();
  world.files = new MockFiles(() => undefined);
});

async function refusal(name: string): Promise<CommandError> {
  try {
    await world.invoke(name, undefined, {});
  } catch (err) {
    if (err instanceof CommandError) return err;
    throw err;
  }
  throw new Error(`${name} ran`);
}

it("says that a disabled plugin is disabled, and where to enable it", async () => {
  world.plugins.disable("hello");
  const err = await refusal("plugin.hello.greet");
  expect(err).toMatchObject({ kind: "unavailable", message: "Hello is disabled: enable it in Settings → Plugins", failed: false });
  expect(world.plugins.whyAbsent("plugin.hello.greet")).toBe(err.message);
  expect(() => commandList(world, { command: "plugin.hello.greet" })).toThrow(expect.objectContaining({ rawMessage: err.message, details: [expect.objectContaining({ value: { code: "unavailable" } })] }));
});

it("tells the author of a plugin made for an older Code Foundry what to change", async () => {
  world.files?.write(`${HELLO_DEV_PATH}/plugin.json`, JSON.stringify({ name: "hello", displayName: "Hello", version: "0.1.0", protocol: 1, exec: ["bin/plugin"] }));
  world.plugins.reload();
  expect(await refusal("plugin.hello.greet")).toMatchObject({
    kind: "unavailable",
    message: "Hello 0.1.0 was made for an older Code Foundry and needs an update (its plugin.json is for protocol 1, and this Code Foundry runs protocol 2)",
  });
});

it("leaves any other name unknown", async () => {
  expect(await refusal("plugin.hello.nothing")).toMatchObject({ kind: "notfound", message: 'unknown command "plugin.hello.nothing"' });
  expect(await refusal("plugin.gone.greet")).toMatchObject({ kind: "notfound" });
  expect(world.plugins.whyAbsent("plugin.hello")).toBe("");
});
