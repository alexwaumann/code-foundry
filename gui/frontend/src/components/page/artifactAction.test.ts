import { Code, ConnectError } from "@connectrpc/connect";
import { timestampFromMs } from "@bufbuild/protobuf/wkt";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as notices from "@/lib/notify";
import { useCommandsStore } from "@/stores/commands";
import { answerConfirm, useConfirmStore } from "@/stores/confirm";
import type { PageHandle } from "./NativePage";
import { ArtifactResources } from "./artifactResources";
import type { ThreadPrompt } from "@/components/plugin/pageAction";

// CommandService.Invoke: a page's act names the page with the gesture, and the window's answer names the page and the question.
interface Call { name?: string; argsJson?: string; gesture?: boolean; yes?: boolean; page?: unknown; context?: { activeThreadId: string }; answer?: { requestId: string; allow: boolean } }
const rpc = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@/api/endpoint", () => ({ daemon: { client: () => Promise.resolve(rpc) } }));
const doc = { path: "/a.html", artifactId: "a", documentId: "d" };
const page = { page: { case: "html", value: doc } };
const command = "pr.revert";
const args = { repo: "org/repo", number: 7 };
const request = { type: "cf:view:invoke", command, args, id: 1, version: 1 };
const question = { id: "secret", caller: "HTML artifact", title: "Revert", message: "Revert #7?", label: "Revert", tone: "" };
const asks = (more: object = {}) => ({ asked: { ...question, expiresAt: timestampFromMs(Date.now() + 120_000), ...more } });
const done = (more: object = {}) => ({ message: "", resultJson: "", exitCode: 0, ...more });
const thread = { repo: args.repo, number: args.number, operation: "task", task: "ask" };
const calls = () => rpc.invoke.mock.calls.map(([c]) => c as Call);
const acts = () => calls().filter((c) => c.gesture);
const answers = () => calls().flatMap((c) => c.answer ? [c.answer] : []);

function open(askThread?: ThreadPrompt) {
  const post = vi.fn(), press = vi.fn(() => 1);
  const session = new ArtifactResources(doc, { post, press } as unknown as PageHandle, vi.fn(), askThread && { prompt: askThread });
  return { session, post, press };
}

/** The daemon asks before the act, and answers a yes with `result`, or throws it when it is an error. */
function prompt(more: object = {}, result: object = done({ resultJson: '{"number":8}' })) {
  rpc.invoke.mockImplementation((c: Call) => {
    if (c.gesture) return Promise.resolve(asks(more));
    if (!c.answer?.allow) return Promise.resolve({});
    return result instanceof Error ? Promise.reject(result) : Promise.resolve(result);
  });
}

afterEach(() => {
  answerConfirm(false);
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.resetAllMocks();
});

it("requires presence and routes only the host identity and an offered operation", async () => {
  const { session, post, press } = open();
  press.mockReturnValueOnce(0);
  session.receive(request);
  session.receive({ ...request, command: "thread.wait" });
  session.receive({ ...request, command: "__proto__" });
  session.receive({ ...request, version: 2 });
  expect(post).toHaveBeenCalledTimes(4);
  expect(rpc.invoke).not.toHaveBeenCalled();
  prompt();
  session.receive({ ...request, documentId: "forged", approved: true });
  session.receive(request);
  await vi.waitFor(() => { expect(useConfirmStore.getState().pending).toMatchObject({ guarded: true, caller: question.caller, message: question.message }); });
  expect(acts()).toEqual([{ name: command, page, argsJson: JSON.stringify(args), gesture: true, yes: false, context: { activeThreadId: "" } }]);
  expect(post).toHaveBeenCalledTimes(4);
  answerConfirm(true);
  await vi.waitFor(() => { expect(post).toHaveBeenCalledTimes(5); });
  expect(calls().at(-1)).toEqual({ page, answer: { requestId: "secret", allow: true } });
  expect(post.mock.lastCall?.[0]).toMatchObject({ id: 1, result: { ok: true, data: { number: 8 } } });
  expect(JSON.stringify(post.mock.calls)).not.toContain("secret");
});

it("runs an action in the thread the window says the page is of, never one the page names", async () => {
  const post = vi.fn();
  const session = new ArtifactResources(doc, { post, press: () => 1 } as unknown as PageHandle, vi.fn(), { thread: "s-1" });
  rpc.invoke.mockResolvedValue(done());
  session.receive({ ...request, threadId: "s-2", thread: "s-2" });
  await vi.waitFor(() => { expect(post).toHaveBeenCalled(); });
  expect(acts()).toEqual([expect.objectContaining({ name: command, context: { activeThreadId: "s-1" } })]);
});

