// @vitest-environment node
import { create, type MessageInitShape } from "@bufbuild/protobuf";
import { Code, ConnectError } from "@connectrpc/connect";
import { afterEach, expect, it, vi } from "vitest";
import { InvokeCommandRequestSchema } from "../src/gen/codefoundry/v1/command_pb";
import { PageRefSchema } from "../src/gen/codefoundry/v1/data_pb";
import { PageAccessSchema } from "../src/gen/codefoundry/v1/page_pb";
import { EventHub } from "./eventHub";
import { HOME } from "./filesystem";
import { MockClients } from "./clients";
import { MockPages } from "./pages";
import { invokeForPage, pageArgsWithoutPage } from "./pageInvoke";
import { CommandError } from "./errors";
import { ConfirmNeeded, type World } from "./world";

afterEach(() => { vi.useRealTimers(); });

function fixture(more: Partial<World> = {}) {
  const pages = new MockPages();
  const bytes = new TextEncoder().encode("<!-- cf:artifact v1 -->");
  pages.world = { bytesAt: () => bytes, resolve: path => path, kindAt: () => "file", threadExists: () => false, shownBy: () => [] };
  const path = HOME + "/dashboard.html", artifactId = "board";
  let { documentId } = pages.script(path, { artifact: artifactId });
  const invoke = vi.fn((name: string, _ctx: unknown, _args: unknown, yes: boolean | "yes") => {
    if ((name === "pr.revert" || name === "plugin.demo.wipe") && !yes) throw new ConfirmNeeded(name, "Revert", "Revert?", "Revert", {}, "", { digest: "bound" });
    if (name === "plugin.demo.dump") return { message: "dumped", resultJson: JSON.stringify({ all: "x".repeat(3 << 20) }) };
    if (name === "plugin.ghost.hello") throw new CommandError("notfound", 'unknown command "plugin.ghost.hello"');
    return { message: "done", resultJson: name.startsWith("plugin.") ? '{"runs":1,"note":"hi"}' : '{"number":8}' };
  });
  const listCommands = () => [{ name: "plugin.demo.hello" }, { name: "plugin.demo.wipe" }];
  // A plugin's page of prs, in no thread (MockPlugins.pageCaller).
  const plugins = { pageCaller: () => ({ view: "prs/main", check: () => {} }) };
  const world = { pages, events: new EventHub(), invoke, listCommands, threads: new Map(), plugins, ...more } as unknown as World;
  const signal = new AbortController().signal;
  const page = (doc = documentId) => create(PageRefSchema, { page: { case: "html", value: { path, artifactId, documentId: doc ?? "" } } });
  const call = (req: MessageInitShape<typeof InvokeCommandRequestSchema>) => invokeForPage(world, create(InvokeCommandRequestSchema, { page: page(), ...req }), signal);
  const act = (yes = false, number = 7, window = "") => call({ name: "pr.revert", argsJson: JSON.stringify({ repo: "org/repo", number }), gesture: true, yes, window });
  const answer = (requestId: string, allow = true, doc = documentId) => call({ page: page(doc), answer: { requestId, allow } });
  const untrust = () => ({ documentId } = pages.script(path, { trusted: "false" }));
  const fromPlugin = (req: MessageInitShape<typeof InvokeCommandRequestSchema>) =>
    invokeForPage(world, create(InvokeCommandRequestSchema, { page: create(PageRefSchema, { page: { case: "plugin", value: { instance: "i-1", binding: "b-1" } } }), ...req }), signal);
  return { act, answer, call, fromPlugin, invoke, untrust };
}

it("asks, and runs exactly what it asked about on the window's yes, once", async () => {
  const { act, answer, invoke } = fixture();
  const { asked } = await act();
  expect(asked).toMatchObject({ title: "Revert", label: "Revert", caller: 'Page "dashboard.html"' });
  await expect(answer(asked?.id ?? "", true, "another")).rejects.toMatchObject({ code: Code.NotFound });
  expect(await answer(asked?.id ?? "")).toEqual({ message: "done", resultJson: '{"number":8}', exitCode: 0 });
  expect(invoke).toHaveBeenLastCalledWith("pr.revert", expect.anything(), { repo: "org/repo", number: "7", digest: "bound" }, true, true, expect.anything());
  await expect(answer(asked?.id ?? "")).rejects.toMatchObject({ code: Code.NotFound });
  // A yes leaves no gap, and the page's own yes answers the command's question.
  expect((await act()).asked).toBeDefined();
});

