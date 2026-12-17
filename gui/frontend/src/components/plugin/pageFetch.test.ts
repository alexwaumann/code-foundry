import { afterEach, expect, it, vi } from "vitest";
import { documentFetch } from "@/api/documentFetch";
import { failed } from "@/api/pageFailure";
import type { PageFailure } from "@/pagelib/result";
import type { PageHandle } from "@/components/files/NativePage";
import { fetchCallOf, PageFetches } from "./pageFetch";

vi.mock("@/api/documentFetch", () => ({ documentFetch: vi.fn() }));
afterEach(() => { vi.resetAllMocks(); });

const args = { url: "https://api.test/items", method: "POST", headers: { Accept: "text/plain" }, body: "x", timeout: 1000.5 };
const caller = { instance: "i", binding: "b" };
const answer = { ok: true as const, data: { status: 500, statusText: "Broken", headers: {}, body: "no", url: args.url } };

function open() {
  const post = vi.fn();
  const port = { post } as unknown as PageHandle;
  const fetches = new PageFetches();
  return { post, port, fetches, send: (msg: Record<string, unknown>, refused: PageFailure | false = false) => fetches.receive(msg, port, caller, refused) };
}
const reply = (id: number, result: object) => [{ type: "cf:view:response", id, result }, "*"];

it("takes only requests the SDK could have sent", () => {
  expect(fetchCallOf(args)).toEqual({ url: args.url, method: "POST", headers: args.headers, body: "x", timeoutMs: 1001 });
  expect(fetchCallOf({ ...args, timeout: 1e9 })?.timeoutMs).toBe(120_000);
  for (const bad of [null, "x", {}, { ...args, url: "" }, { ...args, body: {} }, { ...args, timeout: 0 }, { ...args, timeout: "1" },
    { ...args, headers: ["a"] }, { ...args, headers: { a: 1 } }, { ...args, body: "x".repeat(3 << 20) }]) {
    expect(fetchCallOf(bad)).toBeNull();
  }
});

it("asks with the shell's caller and answers any HTTP status", async () => {
  const { post, send } = open();
  vi.mocked(documentFetch).mockResolvedValue(answer);
  expect(send({ type: "cf:view:read", id: 1 })).toBe(false);
  expect(send({ type: "cf:view:fetch", id: 1, args, instance: "forged", binding: "forged" })).toBe(true);
  expect(documentFetch).toHaveBeenCalledWith(caller, expect.objectContaining({ url: args.url }), expect.any(AbortSignal));
  await vi.waitFor(() => { expect(post).toHaveBeenCalledWith(...reply(1, answer)); });
});

it("refuses a malformed, paused or ninth request without asking the daemon", () => {
  const { post, send } = open();
  vi.mocked(documentFetch).mockReturnValue(new Promise(() => {}));
  send({ type: "cf:view:fetch", id: 1, args: {} });
  send({ type: "cf:view:fetch", id: 2, args }, failed("unavailable", "paused"));
  expect(post.mock.calls).toEqual([reply(1, { ok: false, code: "invalid", error: "this request cannot be sent" }), reply(2, { ok: false, code: "unavailable", error: "paused" })]);
  expect(documentFetch).not.toHaveBeenCalled();
  for (let id = 1; id <= 9; id++) send({ type: "cf:view:fetch", id, args });
  expect(documentFetch).toHaveBeenCalledTimes(8);
  expect(post).toHaveBeenLastCalledWith(...reply(9, { ok: false, code: "too-many", error: "this page already has 8 requests running, the most it may have" }));
});

it("drops the late answer of a cancelled request and tells the document when it stops them", async () => {
  const { post, port, fetches, send } = open();
  let finish!: (result: typeof answer) => void;
  vi.mocked(documentFetch).mockReturnValueOnce(new Promise(done => { finish = done; })).mockReturnValue(new Promise(() => {}));
  send({ type: "cf:view:fetch", id: 1, args });
  send({ type: "cf:view:cancelFetch", id: 1 });
  finish(answer);
  await Promise.resolve();
  expect(post).not.toHaveBeenCalled();
  send({ type: "cf:view:fetch", id: 2, args });
  fetches.stop(port);
  expect(vi.mocked(documentFetch).mock.calls.map(c => c[2].aborted)).toEqual([true, true]);
  expect(post.mock.calls).toEqual([reply(2, { ok: false, code: "cancelled", error: "this call was cancelled" })]);
});
