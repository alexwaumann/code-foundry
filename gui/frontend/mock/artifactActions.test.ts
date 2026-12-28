// @vitest-environment node
import { create } from "@bufbuild/protobuf";
import { Code, type ConnectError } from "@connectrpc/connect";
import { expect, it, vi } from "vitest";
import { CallOrigin, InvokeCommandRequestSchema } from "../src/gen/codefoundry/v1/command_pb";
import { PageRefSchema } from "../src/gen/codefoundry/v1/data_pb";
import { EventSource } from "../src/gen/codefoundry/v1/events_pb";
import { GitOpState } from "../src/gen/codefoundry/v1/gitops_pb";
import { PageCallFailureSchema } from "../src/gen/codefoundry/v1/plugin_pb";
import { pageOperations } from "../src/api/pageOperations";
import { isOwnTab, ownRuns } from "./artifactActions";
import { pageActs } from "./pageAct";
import { launches } from "./artifactApps";
import { navigations } from "./artifactNavigation";
import { CommandError } from "./errors";
import { EventHub } from "./eventHub";
import { MockFiles } from "./files";
import { HOME } from "./filesystem";
import { daemonCommand } from "./gen";
import { MockPages } from "./pages";
import { invokeForPage } from "./pageInvoke";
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
  const threads = new Map<string, object>();
  const world = { pages, events, invoke, layout: { apply }, files, projects, projectMsg: (p: object) => p, gitops: { submit, failNext: new Set() }, settings, workspaces, workspaceDirOf, managedDirOf, threads } as unknown as World;
  function decide(trusted: boolean) {
    // Trusting again is another document: the one refused does not come back.
    ({ documentId } = pages.script(path, { trusted: String(trusted) }));
    events.publish({ source: EventSource.PAGE, event: { event: { case: "page", value: { paths: [path] } } } });
  }
  const ctx = { signal: new AbortController().signal };
  const page = () => create(PageRefSchema, { page: { case: "html", value: { path, artifactId, documentId } } });
  /** The page's act after a click (CommandService.Invoke with the page and the gesture). */
  function run(command = "pr.revert", args: object = { repo: "org/repo", number: 7 }, yes = false) {
    return invokeForPage(world, create(InvokeCommandRequestSchema, { page: page(), name: command, argsJson: JSON.stringify(args), gesture: true, yes }), ctx.signal);
  }
  /** The window's answer to the act's question. */
  async function approve(requestId: string, allow = true) {
    return await invokeForPage(world, create(InvokeCommandRequestSchema, { page: page(), answer: { requestId, allow } }), ctx.signal);
  }
  /** The same action from a plugin's page in the thread s-2, and the window's answer to its question. */
  const acts = pageActs(world);
  const board = { instance: "prs/board", binding: "b" };
  const plugin = () => acts.actPlugin({ path: "", view: "prs/board", check: () => undefined, thread: "s-2" },
    board, { name: "pr.revert", argsJson: '{"repo":"org/repo","number":7}', yes: false }, ctx.signal);
  const open = (args: object) => acts.actPlugin({ path: "", view: "prs/board", check: () => undefined, thread: "s-2" },
    board, { name: "plugin.open", argsJson: JSON.stringify(args), yes: false }, ctx.signal);
  const answerPlugin = (requestId: string, allow: boolean) =>
    acts.answer(create(PageRefSchema, { page: { case: "plugin", value: { ...board, version: 1n } } }), requestId, allow, "", ctx.signal);
  /** file.open from a plugin's view of an HTML file, which the window shows in the tab t-v. */
  const view = (args: object) => acts.actPlugin({ path: "", view: "fv/file", check: () => undefined, file: HOME + "/notes/p.html", tab: "t-v" },
    { instance: "fv/file", binding: "f" }, { name: "file.open", argsJson: JSON.stringify(args), yes: false }, ctx.signal);
  return { run, invoke, decide, approve, events, apply, submit, plugin, answerPlugin, open, files, view, threads };
}

/** The question of a reply that asks one. */
function asked(reply: unknown) {
  const { asked: q } = reply as { asked?: { id: string; expiresAt?: unknown } };
  expect(q?.id).toBeTruthy();
  const { expiresAt: _, ...question } = q ?? { id: "" };
  return question;
}

/** What an act that ran answers, with the result's JSON as the page gets it. */
const done = (message = "", resultJson = "", exitCode = 0) => ({ message, resultJson, exitCode });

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
  await expect(run()).rejects.toMatchObject({ code: Code.PermissionDenied });
  decide(true);
  for (const args of [{}, { thread: "short" }, { thread: "s-1", pinned: "false" }, { thread: "s-1", id: "s-2" }, { thread: "s-1,s-2" }]) {
    await expect(run("thread.pin", args)).rejects.toMatchObject({ code: Code.InvalidArgument });
  }
  expect(invoke).not.toHaveBeenCalled();
  expect(await run("thread.pin", { thread: "s-1", pinned: false })).toEqual(done("private"));
  expect(invoke).toHaveBeenCalledWith("thread.pin", expect.objectContaining({ origin: CallOrigin.PAGE }), { thread: "s-1", pinned: "false" }, false, true, expect.anything());
});

