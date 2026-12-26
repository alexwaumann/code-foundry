// @vitest-environment node
import { create } from "@bufbuild/protobuf";
import { Code, type ConnectError, type HandlerContext } from "@connectrpc/connect";
import { expect, it, vi } from "vitest";
import { CallOrigin } from "../src/gen/codefoundry/v1/command_pb";
import { EventSource } from "../src/gen/codefoundry/v1/events_pb";
import { ApproveArtifactActionRequestSchema, InvokeArtifactActionRequestSchema } from "../src/gen/codefoundry/v1/page_pb";
import { GitOpState } from "../src/gen/codefoundry/v1/gitops_pb";
import { PageCallFailureSchema } from "../src/gen/codefoundry/v1/plugin_pb";
import { pageOperations } from "../src/api/pageOperations";
import { artifactActionHandlers, isOwnTab, ownRuns, pluginPageActions } from "./artifactActions";
import { launches } from "./artifactApps";
import { navigations } from "./artifactNavigation";
import { CommandError } from "./errors";
import { EventHub } from "./eventHub";
import { MockFiles } from "./files";
import { HOME } from "./filesystem";
import { daemonCommand } from "./gen";
import { MockPages } from "./pages";
import { ConfirmNeeded, type World } from "./world";

function fixture() {
  const pages = new MockPages(), events = new EventHub();
  const bytes = new TextEncoder().encode("<!-- cf:artifact v1 -->");
  pages.world = {
    bytesAt: () => bytes, resolve: path => path, kindAt: () => "file",
    threadExists: () => false, shownBy: () => [],
  };
  const path = HOME + "/dashboard.html", artifactId = "board";
  let { documentId } = pages.script(path, { artifact: artifactId });
  const invoke = vi.fn((name: string, _ctx: unknown, _args: unknown, yes: boolean | "yes") => {
    if (name === "pr.revert" && !yes) throw new ConfirmNeeded(name, "Revert", "Revert?", "Revert", {}, "", { digest: "bound" });
    return { message: "private", resultJson: '{"number":8,"body":"private"}' };
  });
  const apply = vi.fn(() => ({ result: { existing: true, thread: "private" } }));
  const files = new MockFiles(() => undefined);
  files.writeFile({ path: HOME + "/notes/a.go", baseDir: "", contents: bytes, modifiedAt: 0n, size: 0n, force: true, create: false });
  const projects = new Map([["p-1", { id: "p-1", name: "notes", path: HOME + "/notes", worktrees: [{ path: HOME + "/notes", branch: "main" }] }]]);
  const submit = vi.fn((_kind: number, title: string) => Promise.resolve({ state: GitOpState.SUCCEEDED, title, summary: "" }));
  const settings = { value: () => "code" };
  // A rooted workspace, and one whose folder is the app's own.
  const workspaces = new Map([["w-1", { id: "w-1", name: "Login", rootPath: HOME + "/notes" }], ["w-2", { id: "w-2", name: "Docs", rootPath: "" }]]);
  const managedDirOf = (w: { id: string }) => `${HOME}/.code-foundry/workspaces/${w.id}`;
  const workspaceDirOf = (w: { id: string; rootPath: string }) => w.rootPath || managedDirOf(w);
  const world = { pages, events, invoke, layout: { apply }, files, projects, projectMsg: (p: object) => p, gitops: { submit, failNext: new Set() }, settings, workspaces, workspaceDirOf, managedDirOf } as unknown as World;
  const api = artifactActionHandlers(world);
  function decide(trusted: boolean) {
    // Trusting again is another document: the one refused does not come back.
    ({ documentId } = pages.script(path, { trusted: String(trusted) }));
    events.publish({ source: EventSource.PAGE, event: { event: { case: "page", value: { paths: [path] } } } });
  }
  const ctx = { signal: new AbortController().signal } as HandlerContext;
  function run(command = "pr.revert", args: object = { repo: "org/repo", number: 7 }, yes = false) {
    const req = create(InvokeArtifactActionRequestSchema, { path, artifactId, documentId, command, argsJson: JSON.stringify(args), yes });
    return api.invokeArtifactAction(req, ctx)[Symbol.asyncIterator]();
  }
  async function approve(confirmationId: string) {
    return await api.approveArtifactAction(create(ApproveArtifactActionRequestSchema, { documentId, confirmationId }), ctx);
  }
  /** The same action from a plugin's page in the thread s-2. */
  const act = pluginPageActions(world);
  const plugin = (confirmationId = "", approved = false) => act({ path: "", view: "prs/board", check: () => undefined, thread: "s-2" },
    { command: "pr.revert", argsJson: '{"repo":"org/repo","number":7}', yes: false, confirmationId, approved }, ctx.signal);
  const open = (args: object) => act({ path: "", view: "prs/board", check: () => undefined, thread: "s-2" },
    { command: "plugin.open", argsJson: JSON.stringify(args), yes: false, confirmationId: "", approved: false }, ctx.signal);
  return { run, invoke, decide, approve, events, apply, submit, plugin, open };
}

