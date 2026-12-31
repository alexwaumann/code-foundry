import { Code, ConnectError } from "@connectrpc/connect";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { actPage, answerPage } from "@/api/pageAct";
import { pageCallMs, readPluginPage } from "@/api/plugin";
import { callMs } from "@/api/pageOperations";
import { CommandFailedSchema } from "@/gen/codefoundry/v1/command_pb";
import { notify } from "@/lib/notify";
import { closeAsked } from "@/stores/askedDialog";
import { answerConfirm, requestConfirm, useConfirmStore } from "@/stores/confirm";
import { useHealthStore } from "@/stores/health";
import { isUnheld, markUnheld } from "@/stores/pageUnheld";
import { asks, did } from "@/test/pageActFake";
import { layoutOf, pane, seedLayout, space, tab } from "@/test/shellLayout";
import { followRevert, runFrontendCall } from "./frontendAction";
import { PageGesture } from "./pageGesture";

vi.mock("@/api/events", async (orig) => ({ ...(await orig<typeof import("@/api/events")>()), currentClientId: () => "w1" }));
vi.mock("@/lib/notify", () => ({ notify: vi.fn() }));
vi.mock("@/api/plugin", async (orig) => ({ ...(await orig<typeof import("@/api/plugin")>()), readPluginPage: vi.fn() }));
vi.mock("@/api/pageAct", async orig => ({ ...(await orig<typeof import("@/api/pageAct")>()), actPage: vi.fn(), answerPage: vi.fn() }));
const act = vi.mocked(actPage), answer = vi.mocked(answerPage), read = vi.mocked(readPluginPage);
const req = { instance: "board", binding: "bound", command: "pr.merge", argsJson: "{}", version: 2, readOnly: false };
const page = { page: { case: "plugin", value: { instance: "board", binding: "bound", version: 2n, tabId: "" } } };
const told = { ok: true, message: "Merged", data: null };
const question = { id: "once", caller: "Review board", title: "Merge", message: "Merge #2?", detail: "", label: "Merge this", tone: "success" };
// The daemon's failure of a call, with its page error code.
const failedWith = (code: string) => new ConnectError(code, Code.FailedPrecondition, undefined, [{ desc: CommandFailedSchema, value: { command: "pr.merge", code } }]);
// The answers the window sent, as [id, allow].
const answers = () => answer.mock.calls.map(([, id, allow]) => [id, allow]);

beforeEach(() => {
  useHealthStore.setState({ status: "ok", health: { pid: 1, version: "", uptimeSeconds: 1 }, error: null });
  act.mockReset().mockResolvedValue(asks(question));
  answer.mockReset().mockImplementation((_page, _id, allow) => Promise.resolve(allow ? did("Merged") : did()));
  read.mockReset();
  vi.mocked(notify).mockReset();
});
afterEach(() => {
  answerConfirm(false);
  vi.useRealTimers();
});

it("acts for the page it names, and answers the question that the act asked, each within the act's time", async () => {
  const action = runFrontendCall({ ...req, yes: true }, new AbortController().signal);
  await vi.waitFor(() => {
    expect(useConfirmStore.getState().pending).toMatchObject({
      guarded: true, caller: question.caller, message: question.message, confirmLabel: question.label, tone: "success",
    });
  });
  // The window gives up where the daemon's limit is, for a command that does not heed it, and the yes has the whole time again.
  const timeoutMs = pageCallMs("pr.merge", callMs);
  expect(act).toHaveBeenCalledExactlyOnceWith(page, "pr.merge", "{}", expect.objectContaining({ threadId: "", yes: true, timeoutMs }));
  answerConfirm(true);
  expect(await action).toEqual(told);
  expect(answer).toHaveBeenCalledExactlyOnceWith(page, "once", true, expect.objectContaining({ timeoutMs }));
});

it("asks a question with its detail as the title over the detail", async () => {
  act.mockReset().mockResolvedValue(asks({ ...question, id: "detailed", message: "Merge #2 into main?", detail: "Its branch is deleted." }));
  const action = runFrontendCall(req, new AbortController().signal);
  await vi.waitFor(() => {
    expect(useConfirmStore.getState().pending).toMatchObject({ title: "Merge #2 into main?", message: "Its branch is deleted.", confirmLabel: question.label });
  });
  answerConfirm(false);
  await action;
});

