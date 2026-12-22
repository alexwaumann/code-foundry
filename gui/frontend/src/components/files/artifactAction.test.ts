import { Code, ConnectError } from "@connectrpc/connect";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runArtifactAction } from "@/api/artifactActions";
import * as notices from "@/lib/notify";
import { useCommandsStore } from "@/stores/commands";
import { answerConfirm, useConfirmStore } from "@/stores/confirm";
import type { PageHandle } from "./NativePage";
import { ArtifactResources } from "./artifactResources";
import type { ThreadPrompt } from "@/components/plugin/pageAction";

const rpc = vi.hoisted(() => ({ invokeArtifactAction: vi.fn(), approveArtifactAction: vi.fn(), copy: vi.fn(), external: vi.fn() }));
vi.mock("@wailsio/runtime", () => ({ Clipboard: { SetText: rpc.copy } }));
vi.mock("@/api/app", () => ({ openExternal: rpc.external }));
vi.mock("@/api/endpoint", () => ({ daemon: { client: () => Promise.resolve(rpc) } }));
const doc = { path: "/a.html", artifactId: "a", documentId: "d" };
const command = "pr.revert";
const args = { repo: "org/repo", number: 7 };
const request = { type: "cf:view:invoke", command, args, id: 1, version: 1 };
const question = { id: "secret", caller: "HTML artifact", title: "Revert", message: "Revert #7?", label: "Revert", tone: "" };
const reply = (more: object = {}) => ({ result: { message: "", dataJson: "", exitCode: 0, asked: false, ...more } });
const thread = { repo: args.repo, number: args.number, operation: "ask", task: "" };

function open(askThread?: ThreadPrompt) {
  const post = vi.fn(), press = vi.fn(() => 1);
  const session = new ArtifactResources(doc, { post, press } as unknown as PageHandle, vi.fn(), askThread && { prompt: askThread });
  return { session, post, press };
}

function prompt(more: object = {}, result = reply({ dataJson: '{"number":8}' })) {
  let resolve!: () => void, reject!: (reason: unknown) => void;
  const promise = new Promise<void>((yes, no) => { resolve = yes; reject = no; });
  const done = { promise, resolve, reject };
  rpc.invokeArtifactAction.mockImplementation(async function* (_req, { signal }: { signal: AbortSignal }) {
    yield reply({ asked: true, confirmation: { ...question, ...more } });
    if (!signal.aborted) signal.addEventListener("abort", () => { done.resolve(); }, { once: true });
    await done.promise;
    signal.throwIfAborted();
    yield result;
  });
  rpc.approveArtifactAction.mockImplementation(() => { done.resolve(); return Promise.resolve({}); });
  return done;
}

afterEach(() => {
  answerConfirm(false);
  vi.restoreAllMocks();
  vi.resetAllMocks();
});

it("requires presence and routes only the host identity and an offered operation", async () => {
  const { session, post, press } = open();
  press.mockReturnValueOnce(0);
  session.receive(request);
  session.receive({ ...request, command: "thread.remove" });
  session.receive({ ...request, command: "__proto__" });
  session.receive({ ...request, version: 2 });
  expect(post).toHaveBeenCalledTimes(4);
  expect(rpc.invokeArtifactAction).not.toHaveBeenCalled();
  prompt();
  session.receive({ ...request, documentId: "forged", approved: true });
  session.receive(request);
  await vi.waitFor(() => { expect(useConfirmStore.getState().pending).toMatchObject({ guarded: true, caller: question.caller, message: question.message }); });
  expect(rpc.invokeArtifactAction).toHaveBeenCalledExactlyOnceWith({ ...doc, command, argsJson: JSON.stringify(args), yes: false }, expect.anything());
  expect(post).toHaveBeenCalledTimes(4);
  answerConfirm(true);
  await vi.waitFor(() => { expect(post).toHaveBeenCalledTimes(5); });
  expect(rpc.approveArtifactAction).toHaveBeenCalledExactlyOnceWith({ documentId: "d", path: "/a.html", confirmationId: "secret" }, expect.anything());
  expect(post.mock.lastCall?.[0]).toMatchObject({ id: 1, result: { ok: true, data: { number: 8 } } });
  expect(JSON.stringify(post.mock.calls)).not.toContain("secret");
});

