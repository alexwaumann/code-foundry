// @vitest-environment node
import { create } from "@bufbuild/protobuf";
import { Code, type HandlerContext } from "@connectrpc/connect";
import { expect, it, vi } from "vitest";
import { CallOrigin } from "../src/gen/codefoundry/v1/command_pb";
import { EventSource } from "../src/gen/codefoundry/v1/events_pb";
import { ApproveArtifactActionRequestSchema, InvokeArtifactActionRequestSchema } from "../src/gen/codefoundry/v1/page_pb";
import { GitOpState } from "../src/gen/codefoundry/v1/gitops_pb";
import { pageOperations } from "../src/api/pageOperations";
import { artifactActionHandlers, ownRuns, ownTabs, pluginPageActions } from "./artifactActions";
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
  const detail = { pullRequest: { repoSlug: "org/repo", number: 7 }, body: "[Guide](https://example.org/guide)" };
  const gh = { prDetails: { get: () => detail } };
  const files = new MockFiles(() => undefined);
  files.writeFile({ path: HOME + "/notes/a.go", baseDir: "", contents: bytes, modifiedAt: 0n, size: 0n, force: true, create: false });
  const projects = new Map([["p-1", { id: "p-1", name: "notes", path: HOME + "/notes", worktrees: [{ path: HOME + "/notes", branch: "main" }] }]]);
  const submit = vi.fn((_kind: number, title: string) => Promise.resolve({ state: GitOpState.SUCCEEDED, title, summary: "" }));
  const settings = { value: () => "code" };
  const world = { pages, events, invoke, layout: { apply }, gh, files, projects, projectMsg: (p: object) => p, gitops: { submit, failNext: new Set() }, settings } as unknown as World;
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
  return { run, invoke, decide, approve, events, apply, detail, submit, plugin };
}

/** The question of a reply that asks one. */
function asked(reply: unknown) {
  const { result } = reply as { result: { asked: boolean; confirmation: { id: string } } };
  expect(result.asked).toBe(true);
  return result.confirmation;
}

it("answers every navigation that a trusted file can make", () => {
  const declared = [...pageOperations].flatMap(([name, op]) => op.kind === "navigation" && op.needs !== "plugin" ? [name] : []);
  expect([...Object.keys(navigations), ...ownTabs].sort()).toEqual(declared.sort());
});

it("answers every action that a trusted file can ask for", () => {
  const unanswered = [...pageOperations].flatMap(([name, op]) =>
    op.kind === "action" && op.needs !== "plugin" && !(name in launches) && !ownRuns.has(name) && !daemonCommand(name) ? [name] : []);
  expect(unanswered).toEqual([]);
});

it("requires a trusted page and accepts just the public arguments", async () => {
  const { run, decide, invoke } = fixture();
  decide(false);
  await expect(run().next()).rejects.toMatchObject({ code: Code.PermissionDenied });
  decide(true);
  for (const args of [{}, { id: "short" }, { id: "s-1", pinned: "false" }, { id: "s-1", ids: "s-2" }]) {
    await expect(run("thread.pin", args).next()).rejects.toMatchObject({ code: Code.InvalidArgument });
  }
  expect(invoke).not.toHaveBeenCalled();
  const pin = run("thread.pin", { id: "s-1", pinned: false });
  expect((await pin.next()).value).toEqual({ result: { message: "private" } });
  expect(invoke).toHaveBeenCalledWith("thread.pin", expect.objectContaining({ origin: CallOrigin.PAGE }), { id: "s-1", pinned: "false" }, false, true, expect.anything());
  await pin.return?.();
});

