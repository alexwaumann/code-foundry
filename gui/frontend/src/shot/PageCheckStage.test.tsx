import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { PageAccessView } from "@/api/page";
import { noGesture } from "@/api/pageFailure";
import { PageCheck, type PageCheckReport } from "@/lib/pageCheck";
import { answerConfirm, useConfirmStore } from "@/stores/confirm";

const calls = vi.hoisted(() => ({ invoke: vi.fn(), action: vi.fn(), store: vi.fn(), open: vi.fn(), read: vi.fn(), answerRead: vi.fn() }));
const documents = vi.hoisted(() => ({ get: vi.fn() }));
const grant = vi.hoisted(() => ({ page: null as unknown }));
vi.mock("@/api/command", async (orig) => ({
  ...(await orig<typeof import("@/api/command")>()),
  invokeCommand: calls.invoke,
  listCommands: () => Promise.resolve([{ name: "page.check", readOnly: true, args: [] }, ...WRITES.map((name) => ({ name, args: [] }))]),
}));
vi.mock("@/api/page", async (orig) => ({
  ...(await orig<typeof import("@/api/page")>()),
  getArtifactDocument: documents.get,
  getPageFileStorage: () => Promise.resolve({}),
  setPageFileStorage: calls.store,
}));
vi.mock("@/api/artifactActions", async (orig) => ({ ...(await orig<typeof import("@/api/artifactActions")>()), runArtifactAction: calls.action }));
vi.mock("@/api/artifactResources", async (orig) => ({ ...(await orig<typeof import("@/api/artifactResources")>()), readArtifactResource: calls.read }));
vi.mock("@/stores/gh", async (orig) => ({ ...(await orig<typeof import("@/stores/gh")>()), openUrl: calls.open }));
vi.mock("@/components/files/previewGrant", async (orig) => ({
  ...(await orig<typeof import("@/components/files/previewGrant")>()),
  usePreviewGrant: () => ({ preview: { url: `${PAGES}/preview/g1/board.html`, page: grant.page }, error: null, loading: false, retry: () => {} }),
}));
// The page's script took the focus, or a pointer rests over the hidden window: it counts as the user's.
vi.mock("@/lib/frameAttention", () => ({ watchFrameAttention: () => ({ present: () => true, stop: () => {} }) }));
vi.mock("@/stores/fileStamps", () => ({ fileWatcher: { watch: () => () => {}, check: () => {} } }));

const PAGES = "http://127.0.0.1:4100";
/** One of each kind of write a trusted page runs without a question: commands, and the app's actions. */
const WRITES = ["search.record", "search.seen", "notification.seen", "ember.task.add"];
const ACTIONS = ["terminal.remove", "page.export"];
const { PageCheckStage } = await import("./PageCheckStage");
const { usePageCheckStage } = await import("./pageCheckRunner");

beforeEach(() => {
  for (const fn of Object.values(calls)) fn.mockReset();
  calls.read.mockReturnValue(new Promise((resolve) => { calls.answerRead.mockImplementation(resolve); }));
  calls.invoke.mockResolvedValue({ message: "", resultJson: "[]" });
});
afterEach(() => {
  answerConfirm(false);
  cleanup();
  vi.unstubAllGlobals();
});

/** The check's frame for a trusted page; send posts as its document, problems what the check saw. */
async function checked(page: Partial<PageAccessView>) {
  grant.page = { path: "/p/board.html", trusted: true, ownerThread: "t-1", owners: [{ thread: "t-1" }], ...page };
  const check = new PageCheck({ now: () => 0, later: () => () => {}, settleMs: 5000, maxHeight: 2400, onDone: () => {} });
  const problem = vi.spyOn(check, "problem");
  usePageCheckStage.setState({ job: { id: "c", path: "/p/board.html", threadId: "t-1", check }, height: 300 });
  render(<PageCheckStage />);
  const frame = screen.getByTestId<HTMLIFrameElement>("page-check-frame");
  const nonce = /[?&]cf-nonce=([0-9a-f]+)/.exec(frame.getAttribute("src") ?? "")?.[1] ?? "";
  const send = (data: object) => {
    act(() => {
      window.dispatchEvent(new MessageEvent("message", { data: { cf: 1, nonce, ...data }, origin: PAGES, source: frame.contentWindow }));
    });
  };
  fireEvent.load(frame);
  send({ type: "cf:hello" });
  await act(async () => { await Promise.resolve(); });
  return { send, problem };
}

