// @vitest-environment node
import { create } from "@bufbuild/protobuf";
import { expect, it, vi } from "vitest";
import { CallOrigin, UiContextSchema } from "../src/gen/codefoundry/v1/command_pb";
import { PermissionMode } from "../src/gen/codefoundry/v1/thread_lifecycle_pb";
import { MockFiles } from "./files";
import { HOME } from "./filesystem";
import { tildePath } from "./requests";
import { ConfirmNeeded, World } from "./world";

/** Thread `thread`'s own CLI calls `name`, with its --yes when yes. */
async function call(world: World, thread: string, name: string, args: Record<string, string>, yes = false) {
  const ctx = create(UiContextSchema, { activeThreadId: thread, origin: CallOrigin.CLI });
  const out = await world.invoke(name, ctx, { ...args, reason: "the work is done" }, yes ? "yes" : false, true);
  return typeof out === "string" ? { message: out } : out;
}

/** Waits for the request's yes to be carried out: the thread is woken with how it went. */
async function allow(world: World, thread: string) {
  const [r] = world.requests.list(thread);
  const woken = vi.spyOn(world.logs, "send");
  world.requests.answer(r?.id ?? "", { allow: true, inThread: false, message: "" });
  await vi.waitFor(() => { expect(woken).toHaveBeenCalled(); });
  return woken.mock.calls[0]?.[1] ?? "";
}

