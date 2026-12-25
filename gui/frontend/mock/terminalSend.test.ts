// @vitest-environment node
import { create } from "@bufbuild/protobuf";
import { expect, it } from "vitest";
import { CallOrigin, UiContextSchema } from "../src/gen/codefoundry/v1/command_pb";
import { HOME } from "./filesystem";
import { World } from "./world";

const cli = create(UiContextSchema, { origin: CallOrigin.CLI });

// terminal.send --text and --keys (terminal_keys.go): typed into any terminal that runs, as the
// keyboard sends it.
it("types text and keys into a terminal, and refuses what it cannot type", async () => {
  const world = new World();
  const t = world.create(["vim"], `${HOME}/Code/code-foundry`, {}, "shell");
  await world.invoke("terminal.send", cli, { terminal: t.id, text: "ix\r\ny" }, false, true);
  await world.invoke("terminal.send", cli, { terminal: t.id, keys: "Escape ctrl-c up enter" }, false, true);
  expect(world.writes.filter((w) => w.id === t.id).map((w) => w.data)).toEqual(["ix\ry", "\x1b\x03\x1b[A\r"]);
  await expect(world.invoke("terminal.send", cli, { terminal: t.id, keys: "f13" }, false, true)).rejects.toMatchObject({ kind: "invalid" });
  await expect(world.invoke("terminal.send", cli, { terminal: t.id, text: "a", run: "ls" }, false, true)).rejects.toMatchObject({ kind: "invalid" });
  await expect(world.invoke("terminal.send", cli, { terminal: t.id, text: "\x1b[2K" }, false, true)).rejects.toMatchObject({ kind: "invalid" });
});

// pageop.MaxTerminalChars: a read gives the newest rows that 4,000 characters hold.
it("reads 4,000 characters of a terminal at most", async () => {
  const world = new World();
  const t = world.create(["/bin/zsh", "-l"], `${HOME}/Code/code-foundry`, {}, "shell", { cols: 100, rows: 2 });
  world.print(t.id, `${`${"y".repeat(99)}\r\n`.repeat(100)}end`);
  const rows = await world.operationResult("terminal.text", { terminal: t.id, rows: 100 }) as { text: string; start: number; end: number; before?: number };
  expect(Array.from(rows.text).length).toBeLessThanOrEqual(4000);
  expect(rows.text.endsWith("end")).toBe(true);
  expect(rows.before).toBe(rows.start);
  expect(rows.end - rows.start).toBeGreaterThan(30);
});

// file.open-in's titles follow the context, as the daemon's DynamicTitle does.
it("names the workspace's folder where a workspace is active without a worktree", () => {
  const world = new World();
  const titles = (ctx: ReturnType<typeof create<typeof UiContextSchema>>) => {
    const c = world.listCommands(ctx, true).find((x) => x.name === "file.open-in");
    return [c?.title, c?.rows.find((r) => r.call === "file.open-in --app com.apple.finder")?.title];
  };
  expect(titles(create(UiContextSchema, { activeView: "thread", activeWorkspaceId: "w-1" }))).toEqual(["Open Workspace in Editor", "Open Workspace in Finder"]);
  expect(titles(create(UiContextSchema, { activeView: "thread", activeWorkspaceId: "w-1", activeWorktreePath: "/wt" }))).toEqual(["Open Worktree in Editor", "Open Worktree in Finder"]);
});