it.each(["closed", "cancelled", "declined", "lost", "hidden"] as const)("withdraws a %s prompt and never retries a write", async reason => {
  const { session, post } = open();
  const done = prompt();
  session.receive(request);
  await vi.waitFor(() => { expect(useConfirmStore.getState().pending).toBeTruthy(); });
  switch (reason) {
    case "closed": session.close(); break;
    case "hidden": session.setHidden(true, true); break;
    case "cancelled": session.receive({ type: "cf:view:cancelInvoke", id: 1 }); break;
    case "declined": answerConfirm(false); break;
    case "lost": done.reject(new ConnectError("refused", Code.PermissionDenied)); break;
  }
  await vi.waitFor(() => { expect(useConfirmStore.getState().pending).toBeNull(); });
  answerConfirm(true);
  expect(rpc.invokeArtifactAction).toHaveBeenCalledOnce();
  expect(rpc.approveArtifactAction).not.toHaveBeenCalled();
  if (reason === "closed" || reason === "cancelled") expect(post).not.toHaveBeenCalled();
  else await vi.waitFor(() => { expect(post.mock.calls[0]?.[0]).toMatchObject({ id: 1, result: { ok: false, code: { declined: "declined", hidden: "cancelled", lost: "untrusted" }[reason] } }); });
});

it("hands the page's yes to the daemon, and asks what the daemon asks all the same", async () => {
  const { session, post, press } = open();
  press.mockReturnValueOnce(0);
  session.receive({ ...request, yes: true });
  expect(rpc.invokeArtifactAction).not.toHaveBeenCalled();
  rpc.invokeArtifactAction.mockReturnValueOnce((async function* () { yield await Promise.resolve(reply({ dataJson: '{"number":8}' })); })());
  session.receive({ ...request, yes: true });
  await vi.waitFor(() => { expect(post).toHaveBeenCalledTimes(2); });
  expect(rpc.invokeArtifactAction).toHaveBeenCalledExactlyOnceWith({ ...doc, command, argsJson: JSON.stringify(args), yes: true }, expect.anything());
  expect(post.mock.lastCall?.[0]).toMatchObject({ id: 1, result: { ok: true, data: { number: 8 } } });
  expect(useConfirmStore.getState().pending).toBeNull();

  prompt();
  session.receive({ ...request, id: 2, yes: "true" });
  await vi.waitFor(() => { expect(useConfirmStore.getState().pending).toMatchObject({ message: question.message }); });
  expect(rpc.invokeArtifactAction).toHaveBeenLastCalledWith(expect.objectContaining({ yes: false }), expect.anything());
});

it("treats a lost result as an error without replaying the command", async () => {
  rpc.invokeArtifactAction.mockReturnValue({ [Symbol.asyncIterator]: () => ({ next: () => Promise.resolve({ done: true }) }) });
  await expect(runArtifactAction(doc, { command, argsJson: "{}", yes: false }, new AbortController().signal, vi.fn())).rejects.toThrow("without a result");
  expect(rpc.invokeArtifactAction).toHaveBeenCalledOnce();
});

it("keeps PR thread decisions in the host and waits for the daemon", async () => {
  const ask = vi.fn<ThreadPrompt>(async (_intent, _signal, check) => { await check(); return "done"; });
  const { session, post } = open(ask);
  prompt({ thread, caller: "private" }, reply());
  session.receive({ ...request, command: "pr.thread.ask" });
  await vi.waitFor(() => { expect(post).toHaveBeenCalledOnce(); });
  expect(ask.mock.calls[0]?.[0]).toEqual({ operation: "ask", caller: "private", pr: { slug: args.repo, number: 7 } });
  expect(rpc.approveArtifactAction).toHaveBeenCalledExactlyOnceWith({ documentId: "d", path: "/a.html", confirmationId: "secret" }, expect.anything());
  expect(post.mock.calls[0]?.[0]).toMatchObject({ result: { ok: true, data: null } });
  expect(JSON.stringify(post.mock.calls)).not.toMatch(/secret|private/);
});