it("takes the page's yes for a command's question, not for which thread gets the work", async () => {
  const { run, invoke } = fixture();
  expect(await run("pr.revert", undefined, true)).toEqual(done("private", '{"number":8}'));
  expect(invoke).toHaveBeenCalledExactlyOnceWith("pr.revert", expect.anything(), { repo: "org/repo", number: "7" }, "yes", true, expect.anything());
  asked(await run("pr.task", { repo: "org/repo", number: 7, kind: "ask" }, true));
});

// As internal/pageop prLink: the thread that the user picked in the page is linked by the command at
// once, by its whole id and without pick; without it the window asks which.
it("links the thread that the user picked in the page at once, and asks which without one", async () => {
  const { run, invoke, threads } = fixture();
  threads.set("s-1", {});
  const at = { repo: "org/repo", number: 7 };
  for (const args of [{ ...at, thread: "s-1", pick: true }, { ...at, thread: "1a2b" }, { ...at, thread: "s-1,s-2" }, { ...at, pick: false }]) {
    await expect(run("thread.pr.link", args), JSON.stringify(args)).rejects.toMatchObject({ code: Code.InvalidArgument });
  }
  // prLink.Find: one that is not there is not-found, as at the command line.
  const gone = (await run("thread.pr.link", { ...at, thread: "s-0123456789ab" }).catch((e: unknown) => e)) as ConnectError;
  expect(gone.findDetails(PageCallFailureSchema)[0]?.code).toBe("not-found");
  expect(invoke).not.toHaveBeenCalled();
  expect(await run("thread.pr.link", { ...at, thread: "s-1" })).toEqual(done("private"));
  expect(invoke).toHaveBeenCalledExactlyOnceWith("thread.pr.link", expect.objectContaining({ origin: CallOrigin.PAGE }), { ...at, number: "7", thread: "s-1" }, false, true, expect.anything());
  asked(await run("thread.pr.link", at));
});

it.each([true, false])("honors an answer only while the page is trusted (%s)", async allowed => {
  const { run, decide, invoke, approve } = fixture();
  const { id } = asked(await run());
  await expect(run()).rejects.toMatchObject({ code: Code.FailedPrecondition });
  if (allowed) {
    expect(await approve(id)).toEqual(done("private", '{"number":8}'));
    expect(invoke).toHaveBeenLastCalledWith("pr.revert", expect.anything(), { repo: "org/repo", number: "7", digest: "bound" }, true, true, expect.anything());
  } else {
    decide(false);
    // The daemon ends the question with the page's trust.
    await expect(approve(id)).rejects.toMatchObject({ code: Code.NotFound });
    expect(invoke).toHaveBeenCalledTimes(1);
  }
  await expect(approve(id)).rejects.toMatchObject({ code: Code.NotFound });
});

it("says how an action ended whose page has changed meanwhile, and nothing more", async () => {
  const { run, decide, invoke } = fixture();
  const during = (end: () => { message: string; resultJson: string }) => {
    invoke.mockImplementationOnce(() => { decide(false); return end(); });
    return run("pr.revert", undefined, true);
  };
  expect(await during(() => ({ message: "Reverted", resultJson: '{"number":8}' }))).toEqual(done("Reverted"));
  decide(true);
  await expect(during(() => { throw new CommandError("unavailable", "the branch is protected"); })).rejects.toMatchObject({ code: Code.FailedPrecondition });
});

it("asks for a plugin's page with its act, and takes the window's answer", async () => {
  const { plugin, answerPlugin, invoke } = fixture();
  const q = asked(await plugin());
  expect(q).toMatchObject({ title: "Revert", caller: "prs" });
  expect(await answerPlugin(q.id, false)).toEqual({});
  await expect(answerPlugin(q.id, true)).rejects.toMatchObject({ code: Code.NotFound });
  expect(invoke).toHaveBeenCalledTimes(1);
  // A plugin's page asks again right after a no: it asks only after a press that the no ended.
  const again = asked(await plugin());
  expect(await answerPlugin(again.id, true)).toEqual(done("private", '{"number":8}'));
  // The window's act comes after the page's click, so the command may open the app's dialogs.
  expect(invoke).toHaveBeenLastCalledWith("pr.revert", expect.objectContaining({ origin: CallOrigin.PLUGIN, activeThreadId: "s-2", afterClick: true }), { repo: "org/repo", number: "7", digest: "bound" }, true, true, expect.anything());
});