it.each(["closed", "cancelled", "declined", "hidden"] as const)("withdraws a %s prompt and never retries a write", async reason => {
  const { session, post } = open();
  prompt();
  session.receive(request);
  await vi.waitFor(() => { expect(useConfirmStore.getState().pending).toBeTruthy(); });
  switch (reason) {
    case "closed": session.close(); break;
    case "hidden": session.setHidden(true, true); break;
    case "cancelled": session.receive({ type: "cf:view:cancelInvoke", id: 1 }); break;
    case "declined": answerConfirm(false); break;
  }
  await vi.waitFor(() => { expect(useConfirmStore.getState().pending).toBeNull(); });
  answerConfirm(true);
  // The daemon lets go of the question now, as a no, rather than at its time.
  await vi.waitFor(() => { expect(answers()).toEqual([{ requestId: "secret", allow: false }]); });
  expect(acts()).toHaveLength(1);
  if (reason === "closed" || reason === "cancelled") expect(post).not.toHaveBeenCalled();
  else await vi.waitFor(() => { expect(post.mock.calls[0]?.[0]).toMatchObject({ id: 1, result: { ok: false, code: { declined: "declined", hidden: "cancelled" }[reason] } }); });
});

it("takes the dialog down when the daemon lets go of the question, and tells the page it timed out", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  const { session, post } = open();
  rpc.invoke.mockImplementation((c: Call) => Promise.resolve(c.gesture ? asks({ expiresAt: timestampFromMs(Date.now() + 1000) }) : {}));
  session.receive(request);
  await vi.waitFor(() => { expect(useConfirmStore.getState().pending).toBeTruthy(); });
  vi.advanceTimersByTime(1000);
  await vi.waitFor(() => { expect(post).toHaveBeenCalledOnce(); });
  expect(post.mock.calls[0]?.[0]).toMatchObject({ id: 1, result: { ok: false, code: "timeout" } });
  expect(useConfirmStore.getState().pending).toBeNull();
  // The daemon has let go of it already.
  expect(answers()).toEqual([]);
});

it.each([
  ["the question", false],
  ["the question asked again after a yes", true],
])("runs a yes to %s to its end, however long past the question's time it takes", async (_name, again) => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  const { session, post } = open();
  let finish!: () => void;
  const ran = new Promise<void>(resolve => { finish = resolve; });
  let signal: AbortSignal | undefined;
  const soon = () => ({ expiresAt: timestampFromMs(Date.now() + 1000) });
  rpc.invoke.mockImplementation(async (c: Call, options: { signal: AbortSignal }) => {
    if (c.gesture) return asks(soon());
    if (again && c.answer?.requestId === "secret") return asks({ id: "again", message: "Revert #7 now?", ...soon() });
    ({ signal } = options);
    await ran;
    return done({ resultJson: '{"number":8}' });
  });
  session.receive(request);
  await vi.waitFor(() => { expect(useConfirmStore.getState().pending).toBeTruthy(); });
  answerConfirm(true);
  if (again) {
    await vi.waitFor(() => { expect(useConfirmStore.getState().pending).toMatchObject({ message: "Revert #7 now?" }); });
    answerConfirm(true);
  }
  await vi.waitFor(() => { expect(signal).toBeDefined(); });
  // The question's time goes by while what the yes runs is under way.
  vi.advanceTimersByTime(3 * 60_000);
  expect(signal?.aborted).toBe(false);
  expect(post).not.toHaveBeenCalled();
  finish();
  await vi.waitFor(() => { expect(post).toHaveBeenCalledOnce(); });
  expect(post.mock.calls[0]?.[0]).toMatchObject({ id: 1, result: { ok: true, data: { number: 8 } } });
});