it("reports a declined confirmation and lets go of the question", async () => {
  const action = runFrontendCall(req, new AbortController().signal);
  await vi.waitFor(() => { expect(useConfirmStore.getState().pending).toBeTruthy(); });
  answerConfirm(false);
  expect(await action).toMatchObject({ ok: false, code: "declined" });
  expect(answers()).toEqual([["once", false]]);
});

it("withdraws a queued prompt without dismissing another window action", async () => {
  const other = requestConfirm({ title: "Other", message: "Keep?", confirmLabel: "Keep" });
  const controller = new AbortController();
  const action = runFrontendCall(req, controller.signal);
  await vi.waitFor(() => { expect(act).toHaveBeenCalled(); });
  await Promise.resolve();
  controller.abort();
  expect(await action).toMatchObject({ ok: false, code: "cancelled" });
  expect(useConfirmStore.getState().pending?.title).toBe("Other");
  answerConfirm(true);
  expect(await other).toBe(true);
  expect(useConfirmStore.getState().pending).toBeNull();
  expect(answers()).toEqual([["once", false]]);
});

it("asks first about text that only a page holds in the tab its act closes, its own too: Keep editing ends it unsent", async () => {
  await seedLayout(layoutOf([space(pane("p-1", [tab("t-v", "plugin.fv.file", "", { name: "notes.txt" })]), "p-1", { id: "sp-a", name: "Main" })], 1));
  const unmark = markUnheld("t-v");
  try {
    const close = { ...req, command: "tab.close", argsJson: JSON.stringify({ tab: ["t-v"] }), tabId: "t-v" };
    const kept = runFrontendCall(close, new AbortController().signal);
    await vi.waitFor(() => { expect(useConfirmStore.getState().pending?.title).toBe("Discard your text in notes.txt?"); });
    answerConfirm(false);
    expect(await kept).toMatchObject({ ok: false, code: "declined" });
    expect(act).not.toHaveBeenCalled();
    act.mockResolvedValue(did("closed"));
    const closed = runFrontendCall(close, new AbortController().signal);
    await vi.waitFor(() => { expect(useConfirmStore.getState().pending?.title).toBe("Discard your text in notes.txt?"); });
    answerConfirm(true);
    expect(await closed).toMatchObject({ ok: true });
    expect(act).toHaveBeenCalledOnce();
  } finally {
    unmark();
  }
});

// That question is about text in the window, which a daemon that goes does not take with it. The
// act is sent only after the yes: a daemon still gone fails it by itself, and nothing was dropped.
it("keeps the question about text that only a page holds when the daemon goes, and a yes then fails with the call, the text kept", async () => {
  await seedLayout(layoutOf([space(pane("p-1", [tab("t-v", "plugin.fv.file", "", { name: "notes.txt" })]), "p-1", { id: "sp-a", name: "Main" })], 1));
  const unmark = markUnheld("t-v");
  try {
    act.mockReset().mockRejectedValue(new TypeError("Load failed"));
    const close = { ...req, command: "tab.close", argsJson: JSON.stringify({ tab: ["t-v"] }), tabId: "t-v" };
    const action = runFrontendCall(close, new AbortController().signal);
    await vi.waitFor(() => { expect(useConfirmStore.getState().pending?.title).toBe("Discard your text in notes.txt?"); });
    useHealthStore.setState({ status: "error" });
    expect(useConfirmStore.getState().pending?.title).toBe("Discard your text in notes.txt?");
    expect(act).not.toHaveBeenCalled();
    answerConfirm(true);
    await expect(action).rejects.toThrow("Load failed");
    expect(isUnheld("t-v")).toBe(true);
  } finally {
    unmark();
  }
});

it("asks again when what the yes was about changed, and runs on the second yes", async () => {
  answer.mockReset()
    .mockResolvedValueOnce(asks({ ...question, id: "again", message: "Merge #2 now?" }))
    .mockResolvedValueOnce(did("Merged"));
  const action = runFrontendCall(req, new AbortController().signal);
  await vi.waitFor(() => { expect(useConfirmStore.getState().pending).toMatchObject({ message: "Merge #2?" }); });
  answerConfirm(true);
  await vi.waitFor(() => { expect(useConfirmStore.getState().pending).toMatchObject({ message: "Merge #2 now?" }); });
  answerConfirm(true);
  expect(await action).toEqual(told);
  expect(answers()).toEqual([["once", true], ["again", true]]);
});