it("holds one question a page at a time, and waits 5 s after a no", async () => {
  vi.useFakeTimers();
  const { act, answer } = fixture();
  const { asked } = await act();
  await expect(act()).rejects.toThrow("this action is already in progress");
  await expect(act(false, 8)).rejects.toThrow("this page already has a question open");
  expect(await answer(asked?.id ?? "", false)).toEqual({});
  await expect(act()).rejects.toThrow("ask again in 5 s");
  vi.advanceTimersByTime(5_000);
  expect((await act()).asked).toBeDefined();
});

it("lets a plugin's page ask right after a no, with one question open in each mount", async () => {
  const { fromPlugin } = fixture();
  const revert = (number = 7) => ({ name: "pr.revert", argsJson: JSON.stringify({ repo: "org/repo", number }), gesture: true });
  const mount = (instance: string) => create(PageRefSchema, { page: { case: "plugin", value: { instance, binding: "b-1" } } });
  for (let n = 0; n < 4; n++) {
    const { asked } = await fromPlugin(revert());
    expect(asked, `the question after ${String(n)} noes`).toBeDefined();
    expect(await fromPlugin({ answer: { requestId: asked?.id ?? "", allow: false } })).toEqual({});
  }
  expect((await fromPlugin(revert())).asked).toBeDefined();
  await expect(fromPlugin(revert(8))).rejects.toThrow("this page already has a question open");
  // Two windows on two pull requests of one view ask apart.
  expect((await fromPlugin({ ...revert(8), page: mount("i-2") })).asked).toBeDefined();
});

it("keeps an unanswered question however long the user takes", async () => {
  vi.useFakeTimers();
  const { act, answer } = fixture();
  const { asked } = await act();
  vi.advanceTimersByTime(30 * 60_000);
  expect(await answer(asked?.id ?? "")).toMatchObject({ resultJson: '{"number":8}' });
});

it("keeps a question for a window that comes back within the grace, and ends it after, telling the window", async () => {
  const clients = new MockClients();
  clients.graceMs = 20;
  const closed: Record<string, string>[] = [];
  const emit = (i: { intent?: { case?: string; value?: { name?: string; params?: Record<string, string> } } }) => {
    if (i.intent?.case === "showView" && i.intent.value?.name === "dialog.close") closed.push({ ...i.intent.value.params });
  };
  const { act, answer } = fixture({ clients, emit } as unknown as Partial<World>);
  const leave = clients.join("w1", { visible: true, focused: true });
  const first = (await act(false, 7, "w1")).asked?.id ?? "";
  leave();
  // Its events stream came back under the window's id: the question is there.
  const back = clients.join("w1", { visible: true, focused: true });
  expect(await answer(first)).toMatchObject({ resultJson: '{"number":8}' });
  const second = (await act(false, 7, "w1")).asked?.id ?? "";
  back();
  await vi.waitFor(() => {
    expect(closed).toEqual([{ id: second, window: "w1", said: "The question from dashboard.html closed while this window was away." }]);
  });
  clients.join("w1", { visible: true, focused: true });
  await expect(answer(second)).rejects.toMatchObject({ code: Code.NotFound });
});

it("runs nothing for a page that is no longer trusted", async () => {
  const { act, answer, untrust, invoke } = fixture();
  const { asked } = await act();
  invoke.mockClear();
  untrust();
  await expect(answer(asked?.id ?? "")).rejects.toMatchObject({ code: Code.NotFound });
  await expect(act()).rejects.toMatchObject({ code: Code.PermissionDenied });
  expect(invoke).not.toHaveBeenCalled();
});