// Nobody is at a page check, so nothing that writes may run in it, whatever the frame's focus
// says: these commands ask no question that would hold them back.
it("runs a page's reads and none of its writes", async () => {
  const { send, problem } = await checked({});
  send({ type: "cf:run", id: "read", verb: "page.check", args: {} });
  await vi.waitFor(() => { expect(calls.invoke).toHaveBeenCalled(); });
  for (const verb of WRITES) send({ type: "cf:run", id: verb, verb, args: {} });
  for (const name of ACTIONS) send({ type: "cf:invoke", id: name, name, args: {} });
  await vi.waitFor(() => { expect(problem).toHaveBeenCalledTimes(WRITES.length + ACTIONS.length); });
  for (const verb of [...WRITES, ...ACTIONS]) expect(problem).toHaveBeenCalledWith(expect.objectContaining({ kind: "bridge", call: verb, code: "gesture" }));
  send({ type: "cf:store", id: "s", key: "k", value: "v" });
  send({ type: "cf:open", url: "https://example.org" });
  expect(calls.invoke.mock.calls.map((c) => c[0] as string)).toEqual(["page.check"]);
  expect(calls.action).not.toHaveBeenCalled();
  expect(calls.store).not.toHaveBeenCalled();
  expect(calls.open).not.toHaveBeenCalled();
  expect(useConfirmStore.getState().pending).toBeNull();
});

/** The document of a self-contained page in the check's frame, over the native port the shot window has. */
async function checkedDocument(html = "<!-- cf:artifact v1 -->\n<main>A page</main>") {
  const sent: Record<string, unknown>[] = [];
  vi.stubGlobal("webkit", { messageHandlers: { pageViews: { postMessage: (m: Record<string, unknown>) => sent.push(m) } } });
  documents.get.mockResolvedValue(new TextEncoder().encode(html));
  grant.page = { path: "/p/board.html", trusted: true, ownerThread: "t-1", owners: [{ thread: "t-1" }], artifactSdk: true, artifactId: "a", documentId: "d" };
  let now = 0;
  let tick = () => {};
  const done = vi.fn<(r: PageCheckReport) => void>();
  const check = new PageCheck({
    now: () => now, later: (fn) => { tick = fn; return () => { tick = () => {}; }; }, settleMs: 5000, maxHeight: 2400, onDone: done,
    onHeight: (height) => { usePageCheckStage.setState({ height }); },
  });
  usePageCheckStage.setState({ job: { id: "c", path: "/p/board.html", threadId: "t-1", check }, height: check.height() });
  render(<PageCheckStage />);
  await screen.findByTestId("page-check-frame");
  const mount = sent.find((m) => m.type === "mount") as { id: string; srcDoc: string };
  const deliver = (packet: object) => {
    act(() => { window.dispatchEvent(new CustomEvent("cf-page-view", { detail: { id: mount.id, packet, present: true } })); });
  };
  const say = (msg: object) => { deliver({ type: "message", origin: "null", json: JSON.stringify(msg) }); };
  const posts = () => sent.filter((m) => m.type === "post").map((m) => m.data as Record<string, unknown>);
  return {
    mount, say, posts, done, deliver,
    run: (ms: number) => {
      for (const end = now + ms; now < end;) {
        now += 100;
        act(() => { tick(); });
      }
    },
    /** Answers the check's last ping as a document that is this tall. */
    pong: (height: number) => { say({ type: "cf:view:pong", id: posts().filter((m) => m.type === "cf:view:ping").at(-1)?.id, height }); },
  };
}