it("asks before a thread removes a thread that it did not start, sandboxed or not, and its --yes does not answer", async () => {
  const world = new World();
  world.requests.setSandboxed("s-4", false);
  expect((await call(world, "s-4", "thread.remove", { thread: "s-3" }, true)).message).toMatch(/^This waits for the user's yes \(request rq-/);
  expect(world.threads.has("s-3")).toBe(true);
  const [r] = world.requests.list("s-4");
  expect(r).toMatchObject({ title: "Remove “Fix resize race”?", summary: "Remove “Fix resize race”", allow: "Remove thread", danger: true, inThread: false, call: { command: "thread.remove", args: { thread: "s-3" } } });
  expect(r?.note).toBe("Its conversation and terminals are deleted. This cannot be undone.");
  expect(await allow(world, "s-4")).toContain("it is done");
  expect(world.threads.has("s-3")).toBe(false);
});

it("says that a thread holding a request of the app's own needs the user for it, until it is answered (Thread.Needs)", async () => {
  const world = new World();
  world.requests.setSandboxed("s-4", false);
  const needs = () => { const m = world.threadMsg(world.thread("s-4")); return { needs: m.needs, needsAnswer: m.needsAnswer }; };
  const before = needs();
  await call(world, "s-4", "thread.remove", { thread: "s-3" }, true);
  expect(needs()).toEqual({ needs: "request", needsAnswer: true });
  await allow(world, "s-4");
  expect(needs()).toEqual(before);
});

it("puts a restart's question again when a file has unsaved text by the yes that it did not name, and the answer says so", async () => {
  const world = new World();
  world.files = new MockFiles(() => undefined);
  world.files.unsaved.edit(`${HOME}/src/a.go`, `${HOME}/src/a.go`, "x", "");
  expect((await call(world, "s-4", "app.restart", {})).message).toMatch(/^This waits for the user's yes/);
  const [r] = world.requests.list("s-4");
  world.files.unsaved.edit(`${HOME}/src/b.go`, `${HOME}/src/b.go`, "x", "");
  const answer = (decision: string) => world.invoke("request.answer", undefined, { id: r?.id ?? "", decision }) as Promise<{ message: string }>;
  expect((await answer("allow")).message).toMatch(new RegExp(`^not done: what ${r?.id ?? ""} asks about has changed since you were asked, so it asks again: .*~/src/b\\.go`));
  expect(world.requests.list("s-4")).toMatchObject([{ id: r?.id, state: "pending" }]);
  expect((await answer("allow")).message).toMatch(/is woken with the result$/);
});

it("asks nothing more than the user's own question when a thread removes what it started", async () => {
  const world = new World();
  const worker = world.threads.get("s-5"), sub = world.threads.get("s-7");
  if (!worker || !sub) throw new Error("no threads");
  worker.createdBy = "s-4";
  sub.createdBy = "s-5";
  expect((await call(world, "s-4", "thread.remove", { thread: "s-7,s-5" }, true)).message).toContain("removed");
  expect(world.requests.list("s-4")).toEqual([]);
  expect(world.threads.has("s-5") || world.threads.has("s-7")).toBe(false);
});

it("asks a page with the command's own question, which only the user's yes answers", async () => {
  const world = new World();
  const page = create(UiContextSchema, { activeThreadId: "s-3", origin: CallOrigin.PAGE });
  world.requests.setSandboxed("s-3", false);
  const err = await Promise.resolve().then(async () => world.invoke("daemon.stop", page, {}, "yes", true)).catch((e: unknown) => e);
  expect(err).toBeInstanceOf(ConfirmNeeded);
  expect((err as ConfirmNeeded).message).toMatch(/Stop the daemon( anyway)?\?/);
  expect((await world.invoke("daemon.stop", page, {}, true, true) as { message: string }).message).toMatch(/^stopping the daemon/);
});

it("holds a sandboxed thread's change of a setting that names a program whole, and a yes changes all of it", async () => {
  const world = new World();
  expect((await call(world, "s-3", "settings.set", { key: "gitops.editor_command\nappearance.theme", value: "code -w\ndark" })).message).toMatch(/^This waits/);
  expect(world.settings.values()["gitops.editor_command"]).toBe("");
  const [r] = world.requests.list("s-3");
  expect(r).toMatchObject({ title: "Change these settings?", summary: "Set gitops.editor_command and 1 more", command: "", text: "gitops.editor_command = code -w\nappearance.theme = dark", allow: "Change settings",
    note: "Editor command: Open in Editor runs it, outside the sandbox." });
  await allow(world, "s-3");
  expect(world.settings.values()).toMatchObject({ "gitops.editor_command": "code -w", "appearance.theme": "dark" });

  // Out of a sandbox, and for a setting that names no program, nothing is asked.
  world.requests.setSandboxed("s-4", false);
  expect((await call(world, "s-4", "settings.set", { key: "gitops.editor_command", value: "zed --wait" })).message).toContain("zed --wait");
  expect((await call(world, "s-3", "settings.set", { key: "appearance.theme", value: "light" })).message).toContain("appearance.theme");
  expect(world.requests.list("s-3")).toEqual([]);
});

it("asks before a sandboxed thread starts a thread in a looser mode than its own", async () => {
  const world = new World();
  const t = world.threads.get("s-3");
  if (!t) throw new Error("no thread");
  t.permissionMode = PermissionMode.SUPERVISED;
  const before = world.threads.size;
  expect((await call(world, "s-3", "thread.new", { prompt: "go on" })).message).toMatch(/^This waits/);
  expect(world.threads.size).toBe(before);
  const [r] = world.requests.list("s-3");
  // The card shows what the thread would be told, and where it runs.
  expect(r).toMatchObject({ title: "Start a thread in Auto?", allow: "Start thread", text: "go on", call: { command: "thread.new", args: { prompt: "go on", permission: "auto" } },
    note: `This thread is in Supervised, which asks before edits and commands. In Auto, Claude decides what runs and what asks. It runs where this thread runs, in ${tildePath(t.worktreePath)}.` });
  await allow(world, "s-3");
  expect(world.threads.size).toBe(before + 1);
  // The same mode asks nothing.
  expect((await call(world, "s-3", "thread.new", { prompt: "go on", permission: "supervised" })).message).not.toMatch(/^This waits/);
});

it("names on a new thread's card each place that the call gives, the creator, the base, and a name's hidden characters", async () => {
  /** A world in which the thread s-3 is Supervised. */
  function supervised() {
    const world = new World();
    const t = world.threads.get("s-3");
    if (!t) throw new Error("no thread");
    t.permissionMode = PermissionMode.SUPERVISED;
    return world;
  }
  /** The note of the card that thread.new from s-3 waits on. */
  async function note(args: Record<string, string>, world = supervised()) {
    expect((await call(world, "s-3", "thread.new", { prompt: "go on", ...args })).message).toMatch(/^This waits/);
    return (world.requests.list("s-3")[0]?.note ?? "").replace(/^.*In Auto, Claude decides what runs and what asks\. /, "");
  }
  expect(await note({ worktree: "/Users/dev/w/shop", workspace: "shop" })).toBe("It runs in ~/w/shop, in the workspace shop, with its projects and instructions.");
  expect(await note({ project: "repo-cf", workspace: "shop" })).toBe("It runs in code-foundry, in the workspace shop, with its projects and instructions.");
  expect(await note({ like: "s-1", project: "repo-gp" })).toBe("It runs in ghostty-playground, like the thread Refactor sidebar tree (in ~/src/code-foundry, with its projects).");
  expect(await note({ worktree: "/Users/dev/w2", projects: "repo-cf,repo-gp" })).toBe("It runs in ~/w2, with the projects code-foundry and ghostty-playground.");
  expect(await note({ worktree: "/Users/dev/w2", "new-worktree": "true", "base-from-origin": "yes" })).toBe("It runs in ~/w2, in a new worktree on a new branch from origin's copy of the default branch, fetched first.");
  expect(await note({ worktree: "/Users/dev/w2", "new-worktree": "true", base: "dev", "base-from-origin": "no" })).toBe("It runs in ~/w2, in a new worktree on a new branch from dev as it is here, not fetched.");
  expect(await note({ worktree: "/Users/dev/w2", "created-by": "s-1", notify: "true" }))
    .toBe("It runs in ~/w2. It is noted as created by the thread Refactor sidebar tree, and goes under it. It wakes the thread Refactor sidebar tree when it settles.");
  // What the call gives is refused with a character that the user would not see; what the card looks up has it written out.
  await expect(call(supervised(), "s-3", "thread.new", { prompt: "go on", worktree: "/Users/dev/a\u202eb" })).rejects.toThrow(/would not see \(U\+202E\)/);
  const world = supervised();
  const like = world.threads.get("s-1");
  if (!like) throw new Error("no thread");
  like.name = "try\u202eyrt";
  expect(await note({ like: "s-1" }, world)).toBe("It runs where the thread try<U+202E>yrt runs, in ~/src/code-foundry with its projects.");
});
