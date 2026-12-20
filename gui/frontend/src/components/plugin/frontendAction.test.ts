import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Clipboard } from "@wailsio/runtime";
import { openExternal } from "@/api/app";
import { callFrontend } from "@/api/plugin";
import { answerConfirm, requestConfirm, useConfirmStore } from "@/stores/confirm";
import { followRevert, runFrontendCall } from "./frontendAction";
import type { ThreadPrompt } from "./pageAction";

vi.mock("@wailsio/runtime", () => ({ Clipboard: { SetText: vi.fn() } }));
vi.mock("@/api/app", () => ({ openExternal: vi.fn() }));
vi.mock("@/api/plugin", () => ({ callFrontend: vi.fn() }));
const api = vi.mocked(callFrontend);
const req = { instance: "board", binding: "bound", command: "pr.merge", argsJson: "{}", version: 2, readOnly: false };
// What the daemon answers, and what the page is told of it.
const done = { ok: true, asked: false, message: "Merged", data: null, exitCode: 0 };
const told = { ok: true, message: "Merged", data: null };
const question = { id: "once", caller: "Review board", title: "Merge", message: "Merge #2?", label: "Merge this", tone: "success" };

beforeEach(() => {
  api.mockReset().mockResolvedValueOnce({ ...done, asked: true, question }).mockResolvedValue(done);
});
afterEach(() => {
  answerConfirm(false);
  vi.useRealTimers();
  vi.mocked(openExternal).mockReset();
  vi.mocked(Clipboard.SetText).mockReset();
});

it("returns only the completion and sends the answer for the exact originating request", async () => {
  const signal = new AbortController().signal;
  const action = runFrontendCall(req, signal);
  await Promise.resolve();
  expect(useConfirmStore.getState().pending).toMatchObject({
    guarded: true, caller: question.caller, message: question.message, confirmLabel: question.label, tone: "success",
  });
  expect(api).toHaveBeenCalledTimes(1);
  answerConfirm(true);
  expect(await action).toEqual(told);
  expect(api).toHaveBeenLastCalledWith(req, signal, { confirmationId: "once", approved: true });
});

it("reports a declined confirmation and consumes the question", async () => {
  const action = runFrontendCall(req, new AbortController().signal);
  await Promise.resolve();
  answerConfirm(false);
  expect(await action).toMatchObject({ ok: false, code: "declined" });
  expect(api.mock.calls[1]?.[2]).toEqual({ confirmationId: "once", approved: false });
});

it("withdraws a queued prompt without dismissing another window action", async () => {
  const other = requestConfirm({ title: "Other", message: "Keep?", confirmLabel: "Keep" });
  const controller = new AbortController();
  const action = runFrontendCall(req, controller.signal);
  await Promise.resolve();
  controller.abort();
  expect(await action).toMatchObject({ ok: false, code: "cancelled" });
  expect(useConfirmStore.getState().pending?.title).toBe("Other");
  answerConfirm(true);
  expect(await other).toBe(true);
  expect(useConfirmStore.getState().pending).toBeNull();
  expect(api.mock.calls[1]?.[2]?.approved).toBe(false);
});

it("cancels a yes if the page disappears before submit", async () => {
  const controller = new AbortController();
  const action = runFrontendCall(req, controller.signal);
  await Promise.resolve();
  answerConfirm(true);
  controller.abort();
  expect(await action).toMatchObject({ ok: false, code: "cancelled" });
  expect(api.mock.calls[1]?.[2]?.approved).toBe(false);
});

it("expires a question without running it", async () => {
  vi.useFakeTimers();
  const action = runFrontendCall(req, new AbortController().signal);
  await Promise.resolve();
  await vi.advanceTimersByTimeAsync(90000);
  expect(await action).toMatchObject({ ok: false, code: "timeout" });
  expect(api.mock.calls[1]?.[2]?.approved).toBe(false);
  expect(useConfirmStore.getState().pending).toBeNull();
});

it("surfaces a changed head after confirmation without replaying", async () => {
  api.mockRejectedValueOnce(new Error("head changed"));
  const action = runFrontendCall(req, new AbortController().signal);
  await Promise.resolve();
  answerConfirm(true);
  await expect(action).rejects.toThrow("head changed");
  expect(api).toHaveBeenCalledTimes(2);
});

it.each([["copy", "topic/one"], ["openUrl", "https://github.com/owner/repo/pull/42"]] as const)("does what the daemon leaves to the window (%s) and does not tell the page", async (to, text) => {
  const signal = new AbortController().signal;
  api.mockReset().mockResolvedValue({ ...done, handover: { to, text } });
  expect(await runFrontendCall(req, signal)).toEqual(told);
  expect(to === "copy" ? Clipboard.SetText : openExternal).toHaveBeenCalledExactlyOnceWith(text);
  expect(to === "copy" ? openExternal : Clipboard.SetText).not.toHaveBeenCalled();
  await expect(runFrontendCall(req, AbortSignal.abort())).rejects.toThrow();
  await expect(runFrontendCall({ ...req, readOnly: true }, signal)).rejects.toThrow("Invalid");
  expect(vi.mocked(openExternal).mock.calls.length + vi.mocked(Clipboard.SetText).mock.calls.length).toBe(1);
});

