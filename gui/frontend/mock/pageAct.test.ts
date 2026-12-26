// @vitest-environment node
import { create, type MessageInitShape } from "@bufbuild/protobuf";
import { Code } from "@connectrpc/connect";
import { afterEach, expect, it, vi } from "vitest";
import { InvokeCommandRequestSchema } from "../src/gen/codefoundry/v1/command_pb";
import { PageRefSchema } from "../src/gen/codefoundry/v1/data_pb";
import { EventHub } from "./eventHub";
import { HOME } from "./filesystem";
import { MockPages } from "./pages";
import { invokeForPage, pageArgsWithoutPage } from "./pageInvoke";
import { ConfirmNeeded, type World } from "./world";

afterEach(() => { vi.useRealTimers(); });

function fixture() {
  const pages = new MockPages();
  const bytes = new TextEncoder().encode("<!-- cf:artifact v1 -->");
  pages.world = { bytesAt: () => bytes, resolve: path => path, kindAt: () => "file", threadExists: () => false, shownBy: () => [] };
  const path = HOME + "/dashboard.html", artifactId = "board";
  let { documentId } = pages.script(path, { artifact: artifactId });
  const invoke = vi.fn((name: string, _ctx: unknown, _args: unknown, yes: boolean | "yes") => {
    if (name === "pr.revert" && !yes) throw new ConfirmNeeded(name, "Revert", "Revert?", "Revert", {}, "", { digest: "bound" });
    return { message: "done", resultJson: '{"number":8}' };
  });
  const world = { pages, events: new EventHub(), invoke, threads: new Map() } as unknown as World;
  const signal = new AbortController().signal;
  const page = (doc = documentId) => create(PageRefSchema, { page: { case: "html", value: { path, artifactId, documentId: doc ?? "" } } });
  const call = (req: MessageInitShape<typeof InvokeCommandRequestSchema>) => invokeForPage(world, create(InvokeCommandRequestSchema, { page: page(), ...req }), signal);
  const act = (yes = false, number = 7) => call({ name: "pr.revert", argsJson: JSON.stringify({ repo: "org/repo", number }), gesture: true, yes });
  const answer = (requestId: string, allow = true, doc = documentId) => call({ page: page(doc), answer: { requestId, allow } });
  const untrust = () => ({ documentId } = pages.script(path, { trusted: "false" }));
  return { act, answer, call, invoke, untrust };
}

it("asks, and runs exactly what it asked about on the window's yes, once", async () => {
  const { act, answer, invoke } = fixture();
  const { asked } = await act();
  expect(asked).toMatchObject({ title: "Revert", label: "Revert", caller: 'Page "dashboard.html"' });
  expect(asked?.expiresAt).toBeDefined();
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

it("ends an unanswered question after 2 minutes, as a no", async () => {
  vi.useFakeTimers();
  const { act, answer } = fixture();
  const { asked } = await act();
  vi.advanceTimersByTime(120_000);
  await expect(answer(asked?.id ?? "")).rejects.toMatchObject({ code: Code.NotFound });
  await expect(act()).rejects.toThrow("ask again in 5 s");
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
    { name: "pr.revert", gesture: true, context: { pagePath: "/x" } },
    { name: "pr.revert", gesture: true, argsJson: '{"repo":"org/repo","number":"seven"}' },
  ]) {
    await expect(call(req)).rejects.toMatchObject({ code: Code.InvalidArgument });
  }
  expect(() => { pageArgsWithoutPage(create(InvokeCommandRequestSchema, { name: "pr.revert", gesture: true })); }).toThrow("gesture and answer are a page's");
});
