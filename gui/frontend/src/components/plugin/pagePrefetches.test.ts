// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Code, ConnectError } from "@connectrpc/connect";
import { PageCallFailureSchema } from "@/gen/codefoundry/v1/plugin_pb";
import { PREFETCH_BACKOFF_MS, PREFETCH_DWELL_MS, PREFETCH_KEPT_MS, PREFETCH_MAX_CONCURRENT, PREFETCH_MAX_PER_WINDOW, resetPrefetch } from "@/stores/prefetch";
import { PagePrefetches } from "./pagePrefetches";

beforeEach(() => { vi.useFakeTimers(); resetPrefetch(); });
afterEach(() => { vi.useRealTimers(); });

const failure = (code: string) => new ConnectError("no such commit", Code.FailedPrecondition, undefined, [{ desc: PageCallFailureSchema, value: { code } }]);

function page() {
  const post = vi.fn();
  const read = vi.fn<(command: string, argsJson: string) => Promise<unknown>>(() => Promise.resolve());
  const prefetches = new PagePrefetches();
  let id = 0;
  const ask = (command: string, args: object = {}, may = true, pressed = false) => {
    prefetches.receive({ type: "cf:view:prefetch", id: ++id, command, args }, { post }, may ? read : null, pressed);
    return id;
  };
  return {
    prefetches, read, ask,
    end: (of: number) => prefetches.receive({ type: "cf:view:endPrefetch", id: of }, { post }, read),
    rest: async (command: string, args?: object, may?: boolean) => {
      ask(command, args, may);
      await vi.advanceTimersByTimeAsync(PREFETCH_DWELL_MS);
    },
    refused: () => post.mock.calls.map(([msg]) => (msg as { error: string }).error),
  };
}
const pr = (number: number) => ({ repo: "o/r", number });

it("reads after a dwell that nothing ended: the page, its way out of view, or the page's own limit", async () => {
  const p = page();
  const left = p.ask("pr.get", pr(1));
  p.ask("worktree.list", { project: "p" });
  p.end(left);
  await vi.advanceTimersByTimeAsync(PREFETCH_DWELL_MS - 1);
  expect(p.read).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(p.read.mock.calls).toEqual([["worktree.list", '{"project":"p"}']]);
  p.ask("pr.get", pr(2));
  p.prefetches.stop();
  await p.rest("pr.get", pr(3), false);
  expect(p.read).toHaveBeenCalledOnce();
  expect(p.refused()).toEqual([]);
});

it("reads at once when the pointer has just pressed in the page, within the same limits", () => {
  const p = page();
  p.ask("pr.get", pr(1), true, true);
  expect(p.read.mock.calls).toEqual([["pr.get", '{"repo":"o/r","number":1}']]);
  // One that may not prefetch now (out of view) is not read at a press either.
  p.ask("pr.get", pr(2), false, true);
  expect(p.read).toHaveBeenCalledOnce();
  for (let n = 3; n < 30; n++) p.ask("pr.get", pr(n), true, true);
  expect(p.read).toHaveBeenCalledTimes(PREFETCH_MAX_CONCURRENT);
});

it("starts at a press what a hover asked for before it, once", async () => {
  const p = page();
  p.ask("pr.get", pr(1));
  const left = p.ask("pr.get", pr(2));
  p.end(left);
  // The click's own message, an invoke, comes with the press.
  p.prefetches.receive({ type: "cf:view:invoke", id: 9 }, { post: vi.fn() }, p.read, true);
  expect(p.read.mock.calls).toEqual([["pr.get", '{"repo":"o/r","number":1}']]);
  await vi.advanceTimersByTimeAsync(PREFETCH_DWELL_MS);
  expect(p.read).toHaveBeenCalledOnce();
});

it("tells the page's author what cannot be prefetched, and asks for none of it", async () => {
  const p = page();
  for (const command of ["action.run", "pr.merge", "file.read", "terminal.new", "nothing"]) await p.rest(command);
  expect(p.read).not.toHaveBeenCalled();
  expect(p.refused()).toEqual(["action.run", "pr.merge", "file.read", "terminal.new", "nothing"].map(name => name + " cannot be prefetched"));
});

it("counts each operation for itself, and all that run together", async () => {
  const p = page();
  for (let n = 0; n < 30; n++) await p.rest("pr.get", pr(n));
  expect(p.read).toHaveBeenCalledTimes(PREFETCH_MAX_PER_WINDOW);
  p.read.mockImplementation(() => new Promise(() => {}));
  await p.rest("diff.get", { ...pr(1), head: "a" });
  await p.rest("worktree.list");
  expect(p.read).toHaveBeenCalledTimes(PREFETCH_MAX_PER_WINDOW + PREFETCH_MAX_CONCURRENT);
  await p.rest("pr.list");
  expect(p.read).toHaveBeenCalledTimes(PREFETCH_MAX_PER_WINDOW + PREFETCH_MAX_CONCURRENT);
});

it("does not ask again for what the daemon keeps", async () => {
  const p = page();
  await p.rest("pr.get", pr(1));
  await p.rest("pr.get", pr(1));
  expect(p.read).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(PREFETCH_KEPT_MS);
  await p.rest("pr.get", pr(1));
  expect(p.read).toHaveBeenCalledTimes(2);
});

it("a failure stops its operation for a while, but not one that is only about its arguments", async () => {
  const p = page();
  p.read.mockRejectedValueOnce(failure("not-found")).mockRejectedValueOnce(failure("invalid")).mockRejectedValueOnce(failure("unavailable"));
  for (const commit of ["a", "b", "c", "d"]) await p.rest("git.log", { commit });
  expect(p.read.mock.calls.map(([, args]) => args)).toEqual(['{"commit":"a"}', '{"commit":"b"}', '{"commit":"c"}']);
  expect(p.refused()).toEqual(["no such commit"]);
  await p.rest("pr.get", pr(1));
  expect(p.read).toHaveBeenCalledTimes(4);
  await vi.advanceTimersByTimeAsync(PREFETCH_BACKOFF_MS);
  await p.rest("git.log", { commit: "d" });
  expect(p.read).toHaveBeenCalledTimes(5);
});

it("takes the end of its page for no failure: the click that closed it was quicker than the read", async () => {
  const p = page();
  let fail!: (err: Error) => void;
  p.read.mockReturnValueOnce(new Promise((_, reject) => { fail = reject; }));
  await p.rest("pr.get", pr(1));
  p.prefetches.stop();
  fail(failure("failed"));
  await p.rest("pr.get", pr(2));
  expect(p.read).toHaveBeenCalledTimes(2);
  expect(p.refused()).toEqual([]);
});
