// @vitest-environment node
import { create } from "@bufbuild/protobuf";
import { ConnectError } from "@connectrpc/connect";
import { expect, it } from "vitest";
import { CallOrigin, UiContextSchema } from "../src/gen/codefoundry/v1/command_pb";
import { DictationEndReason } from "../src/gen/codefoundry/v1/dictation_pb";
import { PageCallFailureSchema } from "../src/gen/codefoundry/v1/plugin_pb";
import type { ReadTypes } from "../src/pagelib/operations";
import { EMBER_THREAD } from "./ember";
import { MockFiles } from "./files";
import { HOME, setMockFiles } from "./filesystem";
import { pageResource, watchPageResource, type PageCaller } from "./pageResources";
import { World } from "./world";

const page: PageCaller = { path: "", view: "", check: () => {} };
const root = `${HOME}/src/code-foundry`;

function fixture() {
  const world = new World();
  world.files = new MockFiles(() => undefined);
  world.ember.reset();
  const read = async <N extends keyof ReadTypes>(resource: N, args: object = {}, signal = new AbortController().signal) =>
    JSON.parse(await pageResource(world, page, { resource, argsJson: JSON.stringify(args) }, signal)) as ReadTypes[N][1];
  const failure = (resource: keyof ReadTypes, args: object = {}) => read(resource, args).then(
    () => { throw new Error("it was read"); },
    (err: unknown) => {
      const e = ConnectError.from(err);
      return [e.findDetails(PageCallFailureSchema)[0]?.code, e.rawMessage];
    });
  return { world, read, failure };
}

/** The values of a watch from its first on, one for each call. */
function watch<N extends keyof ReadTypes>(world: World, resource: N, args: object = {}) {
  const stop = new AbortController();
  const it = watchPageResource(world, page, { resource, argsJson: JSON.stringify(args) }, stop.signal);
  const next = async () => {
    const { value } = await it.next();
    return value?.dataJson && !value.error ? JSON.parse(value.dataJson) as ReadTypes[N][1] : value as unknown as { code: string };
  };
  return { next, stop: () => { stop.abort(); } };
}

it("reads Ember's board with why a task is open", async () => {
  const { world, read, failure } = fixture();
  // Every task there is, and by itself only what is open or closed today.
  const all = await read("ember.task.list", { all: true, limit: 200 });
  expect(all.items.map((t) => t.id).sort()).toEqual(world.ember.list().map((t) => t.id).sort());
  expect(all).toMatchObject({ more: false, total: all.items.length });
  const none = await read("ember.task.list", { from: "2000-01-01", to: "2000-01-01" });
  expect(none.items.filter((t) => !t.parentId).every((t) => t.state !== "done" && t.state !== "cancelled")).toBe(true);
  expect(await failure("ember.task.list", { to: "soon" })).toEqual(["invalid", "to: use a local date (YYYY-MM-DD)"]);
  expect(await failure("ember.task.list", { all: true, from: "2000-01-01" })).toEqual(["invalid", "all: every day already; leave out from and to"]);
  for (const t of all.items) expect((await read("ember.task.list", { task: [t.id] })).items).toEqual([t]);
  expect(await failure("ember.task.list", { task: ["t-none"] })).toEqual(["not-found", 'Ember has no task with the id "t-none"']);
  expect((await read("ember.memory.list")).items).toHaveLength(world.ember.memory.length);
  expect(await failure("ember.request.messages", { from: "soon" })).toEqual(["invalid", "from: use a local date (YYYY-MM-DD)"]);
  expect(await failure("ember.recall", { around: "i", query: "x" })).toEqual(["invalid", "around is in place of a search: give nothing else with it"]);
  const first = await read("ember.recall", { limit: 1 });
  expect(first.items).toHaveLength(1);
  expect(first).toMatchObject({ more: true, next: expect.any(String) as string });
  // The next page goes on after the first one's last record.
  const next = await read("ember.recall", { limit: 1, after: first.next });
  expect(next.items).toHaveLength(1);
  expect(next.items[0]).not.toEqual(first.items[0]);
  expect(await failure("ember.recall", { after: "x" })).toEqual(["invalid", "after is not a next that a recall gave"]);
  expect(await failure("ember.request.messages", { after: "i-none" })).toEqual(["changed", "that message is not in the chat now: start again without after"]);
});

it("gives Ember's thread and the user what another thread does not get", async () => {
  const { world } = fixture();
  world.settings.update({ "ember.enabled": "true" });
  const other = [...world.threads.keys()].find((id) => id !== EMBER_THREAD) ?? "";
  const read = (resource: string, thread: string) => Promise.resolve().then(async () => world.invoke(resource, create(UiContextSchema, { origin: CallOrigin.CLI, activeThreadId: thread }), {}, false, true))
    .then(() => "read", (err: unknown) => ConnectError.from(err).rawMessage);
  const asked = ["ember.task.list", "ember.memory.list", "ember.archive.list"];
  const who = async (thread: string) => Promise.all(asked.map((r) => read(r, thread)));
  expect(await who("")).toEqual(["read", "read", "read"]);
  expect(await who(EMBER_THREAD)).toEqual(["read", "read", "ember.archive.list is the user's alone: only they run it, in the app or in a terminal of theirs"]);
  expect((await who(other))[1]).toBe("ember.memory.list is Ember's own: only Ember and the user run it; send Ember a message instead");
});

