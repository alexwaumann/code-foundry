// @vitest-environment node
import { create } from "@bufbuild/protobuf";
import { expect, it } from "vitest";
import { CallOrigin, UiContextSchema } from "../src/gen/codefoundry/v1/command_pb";
import { MockFiles } from "./files";
import { PAGES_ROOT } from "./pages";
import { ConfirmNeeded, World } from "./world";

const ctx = create(UiContextSchema, { origin: CallOrigin.UNSPECIFIED });

/** What thread.remove asks before it removes the threads. */
async function asked(world: World, args: Record<string, string>): Promise<string> {
  try {
    await world.invoke("thread.remove", ctx, args, false, true);
  } catch (err) {
    if (err instanceof ConfirmNeeded) return err.message;
    throw err;
  }
  throw new Error("thread.remove asked nothing");
}

// internal/command TestThreadRemovePages.
it("names the pages that go with a removed thread, only when there are some", async () => {
  const world = new World();
  const files = (world.files = new MockFiles(() => undefined));
  const [a = "", b = ""] = [...world.threads.values()].filter((t) => world.archiveCascade(t.id).length === 0).map((t) => t.id);
  expect(await asked(world, { thread: a })).not.toContain("page");
  files.write(`${PAGES_ROOT}/${a}/data.json`, "{}");
  expect(await asked(world, { thread: a })).not.toContain("page");
  files.write(`${PAGES_ROOT}/${a}/notes.html`, "x");
  expect(await asked(world, { thread: a })).toContain(" The page notes.html is deleted too, with anything saved in it.");
  files.write(`${PAGES_ROOT}/${b}/sub/todo.HTM`, "x");
  expect(await asked(world, { thread: `${a},${b}` })).toContain(" 2 pages are deleted too, with anything saved in them: notes.html, todo.HTM.");
});
