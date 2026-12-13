// @vitest-environment node
import { create } from "@bufbuild/protobuf";
import { Code, type HandlerContext } from "@connectrpc/connect";
import { expect, it, vi } from "vitest";
import { CallOrigin } from "../src/gen/codefoundry/v1/command_pb";
import { EventSource } from "../src/gen/codefoundry/v1/events_pb";
import { ApproveArtifactActionRequestSchema, InvokeArtifactActionRequestSchema } from "../src/gen/codefoundry/v1/page_pb";
import { artifactActionHandlers } from "./artifactActions";
import { EventHub } from "./eventHub";
import { HOME } from "./filesystem";
import { MockPages } from "./pages";
import { ConfirmNeeded, type World } from "./world";

function fixture() {
  const pages = new MockPages(), events = new EventHub();
  const bytes = new TextEncoder().encode("<!-- cf:artifact -->");
  pages.world = {
    bytesAt: () => bytes, resolve: path => path, kindAt: () => "file",
    threadExists: () => false, shownBy: () => [],
  };
  const path = HOME + "/dashboard.html", artifactId = "board";
  const { documentId } = pages.script(path, { artifact: artifactId });
  const invoke = vi.fn((name: string, _ctx: unknown, _args: unknown, yes: boolean) => {
    if (name === "pr.revert" && !yes) throw new ConfirmNeeded(name, "Revert", "Revert?", "Revert", {}, "", { digest: "bound" });
    return { message: "private", resultJson: '{"number":8,"body":"private"}' };
  });
  const apply = vi.fn(() => ({ result: { existing: true, thread: "private" } }));
  const detail = { pullRequest: { repoSlug: "org/repo", number: 7 }, body: "[Guide](https://example.org/guide)" };
  const gh = { prDetails: { get: () => detail } };
  const api = artifactActionHandlers({ pages, events, invoke, layout: { apply }, gh } as unknown as World);
  function decide(allow: string, deny: string) {
    const { revision } = pages.permissions({ path }, false);
    pages.permissions({ path, artifact: artifactId, revision, allow, deny }, true);
    events.publish({ source: EventSource.PAGE, event: { event: { case: "page", value: { paths: [path] } } } });
  }
  const ctx = { signal: new AbortController().signal } as HandlerContext;
  function run(command = "pr.revert", args: object = { repo: "org/repo", number: 7 }) {
    const req = create(InvokeArtifactActionRequestSchema, { path, artifactId, documentId, command, argsJson: JSON.stringify(args) });
    return api.invokeArtifactAction(req, ctx)[Symbol.asyncIterator]();
  }
  async function approve(confirmationId: string) {
    return await api.approveArtifactAction(create(ApproveArtifactActionRequestSchema, { documentId, confirmationId }), ctx);
  }
  return { run, invoke, decide, approve, events, apply, detail };
}

it("requires the correct grant and accepts just the public arguments", async () => {
  const { run, decide, invoke } = fixture();
  decide("threads.manage", "pr.manage");
  await expect(run().next()).rejects.toMatchObject({ code: Code.PermissionDenied });
  for (const args of [{}, { id: "short" }, { id: "s-1", pinned: "false" }, { id: "s-1", ids: "s-2" }]) {
    await expect(run("thread.pin", args).next()).rejects.toMatchObject({ code: Code.InvalidArgument });
  }
  expect(invoke).not.toHaveBeenCalled();
  const pin = run("thread.pin", { id: "s-1", pinned: false });
  expect((await pin.next()).value).toEqual({ value: { case: "dataJson", value: "null" } });
  expect(invoke).toHaveBeenCalledWith("thread.pin", expect.objectContaining({ origin: CallOrigin.PAGE }), { id: "s-1", pinned: "false" }, false, true, expect.anything());
  await pin.return?.();
});

it.each([true, false])("honors an answer only for a live grant (%s)", async allowed => {
  const { run, decide, invoke, approve, events } = fixture();
  decide("pr.manage", "pr.read");
  const action = run();
  const first = await action.next();
  const msg = first.value as { value: { case: string; value: { id: string } } };
  expect(msg.value.case).toBe("question");
  const id = msg.value.value.id;
  const pending = action.next();
  await expect(run().next()).rejects.toMatchObject({ code: Code.FailedPrecondition });
  if (allowed) {
    await approve(id);
    expect((await pending).value).toEqual({ value: { case: "dataJson", value: '{"number":8}' } });
    expect(invoke).toHaveBeenLastCalledWith("pr.revert", expect.anything(), { "repo-slug": "org/repo", number: "7", digest: "bound" }, true, true, expect.anything());
  } else {
    decide("pr.read", "pr.manage");
    await expect(pending).rejects.toMatchObject({ code: Code.PermissionDenied });
    expect(invoke).toHaveBeenCalledTimes(1);
  }
  await expect(approve(id)).rejects.toMatchObject({ code: Code.FailedPrecondition });
  await action.return?.();
  expect(events.size).toBe(0);
});

it.each([true, false])("keeps the thread chooser separate from reading PRs and withdraws pending access (%s)", async allowed => {
  const { run, decide, invoke, approve, events } = fixture();
  decide("pr.tasks", "pr.read");
  await expect(run("pr.show").next()).rejects.toMatchObject({ code: Code.PermissionDenied });
  await expect(run("pr.thread.ask", { repo: "org/repo", number: 7, question: "forged" }).next()).rejects.toMatchObject({ code: Code.InvalidArgument });
  const task = run("pr.thread.ask");
  const first = (await task.next()).value as { value: { case: string; value: { id: string; dataJson: string } } };
  expect(first.value.case).toBe("navigation");
  expect(JSON.parse(first.value.value.dataJson)).toEqual({ repo: "org/repo", number: 7, caller: 'HTML artifact "dashboard.html"' });
  const id = first.value.value.id;
  const pending = task.next();
  if (allowed) {
    await approve(id);
    expect((await pending).value).toEqual({ value: { case: "dataJson", value: "null" } });
  } else {
    decide("pr.read", "pr.tasks");
    await expect(pending).rejects.toMatchObject({ code: Code.PermissionDenied });
  }
  await expect(approve(id)).rejects.toMatchObject({ code: Code.FailedPrecondition });
  await task.return?.();
  expect(invoke).not.toHaveBeenCalled();
  expect(events.size).toBe(0);
});

it("opens an unlinked diff once and revalidates a link before handing it to the browser", async () => {
  const { run, decide, apply, detail, approve } = fixture();
  decide("pr.read", "pr.tasks");
  const target = { repo: "Org/Repo", number: 7 };
  await expect(run("pr.diff.show", { ...target, path: "../bad" }).next()).rejects.toThrow();
  const tab = run("pr.diff.show", { ...target, path: "src/main.go" });
  expect((await tab.next()).value).toEqual({ value: { case: "dataJson", value: '{"existing":true,"focused":true}' } });
  expect(apply).toHaveBeenCalledExactlyOnceWith({
    op: "open_surface", focus: true, user: false,
    tab: { id: "", kind: "prdiff", title: "Diff #7", params: { slug: "org/repo", number: "7", path: "src/main.go" } },
  }, "", {}, false);
  await tab.return?.();
  const link = run("pr.link.open", { ...target, url: "https://example.org/guide" });
  const first = (await link.next()).value as { value: { value: { id: string } } };
  const pending = link.next();
  detail.body = "`https://example.org/guide`";
  await approve(first.value.value.id);
  await expect(pending).rejects.toMatchObject({ code: Code.FailedPrecondition });
});