it("withdraws the host chooser when the page loses its trust before the decision", async () => {
  const ask = vi.fn<ThreadPrompt>((_intent, signal) => new Promise(resolve => {
    signal.addEventListener("abort", () => { resolve("cancelled"); });
  }));
  const { session, post } = open(ask);
  const pending = prompt({ thread, caller: "private" }, reply());
  session.receive({ ...request, command: "pr.thread.link" });
  await vi.waitFor(() => { expect(ask).toHaveBeenCalledOnce(); });
  pending.reject(new ConnectError("refused", Code.PermissionDenied));
  await vi.waitFor(() => { expect(ask.mock.calls[0]?.[1].aborted).toBe(true); });
  expect(post.mock.calls[0]?.[0]).toMatchObject({ result: { ok: false, code: "untrusted" } });
  expect(rpc.approveArtifactAction).not.toHaveBeenCalled();
});

it("does what the daemon leaves to the window, and the page learns only that it is done", async () => {
  const url = "https://github.com/org/repo/pull/7";
  const { session, post } = open();
  rpc.invokeArtifactAction.mockImplementation(async function* ({ command: name }: { command: string }) {
    yield await Promise.resolve(reply({ handover: { value: { case: name === "pr.link.copy" ? "copy" : "openUrl", value: url } } }));
  });
  session.receive({ ...request, command: "pr.link.copy" });
  await vi.waitFor(() => { expect(post).toHaveBeenCalledOnce(); });
  expect(rpc.copy).toHaveBeenCalledExactlyOnceWith(url);
  expect(rpc.external).not.toHaveBeenCalled();
  session.receive({ ...request, command: "pr.github.open", id: 2 });
  await vi.waitFor(() => { expect(post).toHaveBeenCalledTimes(2); });
  expect(rpc.external).toHaveBeenCalledExactlyOnceWith(url);
  for (const [message] of post.mock.calls) expect(message).toMatchObject({ result: { ok: true, data: null } });
  expect(JSON.stringify(post.mock.calls)).not.toContain(url);
});

it.each([
  ["tells a page that its own tab has covered how that went", "file.open", {}, { ok: true, data: null }],
  ["asks nothing for a page that is covered by now", "pr.link.open", { asked: true, confirmation: question }, { ok: false, code: "cancelled" }],
  ["opens nothing for a page that is covered by now", "pr.github.open", { handover: { value: { case: "openUrl", value: "https://github.com" } } }, { ok: false, code: "cancelled" }],
  ["does not wait for a change of a page that is covered", "pr.close", {}, { ok: false, code: "cancelled" }],
])("%s", async (_name, name, more, result) => {
  const { session, post } = open();
  let answer!: () => void;
  const answered = new Promise<void>(resolve => { answer = resolve; });
  rpc.invokeArtifactAction.mockImplementation(async function* () {
    await answered;
    yield reply(more);
    await new Promise(() => {});
  });
  session.receive({ ...request, command: name });
  await vi.waitFor(() => { expect(rpc.invokeArtifactAction).toHaveBeenCalledOnce(); });
  session.setHidden(true, true);
  answer();
  await vi.waitFor(() => { expect(post).toHaveBeenCalledOnce(); });
  expect(post.mock.calls[0]?.[0]).toMatchObject({ id: 1, result });
  expect(useConfirmStore.getState().pending).toBeNull();
  expect(rpc.external).not.toHaveBeenCalled();
});