it("takes of an act and of an answer only what is theirs", async () => {
  const { call } = fixture();
  for (const req of [
    { answer: { requestId: "pq-1", allow: true }, name: "pr.revert" },
    { answer: { requestId: "pq-1", allow: true }, gesture: true },
    { name: "pr.revert", gesture: true, args: { repo: "org/repo" } },
    { name: "pr.revert", gesture: true, confirmed: true },
    { name: "pr.revert", gesture: true, context: { activeView: "thread" } },
    { name: "pr.revert", gesture: true, argsJson: '{"repo":"org/repo","number":"seven"}' },
  ]) {
    await expect(call(req)).rejects.toMatchObject({ code: Code.InvalidArgument });
  }
  for (const without of [{ gesture: true }, { overPageDialog: true }]) {
    expect(() => { pageArgsWithoutPage(create(InvokeCommandRequestSchema, { name: "dialog.show", ...without })); }).toThrow("settle and over_page_dialog are a page's");
  }
});

it("runs a plugin's command by its name after a click, its JSON as it is, and nothing without one", async () => {
  const { call, invoke, untrust } = fixture();
  const run = (name: string, gesture: boolean, argsJson = '{"note":"hi","dryRun":true,"tags":["a","b"],"ids":[1,2],"gone":null,"none":[]}') => call({ name, argsJson, gesture });
  await expect(run("plugin.demo.hello", false)).rejects.toMatchObject({ code: Code.FailedPrecondition, rawMessage: expect.stringContaining("click or key press") as unknown });
  await expect(run("plugin.ghost.hello", false)).rejects.toThrow('unknown command "plugin.ghost.hello"');
  await expect(run("plugin.ghost.hello", true)).rejects.toThrow('unknown command "plugin.ghost.hello"');
  await expect(run("plugin.new", true)).rejects.toThrow("no action that a page has");
  await expect(run("plugin.demo.hello", true, '["hi"]')).rejects.toMatchObject({ code: Code.InvalidArgument });
  await expect(run("plugin.demo.hello", true, '{"quote":{"file":"x"}}')).rejects.toThrow("quote is a text, a number, a boolean or a list of these");
  await expect(run("plugin.demo.dump", true, "{}")).rejects.toMatchObject({ code: Code.FailedPrecondition, rawMessage: expect.stringContaining("plugin.demo.dump ran") as unknown });
  expect(await run("plugin.demo.hello", true)).toEqual({ message: "done", resultJson: '{"runs":1,"note":"hi"}', exitCode: 0 });
  expect(invoke).toHaveBeenLastCalledWith("plugin.demo.hello", expect.objectContaining({ activeThreadId: "" }), { note: "hi", "dry-run": "true", tags: "a\nb", ids: "1\n2" }, false, true, expect.anything());
  const { asked } = await run("plugin.demo.wipe", true);
  expect(asked?.message).toBe("Revert?");
  untrust();
  invoke.mockClear();
  await expect(run("plugin.demo.hello", false)).rejects.toMatchObject({ code: Code.PermissionDenied });
  await expect(run("plugin.demo.hello", true)).rejects.toMatchObject({ code: Code.PermissionDenied });
  expect(invoke).not.toHaveBeenCalled();
});

it("tells a page whose trust ended what its trust is now, for the window to redraw it", async () => {
  const { act, untrust } = fixture();
  untrust();
  const err = ConnectError.from(await act().catch((e: unknown) => e));
  expect(err.code).toBe(Code.PermissionDenied);
  expect(err.findDetails(PageAccessSchema)).toMatchObject([{ path: HOME + "/dashboard.html", trusted: false }]);
});

it("opens a view of its own plugin for a plugin's page, which names no plugin", async () => {
  const { fromPlugin, invoke } = fixture();
  const open = (args: object) => fromPlugin({ name: "plugin.open", argsJson: JSON.stringify(args), gesture: true });
  await expect(open({ plugin: "other", view: "main" })).rejects.toMatchObject({ code: Code.InvalidArgument });
  await open({ view: "main" });
  expect(invoke).toHaveBeenLastCalledWith("plugin.open", expect.anything(), expect.objectContaining({ plugin: "prs", view: "main" }), false, expect.anything(), expect.anything());
});