it("renders a self-contained page as one, as tall as it is, and reports it clean", async () => {
  const d = await checkedDocument();
  expect(d.mount.srcDoc).toContain('type="importmap"');
  d.say({ type: "cf:view:ready" });
  expect(d.posts()).toContainEqual(expect.objectContaining({ type: "cf:view:snapshot", capture: true }));
  d.deliver({ type: "load" });
  d.say({ type: "cf:view:read", version: 1, id: 1, command: "thread.list", args: {} });
  d.run(1000);
  expect(d.posts().some((m) => m.type === "cf:view:ping")).toBe(false);
  await act(async () => { calls.answerRead({ ok: true, data: [] }); await Promise.resolve(); });
  d.run(700);
  d.pong(900);
  expect(screen.getByTestId("page-check-stage").style.height).toBe("900px");
  d.run(700);
  d.pong(916);
  d.run(200);
  expect(d.done).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    loaded: true, settled: true, failure: "", problems: [], calls: 1, height: 900, pageHeight: 916, documentId: d.mount.id,
  }));
});

it("reports what went wrong in a self-contained page, at the lines of its file", async () => {
  const d = await checkedDocument();
  const before = d.mount.srcDoc.split("<!-- cf:artifact v1 -->")[0]?.split("\n").length ?? 0;
  d.say({ type: "cf:view:ready" });
  d.deliver({ type: "load" });
  d.say({ type: "cf:view:failed", kind: "error", message: "ReferenceError: totl", where: `cf-document://plugin/A/index.html:${String(before + 1)}:7` });
  d.say({ type: "cf:view:failed", kind: "load", message: "https://example.org/a.js", where: "" });
  d.say({ type: "cf:view:refused", call: 'cf.read("thraed.list")', code: "invalid", error: 'there is no read "thraed.list"' });
  // The page stays up: the rest of it runs and is checked too.
  d.say({ type: "cf:view:read", version: 1, id: 1, command: "thread.list", args: {} });
  await act(async () => { calls.answerRead({ ok: false, code: "failed", error: "no" }); await Promise.resolve(); });
  d.run(700);
  d.pong(420);
  d.run(700);
  d.pong(420);
  d.run(200);
  expect(d.done.mock.calls[0]?.[0].problems).toEqual([
    { kind: "script", call: "", code: "", message: "ReferenceError: totl", where: "board.html:2:7", count: 1 },
    { kind: "resource", call: "", code: "", message: "", where: "https://example.org/a.js", count: 1 },
    { kind: "bridge", call: 'cf.read("thraed.list")', code: "invalid", message: 'there is no read "thraed.list"', where: "", count: 1 },
    { kind: "bridge", call: 'cf.read("thread.list")', code: "failed", message: "no", where: "", count: 1 },
  ]);
});

it("says why there is no render of a self-contained page", async () => {
  const d = await checkedDocument();
  d.deliver({ type: "failed", reason: "The page's process ended" });
  expect(d.done).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ loaded: false, failure: "Could not render this page: The page's process ended" }));
});

// Even with a click that the window says it had.
it("gives a self-contained page no way to act", async () => {
  const d = await checkedDocument();
  d.say({ type: "cf:view:ready" });
  d.say({ type: "cf:view:invoke", version: 1, id: 1, command: "pr.comment", args: { repo: "o/r", number: 7, body: "hi" } });
  d.say({ type: "cf:view:credential", version: 1, id: 2, command: "token", args: {} });
  d.say({ type: "cf:run", id: "a", verb: "memory.add", args: {} });
  await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
  for (const id of [1, 2]) expect(d.posts()).toContainEqual(expect.objectContaining({ type: "cf:view:response", id, result: noGesture }));
  expect(calls.action).not.toHaveBeenCalled();
  expect(calls.invoke).not.toHaveBeenCalled();
  expect(useConfirmStore.getState().pending).toBeNull();
});