it.each(["file:///secret", "javascript:run()", "https://a@b.example/", "topic/one"])("opens no %s", async text => {
  api.mockReset().mockResolvedValue({ ...done, handover: { to: "openUrl", text } });
  await expect(runFrontendCall(req, new AbortController().signal)).rejects.toThrow();
  expect(openExternal).not.toHaveBeenCalled();
});

it.each(["approved", "refused", "declined", "cancelled"])("asks before it opens a link: %s", async outcome => {
  const text = "https://github.com.example.org/guide";
  const asks = { id: "once", caller: "Queue", title: "Open github.com.example.org in your browser?", message: text, label: "Open link", tone: "neutral" };
  api.mockReset().mockResolvedValueOnce({ ...done, asked: true, question: asks });
  if (outcome === "refused") api.mockRejectedValueOnce(new Error("link unavailable"));
  else api.mockResolvedValueOnce({ ...done, handover: { to: "openUrl", text } });
  const controller = new AbortController();
  const action = runFrontendCall(req, controller.signal);
  await Promise.resolve();
  expect(useConfirmStore.getState().pending).toMatchObject({ guarded: true, caller: "Queue", message: text, confirmLabel: "Open link", tone: "neutral" });
  expect(openExternal).not.toHaveBeenCalled();
  if (outcome === "cancelled") controller.abort();
  else answerConfirm(outcome !== "declined");
  if (outcome === "refused") await expect(action).rejects.toThrow("link unavailable");
  else expect(await action).toMatchObject(outcome === "approved" ? told : { ok: false, code: outcome });
  expect(vi.mocked(openExternal).mock.calls).toEqual(outcome === "approved" ? [[text]] : []);
});

const work = { repo: "org/repo", number: 2, operation: "task", task: "review-request" };
const forThread = (thread = work) => ({ ...done, asked: true, message: "", question: { id: "once", caller: "Preview", title: "", message: "", label: "", tone: "", thread } });
const nothing = { ...done, message: "" };

it("lets the user pick the thread, tells the daemon before anything runs and the page nothing", async () => {
  const signal = new AbortController().signal;
  api.mockReset().mockResolvedValueOnce(forThread()).mockResolvedValueOnce(nothing);
  const result = await runFrontendCall(req, signal, async (intent, original, agree) => {
    expect(original).toBe(signal);
    expect(intent).toEqual({ operation: "task", kind: "review-request", caller: "Preview", pr: { slug: "org/repo", number: 2 } });
    await agree();
    return "done";
  });
  expect(api.mock.calls).toEqual([[req, signal], [req, signal, { confirmationId: "once", approved: true }]]);
  expect(result).toEqual({ ok: true, data: null });
});

it.each([["declined", "declined"], ["timeout", "timeout"], ["cancelled", "cancelled"], ["failed", "unavailable"]] as const)("releases a chooser that ended as %s", async (outcome, code) => {
  api.mockReset().mockResolvedValueOnce(forThread()).mockResolvedValueOnce(nothing);
  expect(await runFrontendCall(req, new AbortController().signal, () => Promise.resolve(outcome))).toMatchObject({ ok: false, code });
  expect(api.mock.calls[1]?.[2]).toEqual({ confirmationId: "once", approved: false });
});

it("opens no chooser for work it does not know", async () => {
  const prompt = vi.fn<ThreadPrompt>();
  for (const thread of [{ ...work, task: "other" }, { ...work, operation: "send" }, { ...work, repo: "" }, { ...work, number: 0 }]) {
    api.mockReset().mockResolvedValueOnce(forThread(thread));
    await expect(runFrontendCall(req, new AbortController().signal, prompt)).rejects.toThrow("Invalid thread action");
  }
  expect(prompt).not.toHaveBeenCalled();
});

it("tells a command that ended with an exit code as a failure, with what it printed", async () => {
  api.mockReset().mockResolvedValue({ ...done, exitCode: 2, message: "2 of 3 failed", data: { failed: 2 } });
  expect(await runFrontendCall(req, new AbortController().signal)).toEqual({ ok: false, code: "failed", error: "2 of 3 failed", data: { failed: 2 } });
});

it("only follows the returned revert for the pinned PR, with a fresh pr.show check", async () => {
  const signal = new AbortController().signal;
  const reverted = { repo: "Org/Repo", number: 7 };
  const shown = (scope: string) => ({ ...req, instance: "review/detail/" + scope });
  const tab = shown("pr:0123456789ab:org/repo#7");
  api.mockReset().mockRejectedValue(new Error("grant lost"));
  await followRevert(tab, { ...reverted, number: 42 }, { number: 8 }, signal);
  await followRevert(tab, reverted, null, signal);
  await followRevert(tab, reverted, { number: 8 }, AbortSignal.abort());
  await followRevert(shown("thread:s-1"), reverted, { number: 8 }, signal);
  expect(api).not.toHaveBeenCalled();
  for (const at of [tab, shown("pr:org/repo#7")]) {
    api.mockClear();
    await followRevert(at, reverted, { repo: "other/repo", number: 8 }, signal);
    expect(api).toHaveBeenCalledExactlyOnceWith({ ...at, command: "pr.show", argsJson: '{"repo":"org/repo","number":8}' }, signal);
  }
});
