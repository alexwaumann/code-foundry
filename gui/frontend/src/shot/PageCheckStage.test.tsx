import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { PageAccessView } from "@/api/page";
import { PageCheck } from "@/lib/pageCheck";
import { answerConfirm, useConfirmStore } from "@/stores/confirm";

const calls = vi.hoisted(() => ({ invoke: vi.fn(), action: vi.fn(), store: vi.fn(), open: vi.fn() }));
const grant = vi.hoisted(() => ({ page: null as unknown }));
vi.mock("@/api/command", async (orig) => ({
  ...(await orig<typeof import("@/api/command")>()),
  invokeCommand: calls.invoke,
  listCommands: () => Promise.resolve([{ name: "thread.list", readOnly: true, args: [] }, ...WRITES.map((name) => ({ name, args: [] }))]),
}));
vi.mock("@/api/page", async (orig) => ({
  ...(await orig<typeof import("@/api/page")>()),
  getPageFileStorage: () => Promise.resolve({}),
  setPageFileStorage: calls.store,
}));
vi.mock("@/api/artifactActions", async (orig) => ({ ...(await orig<typeof import("@/api/artifactActions")>()), runArtifactAction: calls.action }));
vi.mock("@/stores/gh", async (orig) => ({ ...(await orig<typeof import("@/stores/gh")>()), openUrl: calls.open }));
vi.mock("@/components/files/previewGrant", async (orig) => ({
  ...(await orig<typeof import("@/components/files/previewGrant")>()),
  usePreviewGrant: () => ({ preview: { url: `${PAGES}/preview/g1/board.html`, page: grant.page }, error: null, loading: false, retry: () => {} }),
}));
// The page's script took the focus, or a pointer rests over the hidden window: it counts as the user's.
vi.mock("@/lib/frameAttention", () => ({ watchFrameAttention: () => ({ present: () => true, stop: () => {} }) }));
vi.mock("@/stores/fileStamps", () => ({ fileWatcher: { watch: () => () => {}, check: () => {} } }));

const PAGES = "http://127.0.0.1:4100";
/** One of each kind of write a trusted page runs without a question. */
const WRITES = ["git.push", "pr.comment", "terminal.new", "file.export", "settings.set", "thread.send", "ui.notify"];
const { PageCheckStage } = await import("./PageCheckStage");
const { usePageCheckStage } = await import("./pageCheckRunner");

beforeEach(() => {
  for (const fn of Object.values(calls)) fn.mockReset();
  calls.invoke.mockResolvedValue({ message: "", resultJson: "[]" });
});
afterEach(() => {
  answerConfirm(false);
  cleanup();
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

// Nobody is at a page check (docs/notes/page-self-check.md), so nothing that writes may run in it,
// whatever the frame's focus says: these commands ask no question that would hold them back.
it("runs a page's reads and none of its writes", async () => {
  const { send, problem } = await checked({});
  send({ type: "cf:run", id: "read", verb: "thread.list", args: {} });
  await vi.waitFor(() => { expect(calls.invoke).toHaveBeenCalled(); });
  for (const verb of WRITES) send({ type: "cf:run", id: verb, verb, args: {} });
  await vi.waitFor(() => { expect(problem).toHaveBeenCalledTimes(WRITES.length); });
  for (const verb of WRITES) expect(problem).toHaveBeenCalledWith(expect.objectContaining({ kind: "bridge", call: verb, code: "gesture" }));
  send({ type: "cf:store", id: "s", key: "k", value: "v" });
  send({ type: "cf:open", url: "https://example.org" });
  expect(calls.invoke.mock.calls.map((c) => c[0] as string)).toEqual(["thread.list"]);
  expect(calls.store).not.toHaveBeenCalled();
  expect(calls.open).not.toHaveBeenCalled();
  expect(useConfirmStore.getState().pending).toBeNull();
});

it("gives a self-contained page no way to act", async () => {
  const { send } = await checked({ artifactSdk: true, artifactId: "a", documentId: "d" });
  send({ type: "cf:view:ready" });
  send({ type: "cf:view:invoke", instance: "artifact", version: 1, id: 1, command: "pr.comment", args: { repo: "o/r", number: 7, body: "hi" } });
  send({ type: "cf:view:credential", instance: "artifact", version: 1, id: 2, command: "token", args: {} });
  send({ type: "cf:run", id: "a", verb: "git.push", args: {} });
  await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
  expect(calls.action).not.toHaveBeenCalled();
  expect(calls.invoke).not.toHaveBeenCalled();
  expect(useConfirmStore.getState().pending).toBeNull();
});