it("takes the page's yes for a command's question, not for where a link leads", async () => {
  const { run, invoke } = fixture();
  expect((await run("pr.revert", undefined, true).next()).value).toEqual({ result: { message: "private", dataJson: '{"number":8}' } });
  expect(invoke).toHaveBeenCalledExactlyOnceWith("pr.revert", expect.anything(), { repo: "org/repo", number: "7" }, "yes", true, expect.anything());
  const link = run("pr.link.open", { repo: "org/repo", number: 7, url: "https://example.org/guide" }, true);
  asked((await link.next()).value);
  await link.return?.();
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
  await expect(run("pr.thread.ask", { repo: "org/repo", number: 7, question: "forged" }).next()).rejects.toMatchObject({ code: Code.InvalidArgument });
  const task = run("pr.thread.ask");
  const { id, ...question } = asked((await task.next()).value);
  expect(question).toEqual({ thread: { repo: "org/repo", number: 7, operation: "ask", task: "" }, caller: 'Page "dashboard.html"' });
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

it("opens an unlinked diff once and revalidates a link before handing it to the browser", async () => {
  const { run, apply, detail, approve } = fixture();
  const target = { repo: "Org/Repo", number: 7 };
  await expect(run("pr.diff.show", { ...target, path: "../bad" }).next()).rejects.toThrow();
  const tab = run("pr.diff.show", { ...target, path: "src/main.go" });
  expect((await tab.next()).value).toEqual({ result: { dataJson: '{"existing":true,"focused":true}' } });
  expect(apply).toHaveBeenCalledExactlyOnceWith({
    op: "open_surface", focus: true, user: false,
    tab: { id: "", kind: "prdiff", title: "Diff #7", params: { slug: "org/repo", number: "7", path: "src/main.go", seq: expect.any(String) as string } },
  }, "", {}, false);
  await tab.return?.();
  const url = "https://example.org/guide", handover = { value: { case: "openUrl", value: url } };
  for (const gone of [false, true]) {
    const link = run("pr.link.open", { ...target, url });
    const question = asked((await link.next()).value);
    expect(question).toMatchObject({ title: "Open example.org in your browser?", message: url, tone: "neutral" });
    const pending = link.next();
    if (gone) detail.body = "`" + url + "`";
    await approve(question.id);
    if (gone) await expect(pending).rejects.toMatchObject({ code: Code.FailedPrecondition });
    else expect((await pending).value).toEqual({ result: { handover } });
    await link.return?.();
  }
  const copied = run("pr.link.copy", target);
  expect((await copied.next()).value).toEqual({ result: { handover: { value: { case: "copy", value: "https://github.com/org/repo/pull/7" } } } });
  await copied.return?.();
});

it("says why an action failed, as the daemon does", async () => {
  const { run, invoke, detail } = fixture();
  invoke.mockImplementation(() => { throw new CommandError("unavailable", "the thread is archived"); });
  const at = { repo: "org/repo", number: 7 };
  for (const [command, args, rawMessage, code] of [
    ["thread.pin", { id: "s-1", pinned: true }, "the thread is archived", Code.FailedPrecondition],
    ["thread.pin", { id: "short", pinned: true }, "supply an explicit thread id", Code.InvalidArgument],
    ["pr.close", { repo: "org", number: 7 }, "repo must be owner/name", Code.InvalidArgument],
    ["pr.merge", { ...at, method: "squash", headSha: "a" }, "pr.merge needs the full headSha shown in the review", Code.InvalidArgument],
    ["pr.merge", { ...at, method: "squash" }, 'pr.merge needs "headSha"', Code.InvalidArgument],
    ["pr.review", { ...at, verdict: "approve" }, 'pr.review needs "headSha"', Code.InvalidArgument],
    ["pr.link.open", { ...at, url: "file:///x" }, "expected an http or https address without a user name or a password", Code.InvalidArgument],
    ["pr.link.open", { ...at, url: "https://example.org/other" }, "link unavailable, refresh the pull request", Code.FailedPrecondition],
  ] as const) await expect(run(command, args).next(), command).rejects.toMatchObject({ code, rawMessage });
  detail.pullRequest.number = 8;
  await expect(run("pr.branch.copy", { ...at, headSha: "a".repeat(40) }).next()).rejects.toMatchObject({ rawMessage: "pull request unavailable" });
});

it("holds an action to its declared limits and to what its provider checks", async () => {
  const { run, invoke } = fixture();
  const at = { repo: "org/repo", number: 7 }, headSha = "a".repeat(40), body = "é".repeat(65536);
  for (const [command, args] of [
    ["pr.comment", { ...at, body: body + "x" }], ["pr.comment", { repo: "o/" + "r".repeat(8192), number: 7, body: "x" }],
    ["pr.close", { ...at, number: 0 }], ["pr.close", { repo: "org", number: 7 }], ["pr.checkbox", { ...at, index: -1, text: "", checked: true }],
    ["pr.merge", { ...at, method: "squash", headSha: "abc" }], ["pr.merge", { ...at, method: "octopus", headSha }],
    ["pr.auto-merge", at], ["pr.auto-merge", { ...at, on: false, headSha }],
  ] as const) await expect(run(command, args).next(), `${command} ${JSON.stringify(args).slice(0, 80)}`).rejects.toMatchObject({ code: Code.InvalidArgument });
  expect(invoke).not.toHaveBeenCalled();
  for (const [command, args, given] of [
    ["pr.comment", { ...at, body }, { repo: "org/repo", number: "7", body }],
    ["pr.checkbox", { ...at, index: 0, text: "", checked: true }, { repo: "org/repo", number: "7", index: "0", text: "", checked: "true" }],
    ["pr.auto-merge", { ...at, on: false }, { repo: "org/repo", number: "7", on: "false" }],
    ["pr.auto-merge", { ...at, method: "squash", headSha }, { repo: "org/repo", number: "7", method: "squash", "head-sha": headSha }],
  ] as const) {
    const action = run(command, args);
    // None of these has a result, whatever its command returns.
    expect((await action.next()).value).toEqual({ result: { message: "private" } });
    expect(invoke).toHaveBeenLastCalledWith(command, expect.anything(), given, false, true, expect.anything());
    await action.return?.();
  }
  // thread.archive gives the threads it was done to, in the declared shape.
  const archive = run("thread.archive", { id: "s-1" });
  expect((await archive.next()).value).toEqual({ result: { message: "private", dataJson: JSON.stringify({ done: [], failed: [], deferred: [] }) } });
  expect(invoke).toHaveBeenLastCalledWith("thread.archive", expect.anything(), { id: "s-1", archived: "true" }, false, true, expect.anything());
  await archive.return?.();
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
    expect(apply).toHaveBeenLastCalledWith(opened(title, params), "", {}, false);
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

it("opens a checkout's diff, with nothing said of what the page left out", async () => {
  const { run, apply } = fixture();
  const at = { project: "p-1", worktree: HOME + "/notes" }, params = { project: "p-1", worktree: HOME + "/notes" };
  for (const [args, more] of [
    [{}, {}],
    [{ base: { kind: "merge-base" }, head: { kind: "ref", ref: "HEAD" } }, { base: "", head: "ref:HEAD" }],
    [{ base: { kind: "empty" }, head: { kind: "index" }, path: "./src/a.go" }, { base: "ref:4b825dc642cb6eb9a060e54bf8d69288fbee4904", head: "staged", path: "src/a.go", oldPath: "", seq: expect.any(String) as string }],
  ] as const) {
    const open = run("diff.show", { ...at, ...args });
    expect((await open.next()).value).toEqual({ result: { dataJson: '{"existing":true,"focused":true}' } });
    expect(apply).toHaveBeenLastCalledWith({ op: "open_surface", focus: true, user: false, merge: true, tab: { id: "", kind: "diff", title: "Diff · notes", params: { ...params, ...more } } }, "", {}, false);
    await open.return?.();
  }
  apply.mockClear();
  for (const [args, rawMessage, code] of [
    [{ ...at, worktree: "" }, "expected a project's id and the path of one of its checkouts", Code.InvalidArgument],
    [{ ...at, worktree: HOME }, `the project has no checkout at "${HOME}"`, Code.FailedPrecondition],
    [{ ...at, base: { kind: "ref" } }, 'a side of the kind "ref" needs a ref', Code.InvalidArgument],
    [{ ...at, head: { kind: "ref", ref: "a..b" } }, 'ref "a..b" cannot be a range', Code.InvalidArgument],
    [{ ...at, path: "../a.go" }, 'file "../a.go" must be a path inside the worktree', Code.InvalidArgument],
  ] as const) await expect(run("diff.show", args).next(), rawMessage).rejects.toMatchObject({ rawMessage, code });
  expect(apply).not.toHaveBeenCalled();
});

it("has another app open what a page may read, and only a web address", async () => {
  const { run, submit } = fixture();
  const at = { path: HOME + "/notes", projectId: "p-1", branch: "main" };
  for (const [command, args, title, target] of [
    ["editor.open", { path: "~/notes/a.go", line: 2 }, "Open a.go in editor", at],
    ["editor.open", { path: "~/notes" }, "Open notes in editor", at],
    ["file.reveal", { path: "~/notes/a.go" }, "Open a.go in Finder", at],
    ["url.open", { url: "https://Example.org" }, "Open https://example.org/", { path: "", projectId: "", branch: "" }],
  ] as const) {
    const launch = run(command, args);
    expect((await launch.next()).value).toEqual({ result: {} });
    expect(submit).toHaveBeenLastCalledWith(expect.any(Number), title, expect.objectContaining(target), expect.any(Function), expect.any(Function));
    await launch.return?.();
  }
  submit.mockClear();
  for (const [command, args, rawMessage] of [
    ["editor.open", { path: "~/notes/none" }, `there is nothing at ${HOME}/notes/none`],
    ["editor.open", { path: "~/.ssh/id" }, `keys and Code Foundry's own data may not be read: ${HOME}/.ssh/id`],
    ["file.reveal", { path: "~/.ssh/id" }, `keys and Code Foundry's own data may not be read: ${HOME}/.ssh/id`],
    ["url.open", { url: "file:///etc/hosts" }, "expected an http or https address without a user name or a password"],
  ] as const) await expect(run(command, args).next()).rejects.toMatchObject({ rawMessage });
  expect(submit).not.toHaveBeenCalled();
  submit.mockResolvedValueOnce({ state: GitOpState.FAILED, title: "Open a.go in Finder", summary: "exit 1" });
  await expect(run("file.reveal", { path: "~/notes/a.go" }).next()).rejects.toMatchObject({ rawMessage: "Open a.go in Finder failed: exit 1", code: Code.FailedPrecondition });
});
