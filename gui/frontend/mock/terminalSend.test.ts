// @vitest-environment node
import { create } from "@bufbuild/protobuf";
import { expect, it } from "vitest";
import { CallOrigin, UiContextSchema } from "../src/gen/codefoundry/v1/command_pb";
import { HOME } from "./filesystem";
import type { InvokeOut } from "./gitops";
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

// asks_terminal.go: a command's card says that the thread can type into its terminal, and the card
// for keys names what gets them, under the title its program set.
it("says on the cards what a thread can type into, and what gets what it types", async () => {
  const world = new World();
  world.requests.setSandboxed("s-4", true);
  const thread = create(UiContextSchema, { activeThreadId: "s-4", origin: CallOrigin.CLI });
  await world.invoke("terminal.new", thread, { run: "npm init", reason: "to set it up" }, false, true);
  expect(world.requests.list("s-4")[0]?.note).toContain(", in a terminal of its own, which the thread can type into.");
  const t = world.create(["/bin/zsh", "-l"], `${HOME}/Code/code-foundry`, {}, "shell");
  Object.assign(t, { title: "\u202enotes", foreground: "vim notes.md" });
  await world.invoke("terminal.send", thread, { terminal: t.id, keys: "escape", reason: "to leave insert mode" }, false, true);
  expect(world.requests.list("s-4").at(-1)?.note).toBe("It goes to the terminal \u201c<U+202E>notes\u201d in ~/Code/code-foundry, where vim notes.md runs. What is typed there can run a command, outside the sandbox. The thread does not get its output.");
});

// commands_terminal.go workspaceShellOwner: a shell in a workspace's folder belongs to the thread
// that asks, else to the main checkout of the workspace's first registered project.
it("starts a shell in a workspace's folder, owned by a checkout or the thread", async () => {
  const world = new World();
  const w = world.addWorkspace("login", ["repo-gp", "repo-cf"]);
  const dir = world.workspaceDirOf(w);
  const shell = async (ctx: ReturnType<typeof create<typeof UiContextSchema>>, args: Record<string, string>) => {
    const out = (await world.invoke("terminal.new", ctx, args, false, true)) as InvokeOut;
    const id = (JSON.parse(out.resultJson) as { id: string }).id;
    const t = world.terms.get(id);
    return { cwd: t?.cwd, project: t?.labels.project, worktree: t?.labels.worktree, thread: t?.labels.thread };
  };
  const first = [...w.members][0] ?? "";
  expect(await shell(cli, { workspace: "Login" })).toEqual({ cwd: dir, project: first, worktree: world.mainPathOf(first), thread: undefined });
  const s = world.thread("s-1");
  expect(await shell(create(UiContextSchema, { activeThreadId: s.id, origin: CallOrigin.CLI }), { workspace: w.id })).toMatchObject({ cwd: dir, project: s.projectId, thread: s.id });
  for (const other of [{ cwd: HOME }, { "no-thread": "true" }] as Record<string, string>[]) {
    await expect(world.invoke("terminal.new", cli, { workspace: w.id, ...other }, false, true)).rejects.toMatchObject({ kind: "invalid" });
  }
  await expect(world.invoke("terminal.new", cli, { workspace: "none" }, false, true)).rejects.toThrow("workspace none not found");
});