it("keeps the question however long the user takes, and runs their late yes", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  let ended = false;
  const action = runFrontendCall(req, new AbortController().signal).finally(() => { ended = true; });
  await vi.waitFor(() => { expect(useConfirmStore.getState().pending).toBeTruthy(); });
  await vi.advanceTimersByTimeAsync(30 * 60_000);
  expect(ended).toBe(false);
  answerConfirm(true);
  expect(await action).toEqual(told);
  expect(answers()).toEqual([["once", true]]);
});

it("gives a call with ask or pick no time of the window's, since it waits for the user", async () => {
  act.mockResolvedValue(did("Merged"));
  for (const how of [{ ask: true }, { pick: true }]) {
    act.mockClear();
    await runFrontendCall({ ...req, ...how }, new AbortController().signal);
    expect(act.mock.calls[0]?.[3]).not.toHaveProperty("timeoutMs");
  }
});

// The user may take longer in the app's dialog than a click lets the page act: their answer there
// lets the page follow up on it, as a yes to a question does. A call that ends any other way does not.
it.each([
  ["made something in the dialog", () => Promise.resolve(did("Merged")), true],
  ["started work there that still runs", () => Promise.reject(failedWith("running")), true],
  ["closed the dialog", () => Promise.reject(failedWith("declined")), false],
  ["saw its page go", () => Promise.reject(failedWith("unavailable")), false],
  ["had the dialog open already", () => Promise.reject(failedWith("too-many")), false],
])("lets the page act on after a long dialog when the user %s", async (_name, ends, renews) => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date", "performance"] });
  for (const how of [{ ask: true }, { pick: true }]) {
    const gesture = new PageGesture();
    expect(gesture.allows(7)).toBe(true);
    const acts = gesture.start();
    act.mockReset().mockImplementation(() => new Promise((resolve, reject) => {
      setTimeout(() => { ends().then(resolve, reject); }, 5 * 60_000);
    }));
    const action = runFrontendCall({ ...req, ...how }, new AbortController().signal, undefined, acts.agreed).catch(() => undefined);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    await action;
    acts.end();
    expect(gesture.allows(0)).toBe(renews);
  }
});

it("closes the question that the daemon ends as its page goes, and says why", async () => {
  const action = runFrontendCall(req, new AbortController().signal);
  await vi.waitFor(() => { expect(useConfirmStore.getState().pending).toBeTruthy(); });
  closeAsked({ id: "once", window: "w1", said: "Review board stopped, so its question closed." });
  expect(await action).toEqual({ ok: false, code: "unavailable", error: "Review board stopped, so its question closed." });
  expect(useConfirmStore.getState().pending).toBeNull();
  expect(notify).toHaveBeenCalledExactlyOnceWith({ level: "info", title: "Review board stopped, so its question closed." });
});

it("says nothing of a question that the daemon ends while it waits its turn", async () => {
  const before = requestConfirm({ title: "First", message: "", confirmLabel: "OK", guarded: true });
  const action = runFrontendCall(req, new AbortController().signal);
  await vi.waitFor(() => { expect(act).toHaveBeenCalled(); });
  closeAsked({ id: "once", window: "w1", said: "Review board stopped, so its question closed." });
  expect(await action).toMatchObject({ ok: false, code: "unavailable" });
  expect(useConfirmStore.getState().pending).toMatchObject({ title: "First" });
  expect(notify).not.toHaveBeenCalled();
  answerConfirm(false);
  await before;
});

// The daemon keeps a page's questions in memory only: one that went took them with it.
it.each([
  ["stops answering", { status: "error" as const }],
  ["comes back as another process", { health: { pid: 2, version: "", uptimeSeconds: 0 } }],
])("closes the question when the daemon %s, and tells the page that nothing ran", async (_name, gone) => {
  const action = runFrontendCall(req, new AbortController().signal);
  await vi.waitFor(() => { expect(useConfirmStore.getState().pending).toBeTruthy(); });
  useHealthStore.setState(gone);
  expect(await action).toEqual({ ok: false, code: "unavailable", error: "Code Foundry restarted before the user answered; nothing ran" });
  expect(useConfirmStore.getState().pending).toBeNull();
});

