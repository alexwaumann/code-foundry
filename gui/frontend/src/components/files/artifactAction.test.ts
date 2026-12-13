import { Code, ConnectError } from "@connectrpc/connect";
import { afterEach, expect, it, vi } from "vitest";
import { runArtifactAction } from "@/api/artifactActions";
import { answerConfirm, useConfirmStore } from "@/stores/confirm";
import type { PageHandle } from "./NativePage";
import { ArtifactResources } from "./artifactResources";
import { confirmAction } from "@/components/plugin/confirmAction";

const rpc = vi.hoisted(() => ({ invokeArtifactAction: vi.fn(), approveArtifactAction: vi.fn() }));
vi.mock("@/api/endpoint", () => ({ daemon: { client: () => Promise.resolve(rpc) } }));
const doc = { path: "/a.html", artifactId: "a", documentId: "d" };
const command = "pr.revert";
const args = { repo: "org/repo", number: 7 };
const request = { type: "cf:view:invoke", command, args, id: 1, version: 1 };
const question = { id: "secret", caller: "HTML artifact", title: "Revert", message: "Revert #7?", label: "Revert", tone: "" };
const success = { value: { case: "dataJson", value: '{"number":8}' } };

function open() {
  const post = vi.fn(), present = vi.fn(() => true);
  const session = new ArtifactResources(doc, { post, present } as unknown as PageHandle, vi.fn());
  return { session, post, present };
}

function prompt() {
  let resolve!: () => void, reject!: (reason: unknown) => void;
  const promise = new Promise<void>((yes, no) => { resolve = yes; reject = no; });
  const done = { promise, resolve, reject };
  rpc.invokeArtifactAction.mockImplementation(async function* (_req, { signal }: { signal: AbortSignal }) {
    yield { value: { case: "question", value: question } };
    if (!signal.aborted) signal.addEventListener("abort", () => { done.resolve(); }, { once: true });
    await done.promise;
    signal.throwIfAborted();
    yield success;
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

it.each(["revoked", "closed", "cancelled", "declined", "lost"] as const)("withdraws a %s prompt and never retries a write", async reason => {
  const { session, post } = open();
  const done = prompt();
  session.receive(request);
  await vi.waitFor(() => { expect(useConfirmStore.getState().pending).toBeTruthy(); });
  switch (reason) {
    case "closed": session.close(); break;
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
  else expect(post.mock.calls[0]?.[0]).toMatchObject({ id: 1, result: reason === "declined" ? { reason } : { revoked: true } });
});

it("treats a lost result as an error without replaying the command", async () => {
  rpc.invokeArtifactAction.mockReturnValue([]);
  await expect(runArtifactAction(doc, command, "{}", new AbortController().signal, confirmAction)).rejects.toThrow("without a result");
  expect(rpc.invokeArtifactAction).toHaveBeenCalledOnce();
});