describe.each(["hidden", "closed"])("a page that is %s", where => {
  const leave = (session: ArtifactResources) => { if (where === "closed") session.close(); else session.setHidden(true, true); };

  it.each([
    ["refused", { level: "error", title: "Revert Pull Request failed", description: "the branch is protected" }],
    ["done", { level: "success", title: "Reverted #7" }],
    ["done without a word", null],
    ["refused, and of no command", { level: "error", title: "An action of a.html failed", description: "the branch is protected" }],
  ] as const)("goes on with an action that the user agreed to, and says how it ended: %s", async (how, told) => {
    const notice = vi.spyOn(notices, "notify").mockReturnValue("");
    useCommandsStore.setState({ commands: how.endsWith("command") ? [] : [{ name: command, title: "Revert Pull Request" } as never] });
    const { session, post } = open();
    let end!: () => void;
    const ended = new Promise<void>(resolve => { end = resolve; });
    let signal: AbortSignal | undefined;
    rpc.invokeArtifactAction.mockImplementation(async function* (_req, options: { signal: AbortSignal }) {
      ({ signal } = options);
      yield reply({ asked: true, confirmation: question });
      await ended;
      if (how.startsWith("refused")) throw new ConnectError("the branch is protected", Code.FailedPrecondition);
      yield reply({ message: how === "done" ? "Reverted #7" : "" });
    });
    rpc.approveArtifactAction.mockResolvedValue({});
    session.receive(request);
    await vi.waitFor(() => { expect(useConfirmStore.getState().pending).toBeTruthy(); });
    answerConfirm(true);
    await vi.waitFor(() => { expect(rpc.approveArtifactAction).toHaveBeenCalledOnce(); });
    leave(session);
    expect(signal?.aborted).toBe(false);
    const heard = post.mock.calls.length;
    expect(heard).toBe(where === "hidden" ? 1 : 0);
    end();
    await vi.waitFor(() => { expect(signal?.aborted).toBe(true); });
    await new Promise(resolve => { setTimeout(resolve, 0); });
    expect(notice.mock.calls).toEqual(told ? [[told]] : []);
    expect(post).toHaveBeenCalledTimes(heard);
  });

  it("takes its open question back and says nothing", async () => {
    const notice = vi.spyOn(notices, "notify").mockReturnValue("");
    const { session } = open();
    prompt();
    session.receive(request);
    await vi.waitFor(() => { expect(useConfirmStore.getState().pending).toBeTruthy(); });
    leave(session);
    await vi.waitFor(() => { expect(useConfirmStore.getState().pending).toBeNull(); });
    await new Promise(resolve => { setTimeout(resolve, 0); });
    expect(rpc.approveArtifactAction).not.toHaveBeenCalled();
    expect(notice).not.toHaveBeenCalled();
  });
});

it("tells the page why its action failed", async () => {
  const { session, post } = open();
  rpc.invokeArtifactAction.mockReturnValue({ [Symbol.asyncIterator]: () => ({
    next: () => Promise.reject(new ConnectError("the branch is protected", Code.FailedPrecondition)),
  }) });
  session.receive(request);
  await vi.waitFor(() => { expect(post).toHaveBeenCalledOnce(); });
  expect(post.mock.calls[0]?.[0]).toMatchObject({ id: 1, result: { ok: false, code: "unavailable", error: "the branch is protected" } });
});

it("runs several actions from one click, and takes the user's yes as another and the no as the end", async () => {
  const { session, post, press } = open();
  const go = (id: number, at = 0) => {
    press.mockReturnValue(at);
    session.receive({ ...request, id, args: { ...args, number: id } });
  };
  const answered = (id: number, result: object) => vi.waitFor(() => { expect(post.mock.calls.map(c => c[0] as object)).toContainEqual(expect.objectContaining({ id, result: expect.objectContaining(result) as object })); });
  rpc.invokeArtifactAction.mockImplementation(async function* () { yield await Promise.resolve(reply({ dataJson: "{}" })); });
  go(1, 5);
  go(2, 5);
  await answered(1, { ok: true });
  await answered(2, { ok: true });
  prompt();
  go(3);
  await vi.waitFor(() => { expect(useConfirmStore.getState().pending).toBeTruthy(); });
  answerConfirm(true);
  await answered(3, { ok: true });
  prompt();
  go(4);
  await vi.waitFor(() => { expect(useConfirmStore.getState().pending).toBeTruthy(); });
  answerConfirm(false);
  await answered(4, { code: "declined" });
  go(5);
  await answered(5, { code: "gesture" });
  go(6, 5);
  await answered(6, { code: "gesture" });
  expect(rpc.invokeArtifactAction).toHaveBeenCalledTimes(4);
});