/** The question of a reply that asks one. */
function asked(reply: unknown) {
  const { result } = reply as { result: { asked: boolean; confirmation: { id: string } } };
  expect(result.asked).toBe(true);
  return result.confirmation;
}

it("answers every navigation that a trusted file can make", () => {
  // By hand in artifactNavigation, or by the command of its name.
  const unanswered = [...pageOperations].flatMap(([name, op]) =>
    op.kind === "navigation" && !op.pluginPagesOnly && !(name in navigations) && !(isOwnTab(name) && daemonCommand(name)) ? [name] : []);
  expect(unanswered).toEqual([]);
  // What artifactNavigation answers is a navigation, and none of the app's own tabs.
  expect(Object.keys(navigations).filter((name) => pageOperations.get(name)?.kind !== "navigation" || isOwnTab(name))).toEqual([]);
});

it("answers every action that a trusted file can ask for", () => {
  const unanswered = [...pageOperations].flatMap(([name, op]) =>
    op.kind === "action" && !op.pluginPagesOnly && !(name in launches) && !ownRuns.has(name) && !daemonCommand(name) ? [name] : []);
  expect(unanswered).toEqual([]);
});

it("requires a trusted page and accepts just the public arguments", async () => {
  const { run, decide, invoke } = fixture();
  decide(false);
  await expect(run().next()).rejects.toMatchObject({ code: Code.PermissionDenied });
  decide(true);
  for (const args of [{}, { thread: "short" }, { thread: "s-1", pinned: "false" }, { thread: "s-1", id: "s-2" }, { thread: "s-1,s-2" }]) {
    await expect(run("thread.pin", args).next()).rejects.toMatchObject({ code: Code.InvalidArgument });
  }
  expect(invoke).not.toHaveBeenCalled();
  const pin = run("thread.pin", { thread: "s-1", pinned: false });
  expect((await pin.next()).value).toEqual({ result: { message: "private" } });
  expect(invoke).toHaveBeenCalledWith("thread.pin", expect.objectContaining({ origin: CallOrigin.PAGE }), { thread: "s-1", pinned: "false" }, false, true, expect.anything());
  await pin.return?.();
});

it("takes the page's yes for a command's question, not for which thread gets the work", async () => {
  const { run, invoke } = fixture();
  expect((await run("pr.revert", undefined, true).next()).value).toEqual({ result: { message: "private", dataJson: '{"number":8}' } });
  expect(invoke).toHaveBeenCalledExactlyOnceWith("pr.revert", expect.anything(), { repo: "org/repo", number: "7" }, "yes", true, expect.anything());
  const task = run("pr.task", { repo: "org/repo", number: 7, kind: "ask" }, true);
  asked((await task.next()).value);
  await task.return?.();
});

it.each([true, false])("honors an answer only while the page is trusted (%s)", async allowed => {
  const { run, decide, invoke, approve, events } = fixture();
  const action = run();
  const first = await action.next();
  const { id } = asked(first.value);
  const pending = action.next();
  await expect(run().next()).rejects.toMatchObject({ code: Code.FailedPrecondition });
  if (allowed) {
    await approve(id);
    expect((await pending).value).toEqual({ result: { message: "private", dataJson: '{"number":8}' } });
    expect(invoke).toHaveBeenLastCalledWith("pr.revert", expect.anything(), { repo: "org/repo", number: "7", digest: "bound" }, true, true, expect.anything());
  } else {
    decide(false);
    await expect(pending).rejects.toMatchObject({ code: Code.PermissionDenied });
    expect(invoke).toHaveBeenCalledTimes(1);
  }
  await expect(approve(id)).rejects.toMatchObject({ code: Code.FailedPrecondition });
  await action.return?.();
  expect(events.size).toBe(0);
});

