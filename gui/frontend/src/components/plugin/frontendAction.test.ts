import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Clipboard } from "@wailsio/runtime";
import { openExternal } from "@/api/app";
import { callFrontend } from "@/api/plugin";
import { answerConfirm, requestConfirm, useConfirmStore } from "@/stores/confirm";
import { followRevert, runFrontendCall } from "./frontendAction";

vi.mock("@wailsio/runtime", () => ({ Clipboard: { SetText: vi.fn() } }));
vi.mock("@/api/app", () => ({ openExternal: vi.fn() }));
vi.mock("@/api/plugin", () => ({ callFrontend: vi.fn() }));
const api = vi.mocked(callFrontend);
const req = { instance: "board", binding: "bound", command: "pr.merge", argsJson: "{}", version: 2, readOnly: false };
const done = { ok: true, asked: false, message: "Merged", data: null, exitCode: 0 };
const question = { id: "once", caller: "Review board", title: "Merge", message: "Merge #2?", label: "Merge this", tone: "success" };

beforeEach(() => {
  api.mockReset().mockResolvedValueOnce({ ...done, asked: true, question }).mockResolvedValue(done);
});
afterEach(() => {
  answerConfirm(false);
  vi.useRealTimers();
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
  expect(await action).toEqual(done);
  expect(api).toHaveBeenLastCalledWith(req, signal, { confirmationId: "once", approved: true });
});

it("reports a declined confirmation and consumes the question", async () => {
  const action = runFrontendCall(req, new AbortController().signal);
  await Promise.resolve();
  answerConfirm(false);
  expect(await action).toMatchObject({ ok: false, reason: "declined" });
  expect(api.mock.calls[1]?.[2]).toEqual({ confirmationId: "once", approved: false });
});

it("withdraws a queued prompt without dismissing another window action", async () => {
  const other = requestConfirm({ title: "Other", message: "Keep?", confirmLabel: "Keep" });
  const controller = new AbortController();
  const action = runFrontendCall(req, controller.signal);
  await Promise.resolve();
  controller.abort();
  expect(await action).toMatchObject({ ok: false, reason: "cancelled" });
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
  expect(await action).toMatchObject({ ok: false, reason: "cancelled" });
  expect(api.mock.calls[1]?.[2]?.approved).toBe(false);
});