it("asks again when what the user said yes to has changed, and runs only on the second yes", async () => {
  const { session, post } = open();
  rpc.invoke.mockImplementation((c: Call) => Promise.resolve(
    c.gesture ? asks() : c.answer?.requestId === "secret" ? asks({ id: "again", message: "Revert #7 now?" }) : done({ resultJson: '{"number":8}' })));
  session.receive(request);
  await vi.waitFor(() => { expect(useConfirmStore.getState().pending).toMatchObject({ message: question.message }); });
  answerConfirm(true);
  await vi.waitFor(() => { expect(useConfirmStore.getState().pending).toMatchObject({ message: "Revert #7 now?" }); });
  expect(post).not.toHaveBeenCalled();
  answerConfirm(true);
  await vi.waitFor(() => { expect(post).toHaveBeenCalledOnce(); });
  expect(answers()).toEqual([{ requestId: "secret", allow: true }, { requestId: "again", allow: true }]);
  expect(post.mock.calls[0]?.[0]).toMatchObject({ id: 1, result: { ok: true, data: { number: 8 } } });
});

it("says that the page is no longer trusted when the yes finds it so, and runs nothing", async () => {
  const { session, post } = open();
  prompt({}, new ConnectError("refused", Code.PermissionDenied));
  session.receive(request);
  await vi.waitFor(() => { expect(useConfirmStore.getState().pending).toBeTruthy(); });
  answerConfirm(true);
  await vi.waitFor(() => { expect(post).toHaveBeenCalledOnce(); });
  expect(post.mock.calls[0]?.[0]).toMatchObject({ id: 1, result: { ok: false, code: "untrusted" } });
});

it("hands the page's yes to the daemon, and asks what the daemon asks all the same", async () => {
  const { session, post, press } = open();
  press.mockReturnValueOnce(0);
  session.receive({ ...request, yes: true });
  expect(rpc.invoke).not.toHaveBeenCalled();
  rpc.invoke.mockResolvedValueOnce(done({ resultJson: '{"number":8}' }));
  session.receive({ ...request, yes: true });
  await vi.waitFor(() => { expect(post).toHaveBeenCalledTimes(2); });
  expect(acts()).toEqual([expect.objectContaining({ name: command, argsJson: JSON.stringify(args), yes: true })]);
  expect(post.mock.lastCall?.[0]).toMatchObject({ id: 1, result: { ok: true, data: { number: 8 } } });
  expect(useConfirmStore.getState().pending).toBeNull();

  prompt();
  session.receive({ ...request, id: 2, yes: "true" });
  await vi.waitFor(() => { expect(useConfirmStore.getState().pending).toMatchObject({ message: question.message }); });
  expect(acts().at(-1)).toMatchObject({ yes: false });
});

it("keeps PR thread decisions in the host and waits for the daemon", async () => {
  const ask = vi.fn<ThreadPrompt>(async (_intent, _signal, check) => { await check(); return "done"; });
  const { session, post } = open(ask);
  prompt({ thread, caller: "private" }, done());
  session.receive({ ...request, command: "pr.task" });
  await vi.waitFor(() => { expect(post).toHaveBeenCalledOnce(); });
  expect(ask.mock.calls[0]?.[0]).toEqual({ operation: "ask", caller: "private", pr: { slug: args.repo, number: 7 } });
  expect(answers()).toEqual([{ requestId: "secret", allow: true }]);
  expect(post.mock.calls[0]?.[0]).toMatchObject({ result: { ok: true, data: null } });
  expect(JSON.stringify(post.mock.calls)).not.toMatch(/secret|private/);
});

it("sends one yes for a pick tried again after the app's part failed", async () => {
  // The first run fails and the user picks again: the second pick runs only the app's part.
  const ask = vi.fn<ThreadPrompt>(async (_intent, _signal, check) => {
    await Promise.all([check(), check()]);
    await check();
    return "done";
  });
  const { session, post } = open(ask);
  prompt({ thread, caller: "private" }, done({ resultJson: '{"number":8}' }));
  session.receive({ ...request, command: "pr.task" });
  await vi.waitFor(() => { expect(post).toHaveBeenCalledOnce(); });
  expect(answers()).toEqual([{ requestId: "secret", allow: true }]);
  expect(post.mock.calls[0]?.[0]).toMatchObject({ result: { ok: true, data: { number: 8 } } });
});