it("watches the board, the searches and dictation", async () => {
  const { world } = fixture();
  const board = watch(world, "ember.task.list");
  expect(await board.next()).toHaveProperty("items");
  const id = world.ember.addTask({ title: "Try the board", detail: "", state: 1, parentId: "", threadId: "" });
  expect((await board.next() as ReadTypes["ember.task.list"][1]).items.map((t) => t.id)).toContain(id);
  board.stop();

  const memory = watch(world, "ember.memory.list");
  expect(await memory.next()).toHaveProperty("items");
  world.ember.remember("Likes tea");
  expect(((await memory.next()) as ReadTypes["ember.memory.list"][1]).items.map((e) => e.text)).toContain("Likes tea");
  memory.stop();

  const entry = world.searches.recordFind("resize", 3);
  const search = watch(world, "search.list", { search: entry.id });
  expect(await search.next()).toMatchObject({ items: [{ mode: "find", findHits: 3, hits: [] }] });
  world.searches.forget(entry.id ?? "");
  expect(await search.next()).toMatchObject({ code: "not-found" });
  search.stop();

  const dictation = watch(world, "dictation.status");
  expect(await dictation.next()).not.toHaveProperty("session");
  world.dictation.control(new URLSearchParams({ state: "listening" }));
  // That the user dictates, and nothing of what they say or where.
  expect(await dictation.next()).toEqual({
    enabled: true, state: "listening", micDenied: false, model: { name: expect.any(String) as string, size: expect.any(Number) as number, downloaded: true },
    session: { id: expect.any(String) as string, startedAt: expect.any(String) as string, stopping: false },
  });
  world.dictation.endSession(DictationEndReason.SILENCE);
  expect(await dictation.next()).not.toHaveProperty("session");
  dictation.stop();
});

it("finds files but those that a page may not read", async () => {
  const { world, read, failure } = fixture();
  setMockFiles("repo-cf", ["src/resize.ts", "docs/resize.md"]);
  const checkouts = [root];
  const contents = new TextEncoder().encode("// resize\n");
  world.files?.writeFile({ baseDir: root, path: "src/resize.ts", contents, modifiedAt: 0n, size: 0n, force: false, create: true });
  expect((await read("file.match", { checkouts, query: "resize", filesOnly: true })).items.map((m) => m.path).sort()).toEqual(["docs/resize.md", "src/resize.ts"]);
  const one = await read("file.search", { checkouts, query: "resize", limit: 1 });
  expect(one).toMatchObject({ more: true, caseSensitive: false, items: [{ path: "docs/resize.md", lines: { items: [{ line: 1 }], more: false, total: 1 } }] });
  const resize = { projectId: "repo-cf", checkout: root, path: "src/resize.ts", ignored: false };
  expect(await read("file.infer", { checkouts, path: "resize.ts" })).toEqual({ items: [resize], more: false, rows: [] });
  // A text's paths in one call: a row each, of two files at most.
  expect(await read("file.infer", { checkouts, paths: ["resize.ts", "gone.ts"] })).toEqual({ items: [], more: false, rows: [{ path: "resize.ts", items: [resize] }, { path: "gone.ts", items: [] }] });
  expect((await failure("file.infer", { checkouts, paths: ["a.ts"], path: "b.ts" }))[1]).toBe("paths is in place of path and after");
  expect((await read("file.viewable", { paths: [`${root}/src/resize.ts`, `${root}/gone.ts`] })).items).toEqual([
    { path: `${root}/src/resize.ts`, viewable: true, missing: false },
    { path: `${root}/gone.ts`, viewable: false, missing: true },
  ]);
  expect((await read("skill.list", { worktree: checkouts, user: true })).folders.map((s) => s.checkout)).toContain(root);
  expect(await read("file.ignored", { project: "repo-cf", text: "*.local" })).toHaveProperty("items");

  // The home folder is a project of its own here, with a key in it.
  const cf = world.projects.get("repo-cf");
  if (!cf) throw new Error("no project");
  world.projects.set("home", { ...cf, id: "home", path: HOME, worktrees: cf.worktrees.slice(0, 1).map((w) => ({ ...w, path: HOME })) });
  setMockFiles("home", [".ssh/id_resize", "notes/resize.md"]);
  const home = { checkouts: [HOME], query: "resize" };
  expect((await read("file.match", { ...home, filesOnly: true })).items.map((m) => m.path)).toEqual(["notes/resize.md"]);
  expect((await read("file.search", home)).items.map((f) => f.path)).toEqual(["notes/resize.md"]);
  expect((await failure("file.directories", { prefix: "~/.ssh/" }))[0]).toBe("invalid");
  // The window sees that a key is missing; a page, nothing of it.
  const key = { paths: [`${HOME}/.ssh/id_resize`] };
  expect((await read("file.viewable", key)).items).toEqual([{ path: `${HOME}/.ssh/id_resize`, viewable: false, missing: true }]);
  const asPage = JSON.parse(await pageResource(world, { ...page, path: `${HOME}/notes/p.html` }, { resource: "file.viewable", argsJson: JSON.stringify(key) }, new AbortController().signal)) as ReadTypes["file.viewable"][1];
  expect(asPage.items).toEqual([{ path: `${HOME}/.ssh/id_resize`, viewable: false, missing: false }]);
  expect((await read("file.directories", { prefix: "~/" })).items.length).toBeGreaterThan(0);
  expect(await failure("file.match", { checkouts: ["/nowhere"] })).toEqual(["not-found", "no project has a checkout at /nowhere"]);
  expect((await failure("file.infer", { checkouts, path: "../x" }))[1]).toBe("path is not the plain relative path of a file");
});

it("reads the user's preferences", async () => {
  const { read } = fixture();
  const { items, injected } = await read("memory.list");
  expect(items.filter((e) => e.injected)).toHaveLength(injected);
});
