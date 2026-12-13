import { Code, ConnectError } from "@connectrpc/connect";
import { afterEach, expect, it, vi } from "vitest";
import { runArtifactAction } from "@/api/artifactActions";
import { answerConfirm, useConfirmStore } from "@/stores/confirm";
import type { PageHandle } from "./NativePage";
import { ArtifactResources } from "./artifactResources";
import type { ThreadPrompt } from "@/components/plugin/prWindowAction";
import { confirmAction } from "@/components/plugin/confirmAction";

const rpc = vi.hoisted(() => ({ invokeArtifactAction: vi.fn(), approveArtifactAction: vi.fn(), copy: vi.fn(), external: vi.fn() }));
vi.mock("@wailsio/runtime", () => ({ Clipboard: { SetText: rpc.copy } }));
vi.mock("@/api/app", () => ({ openExternal: rpc.external }));
vi.mock("@/api/endpoint", () => ({ daemon: { client: () => Promise.resolve(rpc) } }));
const doc = { path: "/a.html", artifactId: "a", documentId: "d" };
const command = "pr.revert";
const args = { repo: "org/repo", number: 7 };
const request = { type: "cf:view:invoke", command, args, id: 1, version: 1 };
const question = { id: "secret", caller: "HTML artifact", title: "Revert", message: "Revert #7?", label: "Revert", tone: "" };
const success = { value: { case: "dataJson", value: '{"number":8}' } };

function open(askThread?: ThreadPrompt) {
  const post = vi.fn(), present = vi.fn(() => true);
  const session = new ArtifactResources(doc, { post, present } as unknown as PageHandle, vi.fn(), askThread);
  return { session, post, present };
}

function prompt(navigation?: unknown) {
  let resolve!: () => void, reject!: (reason: unknown) => void;
  const promise = new Promise<void>((yes, no) => { resolve = yes; reject = no; });
  const done = { promise, resolve, reject };
  rpc.invokeArtifactAction.mockImplementation(async function* (_req, { signal }: { signal: AbortSignal }) {
    yield navigation ? { value: { case: "navigation", value: { id: "secret", dataJson: JSON.stringify(navigation) } } }
      : { value: { case: "question", value: question } };
    if (!signal.aborted) signal.addEventListener("abort", () => { done.resolve(); }, { once: true });
    await done.promise;
    signal.throwIfAborted();
    yield navigation ? { value: { case: "dataJson", value: "null" } } : success;
  });
  rpc.approveArtifactAction.mockImplementation(() => { done.resolve(); return Promise.resolve({}); });
  return done;
}

afterEach(() => {
  answerConfirm(false);
  vi.resetAllMocks();
});

it("requires presence and routes only the host identity and the permitted operation", async () => {
  const { session, post, present } = open();
  present.mockReturnValueOnce(false);
  session.receive(request);
  session.receive({ ...request, command: "thread.remove" });
  session.receive({ ...request, command: "__proto__" });
  session.receive({ ...request, version: 2 });
  expect(post).toHaveBeenCalledTimes(4);
  expect(rpc.invokeArtifactAction).not.toHaveBeenCalled();
  prompt();
  session.receive({ ...request, documentId: "forged", approved: true, group: "pr.read" });
  session.receive(request);
  await vi.waitFor(() => { expect(useConfirmStore.getState().pending).toMatchObject({ guarded: true, caller: question.caller, message: question.message }); });
  expect(rpc.invokeArtifactAction).toHaveBeenCalledExactlyOnceWith({ ...doc, command, argsJson: JSON.stringify(args) }, expect.anything());
  expect(session.activeGroups).toEqual(new Set(["pr.manage"]));
  session.setAccess("pr.read", false);
  expect(post).toHaveBeenCalledTimes(4);
  answerConfirm(true);
  await vi.waitFor(() => { expect(post).toHaveBeenCalledTimes(5); });
  expect(rpc.approveArtifactAction).toHaveBeenCalledExactlyOnceWith({ documentId: "d", confirmationId: "secret" }, expect.anything());
  expect(post.mock.lastCall?.[0]).toMatchObject({ id: 1, result: { ok: true, data: { number: 8 } } });
  expect(JSON.stringify(post.mock.calls)).not.toContain("secret");
  expect(session.activeGroups.size).toBe(0);
});

