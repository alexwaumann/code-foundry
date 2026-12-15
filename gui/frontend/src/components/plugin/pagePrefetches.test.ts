import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Code, ConnectError } from "@connectrpc/connect";
import { PageReadFailureSchema } from "@/gen/codefoundry/v1/plugin_pb";
import type { PageHandle } from "@/components/files/NativePage";
import { PREFETCH_BACKOFF_MS, PREFETCH_DWELL_MS, PREFETCH_KEPT_MS, PREFETCH_MAX_CONCURRENT, PREFETCH_MAX_PER_WINDOW, resetPrefetch } from "@/stores/prefetch";
import { PagePrefetches } from "./pagePrefetches";

beforeEach(() => { vi.useFakeTimers(); resetPrefetch(); });
afterEach(() => { vi.useRealTimers(); });

const failure = (code: string) => new ConnectError("no such commit", Code.FailedPrecondition, undefined, [{ desc: PageReadFailureSchema, value: { code } }]);

function page() {
  const post = vi.fn();
  const read = vi.fn<(command: string, argsJson: string) => Promise<unknown>>(() => Promise.resolve());
  const prefetches = new PagePrefetches();
  let id = 0;
  const ask = (command: string, args: object = {}, may = true) => {
    prefetches.receive({ type: "cf:view:prefetch", id: ++id, command, args }, { post } as unknown as PageHandle, may ? read : null);
    return id;
  };
  return {
    prefetches, read, ask,
    end: (of: number) => prefetches.receive({ type: "cf:view:endPrefetch", id: of }, { post } as unknown as PageHandle, read),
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
  const left = p.ask("pr.detail", pr(1));
  p.ask("git.worktrees", { projectId: "p" });
  p.end(left);
  await vi.advanceTimersByTimeAsync(PREFETCH_DWELL_MS - 1);
  expect(p.read).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(p.read.mock.calls).toEqual([["git.worktrees", '{"projectId":"p"}']]);
  p.ask("pr.detail", pr(2));
  p.prefetches.stop();
  await p.rest("pr.detail", pr(3), false);
  expect(p.read).toHaveBeenCalledOnce();
  expect(p.refused()).toEqual([]);
});

it("tells the page's author what cannot be prefetched, and asks for none of it", async () => {
  const p = page();
  for (const command of ["git.compare", "pr.merge", "file.url", "companion.status", "nothing"]) await p.rest(command);
  expect(p.read).not.toHaveBeenCalled();
  expect(p.refused()).toEqual(["git.compare", "pr.merge", "file.url", "companion.status", "nothing"].map(name => name + " cannot be prefetched"));
});

it("counts each operation for itself, and all that run together", async () => {
  const p = page();
  for (let n = 0; n < 30; n++) await p.rest("pr.detail", pr(n));
  expect(p.read).toHaveBeenCalledTimes(PREFETCH_MAX_PER_WINDOW);
  p.read.mockImplementation(() => new Promise(() => {}));
  await p.rest("pr.diff", { ...pr(1), headSha: "a" });
  await p.rest("git.worktrees");
  expect(p.read).toHaveBeenCalledTimes(PREFETCH_MAX_PER_WINDOW + PREFETCH_MAX_CONCURRENT);
  await p.rest("pr.viewer");
  expect(p.read).toHaveBeenCalledTimes(PREFETCH_MAX_PER_WINDOW + PREFETCH_MAX_CONCURRENT);
});

it("does not ask again for what the daemon keeps", async () => {
  const p = page();
  await p.rest("pr.detail", pr(1));
  await p.rest("pr.detail", pr(1));
  expect(p.read).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(PREFETCH_KEPT_MS);
  await p.rest("pr.detail", pr(1));
  expect(p.read).toHaveBeenCalledTimes(2);
});

it("a failure stops its operation for a while, but not one that is only about its arguments", async () => {
  const p = page();
  p.read.mockRejectedValueOnce(failure("not-found")).mockRejectedValueOnce(failure("invalid")).mockRejectedValueOnce(failure("unavailable"));
  for (const commit of ["a", "b", "c", "d"]) await p.rest("git.commit", { commit });
  expect(p.read.mock.calls.map(([, args]) => args)).toEqual(['{"commit":"a"}', '{"commit":"b"}', '{"commit":"c"}']);
  expect(p.refused()).toEqual(["no such commit"]);
  await p.rest("pr.detail", pr(1));
  expect(p.read).toHaveBeenCalledTimes(4);
  await vi.advanceTimersByTimeAsync(PREFETCH_BACKOFF_MS);
  await p.rest("git.commit", { commit: "d" });
  expect(p.read).toHaveBeenCalledTimes(5);
});

it("takes the end of its page for no failure: the click that closed it was quicker than the read", async () => {
  const p = page();
  let fail!: (err: Error) => void;
  p.read.mockReturnValueOnce(new Promise((_, reject) => { fail = reject; }));
  await p.rest("pr.detail", pr(1));
  p.prefetches.stop();
  fail(failure("failed"));
  await p.rest("pr.detail", pr(2));
  expect(p.read).toHaveBeenCalledTimes(2);
  expect(p.refused()).toEqual([]);
});