it("says how an action ended whose page has changed meanwhile, and nothing more", async () => {
  const { run, decide, invoke } = fixture();
  const during = (end: () => { message: string; resultJson: string }) => {
    invoke.mockImplementationOnce(() => { decide(false); return end(); });
    return run("pr.revert", undefined, true).next();
  };
  expect((await during(() => ({ message: "Reverted", resultJson: '{"number":8}' }))).value).toEqual({ result: { message: "Reverted", exitCode: 0 } });
  decide(true);
  await expect(during(() => { throw new CommandError("unavailable", "the branch is protected"); })).rejects.toMatchObject({ code: Code.FailedPrecondition });
});

it("asks for a plugin's page with one call, and takes the answer with the next", async () => {
  const { plugin, invoke } = fixture();
  const asks = await plugin();
  expect(asks).toEqual({ asked: true, confirmation: expect.objectContaining({ title: "Revert", caller: "prs" }) as object });
  expect(await plugin(asks.confirmation?.id)).toEqual({});
  await expect(plugin(asks.confirmation?.id, true)).rejects.toMatchObject({ code: Code.FailedPrecondition });
  expect(invoke).toHaveBeenCalledTimes(1);
  expect(await plugin((await plugin()).confirmation?.id, true)).toEqual({ message: "private", dataJson: '{"number":8}' });
  expect(invoke).toHaveBeenLastCalledWith("pr.revert", expect.objectContaining({ origin: CallOrigin.PLUGIN, activeThreadId: "s-2" }), { repo: "org/repo", number: "7", digest: "bound" }, true, true, expect.anything());
});

it.each([true, false])("withdraws the thread chooser with the page's trust (%s)", async allowed => {
  const { run, decide, invoke, approve, events } = fixture();
  await expect(run("pr.task", { repo: "org/repo", number: 7, kind: "ask", text: "forged" }).next()).rejects.toMatchObject({ code: Code.InvalidArgument });
  const task = run("pr.task", { repo: "org/repo", number: 7, kind: "ask" });
  const { id, ...question } = asked((await task.next()).value);
  expect(question).toEqual({ thread: { repo: "org/repo", number: 7, operation: "task", task: "ask" }, caller: 'Page "dashboard.html"' });
  const pending = task.next();
  if (allowed) {
    await approve(id);
    expect((await pending).value).toEqual({ result: {} });
  } else {
    decide(false);
    await expect(pending).rejects.toMatchObject({ code: Code.PermissionDenied });
  }
  await expect(approve(id)).rejects.toMatchObject({ code: Code.FailedPrecondition });
  await task.return?.();
  expect(invoke).not.toHaveBeenCalled();
  expect(events.size).toBe(0);
});

it("opens an unlinked diff once", async () => {
  const { run, apply } = fixture();
  const target = { repo: "Org/Repo", number: 7 };
  await expect(run("diff.open", { ...target, path: ["../bad"] }).next()).rejects.toThrow();
  const tab = run("diff.open", { ...target, path: ["src/main.go"] });
  expect((await tab.next()).value).toEqual({ result: { dataJson: '{"existing":true,"focused":true}' } });
  expect(apply).toHaveBeenCalledExactlyOnceWith({
    op: "open_surface", focus: true, user: false, merge: true,
    tab: { id: "", kind: "prdiff", title: "Diff #7", params: { slug: "org/repo", number: "7", path: "src/main.go", seq: expect.any(String) as string, line: "", endLine: "", side: "" } },
  });
  await tab.return?.();
});

it("says why an action failed, as the daemon does", async () => {
  const { run, invoke } = fixture();
  invoke.mockImplementation(() => { throw new CommandError("unavailable", "the thread is archived"); });
  const at = { repo: "org/repo", number: 7 };
  for (const [command, args, rawMessage, code] of [
    ["thread.pin", { thread: "s-1", pinned: true }, "the thread is archived", Code.FailedPrecondition],
    ["thread.pin", { thread: "short", pinned: true }, "supply an explicit thread id", Code.InvalidArgument],
    ["pr.close", { repo: "org", number: 7 }, "repo must be owner/name", Code.InvalidArgument],
    ["pr.merge", { ...at, method: "squash", head: "a" }, "pr.merge needs the full head shown in the review", Code.InvalidArgument],
    ["pr.merge", { ...at, method: "squash" }, 'pr.merge needs "head"', Code.InvalidArgument],
    ["pr.review", { ...at, verdict: "approve" }, 'pr.review needs "head"', Code.InvalidArgument],
  ] as const) await expect(run(command, args).next(), command).rejects.toMatchObject({ code, rawMessage });
});