it.each(["revoked", "closed", "cancelled", "declined", "lost", "hidden"] as const)("withdraws a %s prompt and never retries a write", async reason => {
  const { session, post } = open();
  const done = prompt();
  session.receive(request);
  await vi.waitFor(() => { expect(useConfirmStore.getState().pending).toBeTruthy(); });
  switch (reason) {
    case "closed": session.close(); break;
    case "hidden": session.setHidden(true, true); break;
    case "cancelled": session.receive({ type: "cf:view:cancelInvoke", id: 1 }); break;
    case "revoked": session.setAccess("pr.manage", false); session.setAccess("pr.manage", true); break;
    case "declined": answerConfirm(false); break;
    case "lost": done.reject(new ConnectError("refused", Code.PermissionDenied)); break;
  }
  await vi.waitFor(() => { expect(useConfirmStore.getState().pending).toBeNull(); expect(session.activeGroups.size).toBe(0); });
  answerConfirm(true);
  expect(rpc.invokeArtifactAction).toHaveBeenCalledOnce();
  expect(rpc.approveArtifactAction).not.toHaveBeenCalled();
  if (reason === "closed" || reason === "cancelled") expect(post).not.toHaveBeenCalled();
  else expect(post.mock.calls[0]?.[0]).toMatchObject({ id: 1, result: reason === "declined" ? { reason } : reason === "hidden" ? { reason: "cancelled" } : { revoked: true } });
});

it("treats a lost result as an error without replaying the command", async () => {
  rpc.invokeArtifactAction.mockReturnValue({ [Symbol.asyncIterator]: () => ({ next: () => Promise.resolve({ done: true }) }) });
  await expect(runArtifactAction(doc, command, "{}", new AbortController().signal, confirmAction)).rejects.toThrow("without a result");
  expect(rpc.invokeArtifactAction).toHaveBeenCalledOnce();
});

it("keeps PR thread decisions in the host and waits for the original grant", async () => {
  const ask = vi.fn<ThreadPrompt>(async (_intent, _signal, check) => { await check(); return "done"; });
  const { session, post } = open(ask);
  prompt({ ...args, caller: "private" });
  session.receive({ ...request, command: "pr.thread.ask" });
  expect(session.activeGroups).toEqual(new Set(["pr.tasks"]));
  session.setAccess("pr.read", false);
  await vi.waitFor(() => { expect(post).toHaveBeenCalledOnce(); });
  expect(ask.mock.calls[0]?.[0]).toEqual({ operation: "ask", caller: "private", pr: { slug: args.repo, number: 7 } });
  expect(rpc.approveArtifactAction).toHaveBeenCalledExactlyOnceWith({ documentId: "d", confirmationId: "secret" }, expect.anything());
  expect(post.mock.calls[0]?.[0]).toMatchObject({ result: { ok: true, data: null } });
  expect(JSON.stringify(post.mock.calls)).not.toMatch(/secret|private/);
});

it("withdraws the host chooser when the daemon ends a grant before the decision", async () => {
  const ask = vi.fn<ThreadPrompt>((_intent, signal) => new Promise(resolve => {
    signal.addEventListener("abort", () => { resolve("cancelled"); });
  }));
  const { session, post } = open(ask);
  const pending = prompt({ ...args, caller: "private" });
  session.receive({ ...request, command: "pr.thread.link" });
  await vi.waitFor(() => { expect(ask).toHaveBeenCalledOnce(); });
  pending.reject(new ConnectError("refused", Code.PermissionDenied));
  await vi.waitFor(() => { expect(ask.mock.calls[0]?.[1].aborted).toBe(true); });
  expect(post.mock.calls[0]?.[0]).toMatchObject({ result: { revoked: true } });
  expect(rpc.approveArtifactAction).not.toHaveBeenCalled();
});

it("copies only the host destination and refuses a normal data reply for a window command", async () => {
  const url = "https://github.com/org/repo/pull/7";
  const { session, post } = open();
  const reply = (value: unknown) => ({
    [Symbol.asyncIterator]: () => ({ next: () => Promise.resolve({ done: false, value: { value } }) }),
  });
  rpc.invokeArtifactAction.mockReturnValueOnce(reply({ case: "navigation", value: { dataJson: JSON.stringify(url), id: "" } }));
  session.receive({ ...request, command: "pr.link.copy" });
  await vi.waitFor(() => { expect(post).toHaveBeenCalledOnce(); });
  expect(rpc.copy).toHaveBeenCalledExactlyOnceWith(url);
  expect(post.mock.calls[0]?.[0]).toMatchObject({ result: { ok: true, data: null } });
  rpc.invokeArtifactAction.mockReturnValueOnce(reply({ case: "dataJson", value: JSON.stringify(url) }));
  session.receive({ ...request, command: "pr.github.open", id: 2 });
  await vi.waitFor(() => { expect(post).toHaveBeenCalledTimes(2); });
  expect(rpc.external).not.toHaveBeenCalled();
  expect(post.mock.calls[1]?.[0]).toMatchObject({ result: { ok: false } });
  expect(JSON.stringify(post.mock.calls)).not.toContain(url);
});
