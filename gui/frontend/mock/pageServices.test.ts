// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { GitOpKind } from "../src/gen/codefoundry/v1/gitops_pb";
import type { ReadTypes } from "../src/pagelib/operations";
import { pageResource, watchPageResource } from "./pageResources";
import { World } from "./world";

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

const caller = { path: "", view: "", check: () => {} };

/** A world, its reads, and what a watch was told since the last time. */
function page() {
  const world = new World();
  const signal = new AbortController().signal;
  const read = async <K extends keyof ReadTypes>(resource: K, args: ReadTypes[K][0]) =>
    JSON.parse(await pageResource(world, caller, { resource, argsJson: JSON.stringify(args) }, signal)) as ReadTypes[K][1];
  const watch = async <K extends keyof ReadTypes>(resource: K, args: ReadTypes[K][0]) => {
    let told: (ReadTypes[K][1] | string)[] = [];
    void (async () => {
      for await (const u of watchPageResource(world, caller, { resource, argsJson: JSON.stringify(args) }, signal)) {
        told.push(u.code ?? (JSON.parse(u.dataJson ?? "") as ReadTypes[K][1]));
      }
    })();
    const since = async (ms = 200) => {
      await vi.advanceTimersByTimeAsync(ms);
      const out = told;
      told = [];
      return out;
    };
    return { since, first: (await since(0))[0] };
  };
  return { world, read, watch };
}

it("follows a project's actions and a run's output", async () => {
  const { world, read, watch } = page();
  const list = await watch("action.list", { project: "repo-cf" });
  expect(list.first).toMatchObject({ items: [{ name: "Dev", icon: "play", inTerminal: true }, { name: "Test" }, {}, {}, { onWorktreeCreate: true }, {}] });
  expect(await read("action.last", { project: "repo-cf" })).toMatchObject({ source: "first", action: { name: "Dev" } });

  const added = world.actions.create({ projectId: "repo-cf", name: "Count", command: "echo one; sleep 1; echo two; exit 3", icon: 0, inTerminal: false, onWorktreeCreate: false });
  const worktree = world.projects.get("repo-cf")?.worktrees[0]?.path ?? "";
  const started = world.actions.run({ action: added.id ?? "", threadId: "", worktreePath: worktree, projectId: "", mode: 0 });
  const id = started.id ?? "";
  expect((await list.since()).at(-1)).toMatchObject({ items: [{}, {}, {}, {}, {}, {}, { name: "Count", lastRun: { runId: id, mode: "background", trigger: "user" } }] });
  expect(await read("action.last", { project: "repo-cf" })).toMatchObject({ source: "project", action: { name: "Count" }, lastRun: { runId: id } });
  const output = await watch("action.run.output", { id }), run = await watch("action.run.get", { id });
  expect(output.first).toEqual({ text: "one\n", start: 0, end: 4 });
  expect(run.first).toMatchObject({ state: "running", worktreePath: worktree, ports: [] });
  expect(await output.since(1500)).toEqual([{ text: "one\ntwo\n", start: 0, end: 8 }]);
  expect(await run.since(0)).toMatchObject([{ state: "failed", exitCode: 3 }]);
  expect(await read("action.run.output", { id, limit: 5 })).toEqual({ text: "two\n", start: 4, end: 8, before: 4 });
});

it("follows a terminal and what it shows, without the commands that ran in it", async () => {
  const { world, read, watch } = page();
  const { id } = world.create(["/bin/zsh", "-l"], "/w", { kind: "shell", thread: "t", slot: "quick" }, "action", { cols: 10, rows: 2 });
  const text = await watch("terminal.text", { id }), one = await watch("terminal.get", { id });
  expect(text.first).toEqual({ text: "", start: 0, end: 2, total: 2 });
  expect(one.first).toMatchObject({ kind: "shell", threadId: "t", quick: true, busy: false, state: "running", labels: [{ name: "kind" }, { name: "slot" }, { name: "thread" }] });
  for (const line of ["\x1b[32mone\x1b[0m\r\n", "0123456789abc\r\n", "end"]) world.print(id, line);
  expect(await text.since()).toEqual([{ text: "abc\nend", start: 2, end: 4, before: 2, total: 4 }]);
  expect(await read("terminal.text", { id, rows: 9, unwrap: true })).toEqual({ text: "one\n0123456789abc\nend", start: 0, end: 4, total: 4 });
  expect(await read("terminal.text", { id, before: 2 })).toMatchObject({ text: "one\n0123456789", start: 0, end: 2 });
  const t = world.term(id);
  t.foreground = "login --password s3cret";
  world.resize(id, 20, 2);
  const busy = await one.since();
  expect(busy).toMatchObject([{ busy: true, cols: 20 }]);
  expect(JSON.stringify(busy)).not.toContain("s3cret");
});

it("follows the Git operations in a checkout and keeps the last one that ended there", async () => {
  const { world, watch } = page();
  const path = world.projects.get("repo-cf")?.path ?? "";
  const list = await watch("worktree.list", { worktree: path });
  const operations = (told: ReadTypes["worktree.list"][1] | string | undefined) => (typeof told === "object" ? told.items[0]?.operations : undefined);
  const submit = (kind: GitOpKind) => world.gitops.submit(kind, "It", { path, projectId: "repo-cf", branch: "b" }, () => ({ summary: "fine", output: "$ git\n" }), () => ({ summary: "no remote", output: "! no remote\n" }));
  world.gitops.failNext.add(GitOpKind.PUSH);
  void submit(GitOpKind.FETCH);
  void submit(GitOpKind.PUSH);
  void submit(GitOpKind.REVEAL);
  expect(operations((await list.since()).at(-1))).toMatchObject([{ kind: "fetch", state: "running" }, { kind: "push", state: "queued" }]);
  const ended = operations((await list.since(3000)).at(-1));
  expect(ended).toMatchObject([{ kind: "push", state: "failed", summary: "no remote", output: { text: "! no remote\n", truncated: false } }]);
  expect(ended).toHaveLength(1);
});