it("holds an action to its declared limits and to what its provider checks", async () => {
  const { run, invoke } = fixture();
  const at = { repo: "org/repo", number: 7 }, head = "a".repeat(40), body = "é".repeat(65536);
  for (const [command, args] of [
    ["pr.comment", { ...at, body: body + "x" }], ["pr.comment", { repo: "o/" + "r".repeat(8192), number: 7, body: "x" }],
    ["pr.close", { ...at, number: 0 }], ["pr.close", { repo: "org", number: 7 }], ["pr.checkbox", { ...at, index: -1, text: "", checked: true }],
    ["pr.merge", { ...at, method: "squash", head: "abc" }], ["pr.merge", { ...at, method: "octopus", head }],
    ["pr.auto-merge", at], ["pr.auto-merge", { ...at, on: false, head }],
  ] as const) await expect(run(command, args).next(), `${command} ${JSON.stringify(args).slice(0, 80)}`).rejects.toMatchObject({ code: Code.InvalidArgument });
  expect(invoke).not.toHaveBeenCalled();
  for (const [command, args, given] of [
    ["pr.comment", { ...at, body }, { repo: "org/repo", number: "7", body }],
    ["pr.checkbox", { ...at, index: 0, text: "", checked: true }, { repo: "org/repo", number: "7", index: "0", text: "", checked: "true" }],
    ["pr.auto-merge", { ...at, on: false }, { repo: "org/repo", number: "7", on: "false" }],
    ["pr.auto-merge", { ...at, method: "squash", head }, { repo: "org/repo", number: "7", method: "squash", head }],
  ] as const) {
    const action = run(command, args);
    // None of these has a result, whatever its command returns.
    expect((await action.next()).value).toEqual({ result: { message: "private" } });
    expect(invoke).toHaveBeenLastCalledWith(command, expect.anything(), given, false, true, expect.anything());
    await action.return?.();
  }
  // thread.archive gives the threads it was done to, in the declared shape.
  const archive = run("thread.archive", { thread: "s-1" });
  expect((await archive.next()).value).toEqual({ result: { message: "private", dataJson: JSON.stringify({ done: [], failed: [], deferred: [] }) } });
  expect(invoke).toHaveBeenLastCalledWith("thread.archive", expect.anything(), { thread: "s-1" }, false, true, expect.anything());
  await archive.return?.();
  // What opens a tab takes the user there, unless the page says not to.
  for (const [command, args, given] of [
    ["terminal.new", { cwd: "/w", run: "make" }, { cwd: "/w", run: "make", focus: "true" }],
    ["terminal.new", { cwd: "/w", focus: false }, { cwd: "/w", focus: "false" }],
    ["thread.open", { thread: "s-1" }, { thread: "s-1", focus: "true" }],
    ["thread.open", { thread: "s-1", focus: false }, { thread: "s-1", focus: "false" }],
  ] as const) {
    invoke.mockReturnValueOnce({ message: "", resultJson: command === "thread.open" ? '{"existing":true,"focused":true}' : "null" });
    const action = run(command, args);
    await action.next();
    expect(invoke).toHaveBeenLastCalledWith(command, expect.anything(), given, false, true, expect.anything());
    await action.return?.();
  }
});

