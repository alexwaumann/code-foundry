// @vitest-environment node
import { create } from "@bufbuild/protobuf";
import { expect, it, vi } from "vitest";
import { CallOrigin, UiContextSchema } from "../src/gen/codefoundry/v1/command_pb";
import { HOME } from "./filesystem";
import { World } from "./world";

/** Thread `thread`'s own CLI reads terminal `id`, as /__mock/request calls it. */
async function read(world: World, thread: string, id: string) {
  const ctx = create(UiContextSchema, { activeThreadId: thread, origin: CallOrigin.CLI });
  const out = await world.invoke("data.read", ctx, { resource: "terminal.text", args: JSON.stringify({ terminal: id }), reason: "to see why the release failed" }, false, true);
  if (typeof out === "string") throw new Error(out);
  return out;
}

function userShell(world: World) {
  const t = world.create(["/bin/zsh", "-l"], `${HOME}/Code/code-foundry`, {}, "shell");
  world.print(t.id, "$ make release\r\nbuilding\r\nTOKEN=secret-42\r\nerror: release failed\r\n");
  t.lastCommand = "make release";
  return t;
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

it("asks before a sandboxed thread reads the user's terminal, and a yes gives the text once", async () => {
  const world = new World();
  const t = userShell(world);
  const wakes = sent(world);
  const asked = await read(world, "s-3", t.id);
  expect(asked.message).toMatch(/^This waits for the user's yes \(request rq-[0-9a-f]+\); nothing has been done yet\. .*you are woken with the text if the user allows it\.$/);
  const [r] = world.requests.list("s-3");
  expect(r).toMatchObject({ action: "terminal.text", title: "Let this thread read your terminal?", summary: "Read the terminal zsh in ~/Code/code-foundry", allow: "Allow once", inThread: true });
  expect(r?.note).toMatch(/^It gets the text once: [0-9]+ lines, up to where the terminal is when you allow it\.$/);
  const item = world.logs.itemsOf("s-3").at(-1)?.payload;
  expect(item?.case === "permission" && item.value.app?.terminal).toEqual({ name: "zsh", folder: "~/Code/code-foundry", command: "make release", tail: ["building", "TOKEN=secret-42", "error: release failed"] });

  world.requests.answer(r?.id ?? "", { allow: true, inThread: false, message: "" });
  await vi.waitFor(() => { expect(wakes.length).toBe(1); });
  expect(wakes[0]).toContain(`The user let you read terminal ${t.id} once`);
  expect(wakes[0]).toContain("error: release failed");
  expect(wakes[0]).toContain("That was once: to read it again, ask again.");
  // Once: the next read asks again.
  expect((await read(world, "s-3", t.id)).message).toMatch(/^This waits for the user's yes/);
});

it("lets the thread read that terminal for the rest of the thread, and no other", async () => {
  const world = new World();
  const t = userShell(world), other = userShell(world);
  const wakes = sent(world);
  await read(world, "s-3", t.id);
  world.requests.answer(world.requests.list("s-3")[0]?.id ?? "", { allow: true, inThread: true, message: "" });
  await vi.waitFor(() => { expect(wakes.length).toBe(1); });
  expect(wakes[0]).toContain("for the rest of this thread");
  expect(wakes[0]).toContain("`code-foundry data watch terminal.text`");
  expect(JSON.parse((await read(world, "s-3", t.id)).resultJson)).toMatchObject({ text: expect.stringContaining("TOKEN=secret-42") as unknown });
  expect((await read(world, "s-3", other.id)).message).toMatch(/^This waits for the user's yes/);
  expect((await read(world, "s-1", t.id)).message).toMatch(/^This waits for the user's yes/);
});

it("reads without asking its own command's terminal, and in no sandbox", async () => {
  const world = new World();
  const t = userShell(world);
  const own = world.create(["/bin/sh", "-c", "make test"], `${HOME}/Code/code-foundry`, { kind: "command", thread: "s-3" }, "action");
  world.print(own.id, "ok\r\n");
  expect(JSON.parse((await read(world, "s-3", own.id)).resultJson)).toMatchObject({ text: "ok" });
  world.requests.setSandboxed("s-3", false);
  expect(JSON.parse((await read(world, "s-3", t.id)).resultJson)).toMatchObject({ text: expect.stringContaining("error: release failed") as unknown });
  expect(world.requests.list("s-3")).toEqual([]);
});