it.each([true, false])("withdraws the thread chooser with the page's trust (%s)", async allowed => {
  const { run, decide, invoke, approve } = fixture();
  await expect(run("pr.task", { repo: "org/repo", number: 7, kind: "ask", text: "forged" })).rejects.toMatchObject({ code: Code.InvalidArgument });
  const { id, ...question } = asked(await run("pr.task", { repo: "org/repo", number: 7, kind: "ask" }));
  expect(question).toEqual({ thread: { repo: "org/repo", number: 7, operation: "task", task: "ask" }, caller: 'Page "dashboard.html"' });
  if (allowed) {
    expect(await approve(id)).toEqual(done());
  } else {
    decide(false);
    await expect(approve(id)).rejects.toMatchObject({ code: Code.NotFound });
  }
  await expect(approve(id)).rejects.toMatchObject({ code: Code.NotFound });
  expect(invoke).not.toHaveBeenCalled();
});

it("opens an unlinked diff once", async () => {
  const { run, apply } = fixture();
  const target = { repo: "Org/Repo", number: 7 };
  await expect(run("diff.open", { ...target, path: ["../bad"] })).rejects.toThrow();
  expect(await run("diff.open", { ...target, path: ["src/main.go"] })).toEqual(done("", '{"existing":true,"focused":true}'));
  expect(apply).toHaveBeenCalledExactlyOnceWith({
    op: "open_surface", focus: true, user: false, merge: true,
    tab: { id: "", kind: "prdiff", title: "Diff #7", params: { slug: "org/repo", number: "7", path: "src/main.go", seq: expect.any(String) as string, line: "", endLine: "", side: "" } },
  });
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
  ] as const) await expect(run(command, args), command).rejects.toMatchObject({ code, rawMessage });
});

it("holds an action to its declared limits and to what its provider checks", async () => {
  const { run, invoke } = fixture();
  const at = { repo: "org/repo", number: 7 }, head = "a".repeat(40), body = "é".repeat(65536);
  for (const [command, args] of [
    ["pr.comment", { ...at, body: body + "x" }], ["pr.comment", { repo: "o/" + "r".repeat(8192), number: 7, body: "x" }],
    ["pr.close", { ...at, number: 0 }], ["pr.close", { repo: "org", number: 7 }], ["pr.checkbox", { ...at, index: -1, text: "", checked: true }],
    ["pr.merge", { ...at, method: "squash", head: "abc" }], ["pr.merge", { ...at, method: "octopus", head }],
    ["pr.auto-merge", at], ["pr.auto-merge", { ...at, on: false, head }],
  ] as const) await expect(run(command, args), `${command} ${JSON.stringify(args).slice(0, 80)}`).rejects.toMatchObject({ code: Code.InvalidArgument });
  expect(invoke).not.toHaveBeenCalled();
  for (const [command, args, given] of [
    ["pr.comment", { ...at, body }, { repo: "org/repo", number: "7", body }],
    ["pr.checkbox", { ...at, index: 0, text: "", checked: true }, { repo: "org/repo", number: "7", index: "0", text: "", checked: "true" }],
    ["pr.auto-merge", { ...at, on: false }, { repo: "org/repo", number: "7", on: "false" }],
    ["pr.auto-merge", { ...at, method: "squash", head }, { repo: "org/repo", number: "7", method: "squash", head }],
  ] as const) {
    // None of these has a result, whatever its command returns.
    expect(await run(command, args)).toEqual(done("private"));
    expect(invoke).toHaveBeenLastCalledWith(command, expect.anything(), given, false, true, expect.anything());
  }
  // thread.archive gives the threads it was done to, in the declared shape.
  expect(await run("thread.archive", { thread: "s-1" })).toEqual(done("private", JSON.stringify({ done: [], failed: [], deferred: [] })));
  expect(invoke).toHaveBeenLastCalledWith("thread.archive", expect.anything(), { thread: "s-1" }, false, true, expect.anything());
  // What opens a tab takes the user there, unless the page says not to.
  for (const [command, args, given] of [
    ["terminal.new", { cwd: "/w", run: "make" }, { cwd: "/w", run: "make", focus: "true" }],
    ["terminal.new", { cwd: "/w", focus: false }, { cwd: "/w", focus: "false" }],
    ["thread.open", { thread: "s-1" }, { thread: "s-1", focus: "true" }],
    ["thread.open", { thread: "s-1", focus: false }, { thread: "s-1", focus: "false" }],
  ] as const) {
    invoke.mockReturnValueOnce({ message: "", resultJson: command === "thread.open" ? '{"existing":true,"focused":true}' : "null" });
    await run(command, args);
    expect(invoke).toHaveBeenLastCalledWith(command, expect.anything(), given, false, true, expect.anything());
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
    expect(await run("file.open", args)).toEqual(done());
    expect(apply).toHaveBeenLastCalledWith(opened(title, params));
  }
  apply.mockClear();
  for (const [args, rawMessage, code] of [
    [{ path: "~/notes/none" }, `there is nothing at ${HOME}/notes/none`, Code.FailedPrecondition],
    [{ path: "~/notes" }, HOME + "/notes is a folder", Code.InvalidArgument],
    [{ path: "~/notes/a.go", endLine: 4 }, "endLine is the last line of a range, and line is its first", Code.InvalidArgument],
  ] as const) await expect(run("file.open", args)).rejects.toMatchObject({ rawMessage, code });
  expect(apply).not.toHaveBeenCalled();
});