it("opens a file for the user, and tells the page nothing of one that it may not read", async () => {
  const { run, apply } = fixture();
  const opened = (title: string, params: object) => ({ op: "open_surface", focus: true, user: false, tab: { id: "", kind: "file", title, params } });
  for (const [args, title, params] of [
    [{ path: "a.go", base: "~/notes", line: 3, endLine: 5, edit: true }, "a.go",
      { project: "p-1", base: HOME + "/notes", path: HOME + "/notes/a.go", line: "3", endLine: "5", edit: "1", seq: expect.any(String) as string }],
    [{ path: "~/.ssh/none" }, "none", { project: "", base: HOME + "/.ssh", path: HOME + "/.ssh/none" }],
  ] as const) {
    const open = run("file.open", args);
    expect((await open.next()).value).toEqual({ result: {} });
    expect(apply).toHaveBeenLastCalledWith(opened(title, params));
    await open.return?.();
  }
  apply.mockClear();
  for (const [args, rawMessage, code] of [
    [{ path: "~/notes/none" }, `there is nothing at ${HOME}/notes/none`, Code.FailedPrecondition],
    [{ path: "~/notes" }, HOME + "/notes is a folder", Code.InvalidArgument],
    [{ path: "~/notes/a.go", endLine: 4 }, "endLine is the last line of a range, and line is its first", Code.InvalidArgument],
  ] as const) await expect(run("file.open", args).next()).rejects.toMatchObject({ rawMessage, code });
  expect(apply).not.toHaveBeenCalled();
});

it("writes a file at its path made absolute, and passes on the code the command gave its failure", async () => {
  const { run, invoke } = fixture();
  const at = HOME + "/notes/rows.csv";
  invoke.mockImplementationOnce(() => { throw new CommandError("unavailable", `${at} is there already`, true, { why: "changed" }); });
  const err = (await run("file.write", { path: "rows.csv", base: "~/notes", text: "a,b" }).next().catch((e: unknown) => e)) as ConnectError;
  expect(invoke).toHaveBeenCalledWith("file.write", expect.anything(), { path: at, text: "a,b" }, false, true, expect.anything());
  expect(err).toMatchObject({ rawMessage: `${at} is there already`, code: Code.FailedPrecondition });
  expect(err.findDetails(PageCallFailureSchema)[0]?.code).toBe("changed");
});

it("opens a checkout's diff, with nothing said of what the page left out", async () => {
  const { run, apply } = fixture();
  const at = { project: "p-1", worktree: HOME + "/notes" }, params = { project: "p-1", worktree: HOME + "/notes" };
  for (const [args, more] of [
    [{}, {}],
    [{ base: "merge-base", head: "HEAD" }, { base: "", head: "ref:HEAD" }],
    [{ base: "empty", head: "staged", path: ["./src/a.go"] }, { base: "ref:4b825dc642cb6eb9a060e54bf8d69288fbee4904", head: "staged", path: "src/a.go", oldPath: "", seq: expect.any(String) as string, line: "", endLine: "", side: "" }],
    [{ path: ["a.go"], line: 3, endLine: 5, side: "base" }, { path: "a.go", oldPath: "", seq: expect.any(String) as string, line: "3", endLine: "5", side: "base" }],
  ] as const) {
    const open = run("diff.open", { ...at, ...args });
    expect((await open.next()).value).toEqual({ result: { dataJson: '{"existing":true,"focused":true}' } });
    expect(apply).toHaveBeenLastCalledWith({ op: "open_surface", focus: true, user: false, merge: true, tab: { id: "", kind: "diff", title: "Diff · notes", params: { ...params, ...more } } });
    await open.return?.();
  }
  apply.mockClear();
  for (const [args, rawMessage, code] of [
    [{ ...at, worktree: "" }, "expected a project's id and the path of one of its checkouts", Code.InvalidArgument],
    [{ ...at, worktree: HOME }, `the project has no checkout at "${HOME}"`, Code.FailedPrecondition],
    [{ ...at, head: "a..b" }, 'ref "a..b" cannot be a range', Code.InvalidArgument],
    [{ ...at, path: ["../a.go"] }, 'file "../a.go" must be a path inside the worktree', Code.InvalidArgument],
    [{ ...at, path: ["a.go", "b.go"] }, "path is one file: the tab lists the whole comparison", Code.InvalidArgument],
    [{ ...at, line: 3 }, "line is a line of one file: give it with path", Code.InvalidArgument],
    [{ ...at, path: ["a.go"], line: 5, endLine: 4 }, "endLine is the last line of a range that begins at line, so from line on", Code.InvalidArgument],
    [{ ...at, path: ["a.go"], side: "base" }, "endLine and side go with line", Code.InvalidArgument],
    [{ ...at, commit: "HEAD", base: "main" }, "commit is both sides, the commit and its parent: not with base or head", Code.InvalidArgument],
    [{ ...at, commit: "--all" }, 'ref "--all" cannot start with -', Code.InvalidArgument],
    [{ repo: "o/r", number: 1, commit: "HEAD" }, "a pull request's diff is all of it: base, head and commit are a checkout's", Code.InvalidArgument],
  ] as const) await expect(run("diff.open", args).next(), rawMessage).rejects.toMatchObject({ rawMessage, code });
  expect(apply).not.toHaveBeenCalled();
});