it("expires a question without running it", async () => {
  vi.useFakeTimers();
  const action = runFrontendCall(req, new AbortController().signal);
  await Promise.resolve();
  await vi.advanceTimersByTimeAsync(90000);
  expect(await action).toMatchObject({ ok: false, reason: "timeout" });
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

it.each(["pr.link.copy", "pr.github.open", "pr.search.open"])("completes %s only for a granted, live document", async (command) => {
  const url = command === "pr.search.open" ? "https://github.com/search?q=is%3Apr" : "https://github.com/owner/repo/pull/42";
  const op = { ...req, command };
  const signal = new AbortController().signal;
  vi.mocked(openExternal).mockClear();
  vi.mocked(Clipboard.SetText).mockClear();
  api.mockReset().mockRejectedValueOnce(new Error("Not granted")).mockResolvedValueOnce(done).mockResolvedValue({ ...done, data: url });
  await expect(runFrontendCall(op, signal)).rejects.toThrow("Not granted");
  await expect(runFrontendCall(op, signal)).rejects.toThrow("Invalid pull request link");
  await expect(runFrontendCall(op, AbortSignal.abort())).rejects.toThrow();
  expect(openExternal).not.toHaveBeenCalled();
  expect(Clipboard.SetText).not.toHaveBeenCalled();
  expect(await runFrontendCall(op, signal)).toEqual(done);
  expect(command === "pr.link.copy" ? Clipboard.SetText : openExternal).toHaveBeenCalledExactlyOnceWith(url);
  expect(command === "pr.link.copy" ? openExternal : Clipboard.SetText).not.toHaveBeenCalled();
});

const target = { caller: "Preview", repo: "org/repo", number: 2 };
const task = { ...req, command: "pr.thread.task" };

it("rechecks a thread operation against its bound grant and returns no caller or thread data", async () => {
  const signal = new AbortController().signal;
  api.mockReset().mockResolvedValue({ ...done, data: { ...target, kind: "review-request" }, message: "private" });
  const result = await runFrontendCall(task, signal, async (intent, original, recheck) => {
    expect(original).toBe(signal);
    expect(intent).toEqual({ operation: "task", kind: "review-request", caller: "Preview", pr: { slug: "org/repo", number: 2 } });
    await recheck();
    return "done";
  });
  expect(api.mock.calls).toEqual([[task, signal], [task, signal]]);
  expect(result).toEqual({ ...done, message: "" });
});

it("rejects expired grants, changed targets, invalid task kinds and cancelled calls", async () => {
  const signal = new AbortController().signal;
  const authorized = { ...done, data: { ...target, kind: "checks" } };
  api.mockReset().mockResolvedValueOnce(authorized).mockResolvedValueOnce({ ...authorized, data: { ...target, kind: "review" } })
    .mockResolvedValueOnce(authorized).mockRejectedValueOnce(new Error("disabled"))
    .mockResolvedValueOnce({ ...done, data: { ...target, kind: "other" } }).mockResolvedValue(authorized);
  const prompt = vi.fn<import("./frontendAction").ThreadPrompt>(async (_, __, recheck) => {
    await recheck();
    return "done";
  });
  await expect(runFrontendCall(task, signal, prompt)).rejects.toThrow("changed");
  await expect(runFrontendCall(task, signal, prompt)).rejects.toThrow("disabled");
  await expect(runFrontendCall(task, signal, prompt)).rejects.toThrow("Invalid");
  await expect(runFrontendCall(task, AbortSignal.abort(), prompt)).rejects.toThrow();
  await expect(runFrontendCall({ ...task, readOnly: true }, signal, prompt)).rejects.toThrow("Invalid");
  expect(prompt).toHaveBeenCalledTimes(2);
});

it("only gives the host the branch and GitHub destination resolved by the daemon", async () => {
  vi.mocked(Clipboard.SetText).mockClear();
  vi.mocked(openExternal).mockClear();
  const url = "https://github.com/owner/repo/actions/runs/2";
  api.mockReset().mockResolvedValueOnce({ ...done, data: "topic/one" }).mockResolvedValueOnce({ ...done, data: { url, caller: "Queue" } });
  const signal = new AbortController().signal;
  expect(await runFrontendCall({ ...req, command: "pr.branch.copy" }, signal)).toEqual(done);
  expect(Clipboard.SetText).toHaveBeenCalledExactlyOnceWith("topic/one");
  expect(await runFrontendCall({ ...req, command: "pr.link.open" }, signal)).toEqual(done);
  expect(openExternal).toHaveBeenCalledExactlyOnceWith(url);
  expect(useConfirmStore.getState().pending).toBeNull();
});

it.each(["approved", "changed", "declined", "revoked", "cancelled"])("external PR link %s", async outcome => {
  vi.mocked(openExternal).mockClear();
  const url = "https://github.com.example.org/guide";
  const data = { url, caller: "Queue" };
  api.mockReset().mockResolvedValueOnce({ ...done, data });
  if (outcome === "revoked") api.mockRejectedValueOnce(new Error("Revoked"));
  else api.mockResolvedValueOnce({ ...done, data: outcome === "changed" ? { ...data, url: url + "2" } : data });
  const controller = new AbortController();
  const action = runFrontendCall({ ...req, command: "pr.link.open" }, controller.signal);
  await Promise.resolve();
  expect(useConfirmStore.getState().pending).toMatchObject({ guarded: true, caller: "Queue", message: url });
  expect(openExternal).not.toHaveBeenCalled();
  if (outcome === "cancelled") controller.abort();
  else answerConfirm(outcome !== "declined");
  if (outcome === "approved") {
    expect(await action).toEqual(done);
    expect(openExternal).toHaveBeenCalledExactlyOnceWith(url);
    expect(api).toHaveBeenCalledTimes(2);
  } else {
    if (outcome === "revoked" || outcome === "changed") await expect(action).rejects.toThrow();
    else expect(await action).toMatchObject({ ok: false, reason: outcome });
    expect(openExternal).not.toHaveBeenCalled();
  }
});

it("only follows the returned revert for the pinned PR, with a fresh pr.show check", async () => {
  const signal = new AbortController().signal;
  const model = { repo: "org/repo", number: 7 };
  api.mockReset().mockRejectedValue(new Error("grant lost"));
  await followRevert(req, model, { ...model, number: 42 }, { number: 8 }, signal);
  await followRevert(req, model, model, null, signal);
  await followRevert(req, model, model, { number: 8 }, AbortSignal.abort());
  expect(api).not.toHaveBeenCalled();
  await followRevert(req, model, model, { repo: "other/repo", number: 8 }, signal);
  expect(api).toHaveBeenCalledExactlyOnceWith({ ...req, command: "pr.show", argsJson: '{"repo":"org/repo","number":8}' }, signal);
});