it("sends the yes again for a pick tried again after the yes itself failed", async () => {
  const ask = vi.fn<ThreadPrompt>(async (_intent, _signal, check) => {
    await check().catch(() => undefined);
    await check();
    return "done";
  });
  const { session, post } = open(ask);
  let first = true;
  rpc.invoke.mockImplementation((c: Call) => {
    if (c.gesture) return Promise.resolve(asks({ thread, caller: "private" }));
    if (first) {
      first = false;
      return Promise.reject(new ConnectError("the daemon went away", Code.Unavailable));
    }
    return Promise.resolve(done());
  });
  session.receive({ ...request, command: "pr.task" });
  await vi.waitFor(() => { expect(post).toHaveBeenCalledOnce(); });
  expect(answers()).toEqual([{ requestId: "secret", allow: true }, { requestId: "secret", allow: true }]);
  expect(post.mock.calls[0]?.[0]).toMatchObject({ result: { ok: true, data: null } });
});

it("withdraws the host chooser when the page goes before the decision", async () => {
  const ask = vi.fn<ThreadPrompt>((_intent, signal) => new Promise(resolve => {
    signal.addEventListener("abort", () => { resolve("cancelled"); });
  }));
  const { session, post } = open(ask);
  prompt({ thread, caller: "private" }, done());
  session.receive({ ...request, command: "thread.pr.link" });
  await vi.waitFor(() => { expect(ask).toHaveBeenCalledOnce(); });
  session.setHidden(true, true);
  await vi.waitFor(() => { expect(ask.mock.calls[0]?.[1].aborted).toBe(true); });
  await vi.waitFor(() => { expect(answers()).toEqual([{ requestId: "secret", allow: false }]); });
  expect(post.mock.calls[0]?.[0]).toMatchObject({ result: { ok: false, code: "cancelled" } });
});

it.each([
  ["tells a page that its own tab has covered how that went", "file.open", done(), { ok: true, data: null }],
  ["asks nothing for a page that is covered by now", "pr.revert", asks(), { ok: false, code: "cancelled" }],
  ["does not wait for a change of a page that is covered", "pr.close", done(), { ok: false, code: "cancelled" }],
])("%s", async (_name, name, reply, result) => {
  const { session, post } = open();
  let answer!: () => void;
  const answered = new Promise<void>(resolve => { answer = resolve; });
  rpc.invoke.mockImplementation(async (c: Call) => {
    if (!c.gesture) return {};
    await answered;
    return reply;
  });
  session.receive({ ...request, command: name });
  await vi.waitFor(() => { expect(acts()).toHaveLength(1); });
  session.setHidden(true, true);
  answer();
  await vi.waitFor(() => { expect(post).toHaveBeenCalledOnce(); });
  expect(post.mock.calls[0]?.[0]).toMatchObject({ id: 1, result });
  expect(useConfirmStore.getState().pending).toBeNull();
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
    rpc.invoke.mockImplementation(async (c: Call, options: { signal: AbortSignal }) => {
      if (c.gesture) return asks();
      ({ signal } = options);
      await ended;
      if (how.startsWith("refused")) throw new ConnectError("the branch is protected", Code.FailedPrecondition);
      return done({ message: how === "done" ? "Reverted #7" : "" });
    });
    session.receive(request);
    await vi.waitFor(() => { expect(useConfirmStore.getState().pending).toBeTruthy(); });
    answerConfirm(true);
    await vi.waitFor(() => { expect(answers()).toEqual([{ requestId: "secret", allow: true }]); });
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
    await vi.waitFor(() => { expect(answers()).toEqual([{ requestId: "secret", allow: false }]); });
    expect(notice).not.toHaveBeenCalled();
  });
});

it("tells the page why its action failed, and runs it once", async () => {
  const { session, post } = open();
  rpc.invoke.mockRejectedValue(new ConnectError("the branch is protected", Code.FailedPrecondition));
  session.receive(request);
  await vi.waitFor(() => { expect(post).toHaveBeenCalledOnce(); });
  expect(post.mock.calls[0]?.[0]).toMatchObject({ id: 1, result: { ok: false, code: "unavailable", error: "the branch is protected" } });
  expect(rpc.invoke).toHaveBeenCalledOnce();
});

it("runs several actions from one click, and takes the user's yes as another and the no as the end", async () => {
  const { session, post, press } = open();
  const go = (id: number, at = 0) => {
    press.mockReturnValue(at);
    session.receive({ ...request, id, args: { ...args, number: id } });
  };
  const answered = (id: number, result: object) => vi.waitFor(() => { expect(post.mock.calls.map(c => c[0] as object)).toContainEqual(expect.objectContaining({ id, result: expect.objectContaining(result) as object })); });
  rpc.invoke.mockResolvedValue(done({ resultJson: "{}" }));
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
  expect(acts()).toHaveLength(4);
});