it("leaves a yes that is running when the daemon goes to its own answer", async () => {
  let fail!: (err: Error) => void;
  answer.mockReset().mockImplementation(() => new Promise((_resolve, reject) => { fail = reject; }));
  const action = runFrontendCall(req, new AbortController().signal);
  await vi.waitFor(() => { expect(useConfirmStore.getState().pending).toBeTruthy(); });
  answerConfirm(true);
  await vi.waitFor(() => { expect(answer).toHaveBeenCalled(); });
  useHealthStore.setState({ status: "error" });
  // What the page then hears is what the call's own failure says (pageFailure): not that nothing ran.
  fail(new TypeError("Load failed"));
  await expect(action).rejects.toThrow("Load failed");
});

it("surfaces a failure after the yes without replaying", async () => {
  answer.mockReset().mockRejectedValue(new Error("head changed"));
  const action = runFrontendCall(req, new AbortController().signal);
  await vi.waitFor(() => { expect(useConfirmStore.getState().pending).toBeTruthy(); });
  answerConfirm(true);
  await expect(action).rejects.toThrow("head changed");
  expect(act).toHaveBeenCalledOnce();
  expect(answers()).toEqual([["once", true]]);
});

it("reads with no question and no act", async () => {
  read.mockResolvedValue({ message: "", data: { n: 1 } });
  expect(await runFrontendCall({ ...req, readOnly: true }, new AbortController().signal)).toEqual({ ok: true, data: { n: 1 } });
  expect(act).not.toHaveBeenCalled();
  expect(useConfirmStore.getState().pending).toBeNull();
});

it("tells a command that ended with an exit code as a failure, with what it printed", async () => {
  act.mockResolvedValue(did("2 of 3 failed", { failed: 2 }, 2));
  expect(await runFrontendCall(req, new AbortController().signal)).toEqual({ ok: false, code: "failed", error: "2 of 3 failed", data: { failed: 2 } });
});

it("only follows the returned revert for the pinned PR, with a fresh pr.open check", async () => {
  const signal = new AbortController().signal;
  const reverted = { repo: "Org/Repo", number: 7 };
  const shown = (scope: string) => ({ ...req, instance: "review/detail/" + scope });
  const tab = shown("pr:0123456789ab:org/repo#7");
  act.mockRejectedValue(new Error("grant lost"));
  await followRevert(tab, { ...reverted, number: 42 }, { number: 8 }, signal);
  await followRevert(tab, reverted, null, signal);
  await followRevert(tab, reverted, { number: 8 }, AbortSignal.abort());
  await followRevert(shown("thread:s-1"), reverted, { number: 8 }, signal);
  expect(act).not.toHaveBeenCalled();
  for (const at of [tab, shown("pr:org/repo#7")]) {
    act.mockClear();
    await followRevert(at, reverted, { repo: "other/repo", number: 8 }, signal);
    const opened = { page: { case: "plugin", value: { instance: at.instance, binding: "bound", version: 2n, tabId: "" } } };
    expect(act).toHaveBeenCalledExactlyOnceWith(opened, "pr.open", '{"repo":"org/repo","number":8}', { threadId: "", yes: false, signal });
  }
  // A question that nobody asked for is let go of at once.
  act.mockReset().mockResolvedValue(asks({ ...question, id: "open" }));
  await followRevert(tab, reverted, { number: 8 }, signal);
  await vi.waitFor(() => { expect(answers()).toEqual([["open", false]]); });
});

it("names the page's watches, and hands on the number that the act's reply brought for them", async () => {
  act.mockResolvedValue({ asked: null, message: "Merged", resultJson: "", exitCode: 0, settled: 7 });
  const got = vi.fn();
  expect(await runFrontendCall(req, new AbortController().signal, undefined, undefined, { session: "w-1", got })).toEqual(told);
  expect(act).toHaveBeenCalledExactlyOnceWith(page, "pr.merge", "{}", expect.objectContaining({ settle: "w-1" }));
  expect(got).toHaveBeenCalledExactlyOnceWith({ session: "w-1", number: 7 });
});