it("shows an HTML file in a look, in the tab of the view that asks, and refuses a look of any other file", async () => {
  const { run, apply, files, view } = fixture();
  files.writeFile({ path: HOME + "/notes/p.html", baseDir: "", contents: new TextEncoder().encode("<p>"), modifiedAt: 0n, size: 0n, force: true, create: false });
  const tab = { id: "", kind: "file", title: "p.html", params: { project: "p-1", base: HOME + "/notes", path: HOME + "/notes/p.html", look: "rendered" } };
  expect(await run("file.open", { path: "~/notes/p.html", look: "rendered" })).toEqual(done());
  expect(apply).toHaveBeenLastCalledWith({ op: "open_surface", focus: true, user: false, tab });
  await view({ path: HOME + "/notes/p.html", look: "rendered" });
  expect(apply).toHaveBeenLastCalledWith({ op: "open_surface", focus: true, user: false, tab, own: "t-v" });
  apply.mockClear();
  for (const [args, rawMessage] of [
    [{ path: "~/notes/a.go", look: "source" }, `${HOME}/notes/a.go is not an .html or .htm file: the app shows only an HTML page as it is itself, and how any other file looks, Markdown too, is the business of the viewer chosen for files`],
    [{ path: "~/notes/p.html", look: "rendered", edit: true }, "look goes without edit, which opens the file to edit"],
  ] as const) await expect(run("file.open", args)).rejects.toMatchObject({ rawMessage, code: Code.InvalidArgument });
  expect(apply).not.toHaveBeenCalled();
});

it("writes a file at its path made absolute, and passes on the code the command gave its failure", async () => {
  const { run, invoke } = fixture();
  const at = HOME + "/notes/rows.csv";
  invoke.mockImplementationOnce(() => { throw new CommandError("unavailable", `${at} is there already`, true, { why: "changed" }); });
  const err = (await run("file.write", { path: "rows.csv", base: "~/notes", text: "a,b" }).catch((e: unknown) => e)) as ConnectError;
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
    expect(await run("diff.open", { ...at, ...args })).toEqual(done("", '{"existing":true,"focused":true}'));
    expect(apply).toHaveBeenLastCalledWith({ op: "open_surface", focus: true, user: false, merge: true, tab: { id: "", kind: "diff", title: "Diff · notes", params: { ...params, ...more } } });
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
  ] as const) await expect(run("diff.open", args), rawMessage).rejects.toMatchObject({ rawMessage, code });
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
    expect(await run(command, args)).toEqual(done());
    expect(submit).toHaveBeenLastCalledWith(expect.any(Number), title, expect.objectContaining(target), expect.any(Function), expect.any(Function));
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
  ] as const) await expect(run(command, args)).rejects.toMatchObject({ rawMessage });
  expect(submit).not.toHaveBeenCalled();
  submit.mockResolvedValueOnce({ state: GitOpState.FAILED, title: "Open a.go in Finder", summary: "exit 1" });
  await expect(run("file.open-in", { path: "~/notes/a.go", app: "com.apple.finder" })).rejects.toMatchObject({ rawMessage: "Open a.go in Finder failed: exit 1", code: Code.FailedPrecondition });
});

it("opens a view of the plugin an HTML page names, and of its own from a plugin's page", async () => {
  const { run, open, invoke } = fixture();
  await expect(run("plugin.open", { view: "main" })).rejects.toMatchObject({ code: Code.InvalidArgument });
  await run("plugin.open", { plugin: "prs", view: "main" });
  expect(invoke).toHaveBeenLastCalledWith("plugin.open", expect.objectContaining({ origin: CallOrigin.PAGE }), expect.objectContaining({ plugin: "prs", view: "main" }), false, true, expect.anything());
  await expect(open({ plugin: "other", view: "main" })).rejects.toMatchObject({ code: Code.InvalidArgument });
  await open({ view: "main" });
  expect(invoke).toHaveBeenLastCalledWith("plugin.open", expect.objectContaining({ origin: CallOrigin.PLUGIN }), expect.objectContaining({ plugin: "prs", view: "main" }), false, true, expect.anything());
});