it("has another app open what a page may read, and only a web address", async () => {
  const { run, submit } = fixture();
  const at = { path: HOME + "/notes", projectId: "p-1", branch: "main" };
  for (const [command, args, title, target] of [
    ["file.open-in", { path: "~/notes/a.go", line: 2 }, "Open a.go in editor", at],
    ["file.open-in", { path: "~/notes" }, "Open notes in editor", at],
    ["file.open-in", { path: "~/notes/a.go", app: "com.apple.finder" }, "Open a.go in Finder", at],
    ["file.open-in", { workspace: "login" }, "Open notes in editor", at],
    ["file.open-in", { workspace: "w-1", path: "a.go", app: "com.apple.finder" }, "Open a.go in Finder", at],
    ["file.open-in", { workspace: "docs", app: "com.apple.finder" }, "Open w-2 in Finder", { path: `${HOME}/.code-foundry/workspaces/w-2`, projectId: "", branch: "" }],
    ["url.open", { url: "https://Example.org" }, "Open https://example.org/", { path: "", projectId: "", branch: "" }],
  ] as const) {
    const launch = run(command, args);
    expect((await launch.next()).value).toEqual({ result: {} });
    expect(submit).toHaveBeenLastCalledWith(expect.any(Number), title, expect.objectContaining(target), expect.any(Function), expect.any(Function));
    await launch.return?.();
  }
  submit.mockClear();
  for (const [command, args, rawMessage] of [
    ["file.open-in", { path: "~/notes/none" }, `there is nothing at ${HOME}/notes/none`],
    ["file.open-in", { path: "~/.ssh/id" }, `keys and Code Foundry's own data may not be read: ${HOME}/.ssh/id`],
    ["file.open-in", { path: "~/.ssh/id", app: "com.apple.finder" }, `keys and Code Foundry's own data may not be read: ${HOME}/.ssh/id`],
    ["file.open-in", { path: "~/notes/a.go", app: "com.apple.finder", line: 2 }, "line is for an editor: Finder shows the file"],
    ["file.open-in", { workspace: "w-1", base: "~/notes" }, "workspace is the base: give no other"],
    ["file.open-in", { workspace: "w-2", path: "CLAUDE.md" }, `keys and Code Foundry's own data may not be read: ${HOME}/.code-foundry/workspaces/w-2/CLAUDE.md`],
    ["file.open-in", { workspace: "none" }, "no workspace is none"],
    ["url.open", { url: "file:///etc/hosts" }, "expected an http or https address without a user name or a password"],
  ] as const) await expect(run(command, args).next()).rejects.toMatchObject({ rawMessage });
  expect(submit).not.toHaveBeenCalled();
  submit.mockResolvedValueOnce({ state: GitOpState.FAILED, title: "Open a.go in Finder", summary: "exit 1" });
  await expect(run("file.open-in", { path: "~/notes/a.go", app: "com.apple.finder" }).next()).rejects.toMatchObject({ rawMessage: "Open a.go in Finder failed: exit 1", code: Code.FailedPrecondition });
});

it("opens a view of the plugin an HTML page names, and of its own from a plugin's page", async () => {
  const { run, open, invoke } = fixture();
  await expect(run("plugin.open", { view: "main" }).next()).rejects.toMatchObject({ code: Code.InvalidArgument });
  const html = run("plugin.open", { plugin: "prs", view: "main" });
  await html.next();
  expect(invoke).toHaveBeenLastCalledWith("plugin.open", expect.objectContaining({ origin: CallOrigin.PAGE }), expect.objectContaining({ plugin: "prs", view: "main" }), false, true, expect.anything());
  await html.return?.();
  await expect(open({ plugin: "other", view: "main" })).rejects.toMatchObject({ code: Code.InvalidArgument });
  await open({ view: "main" });
  expect(invoke).toHaveBeenLastCalledWith("plugin.open", expect.objectContaining({ origin: CallOrigin.PLUGIN }), expect.objectContaining({ plugin: "prs", view: "main" }), false, true, expect.anything());
});
