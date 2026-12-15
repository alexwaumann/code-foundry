import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadSDK } from "./testSDK";

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const snap = { instance: "pr/1", version: 1, model: {}, state: null, draft: null, reads: ["pr.diff", "pr.file"], commands: [], actions: [], requests: [], events: [], theme: {} };
const sha = (c: string) => c.repeat(40);
const patch = (to: string) => `diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-é\n+${to}\ndiff --git a/new.ts b/new.ts\nnew file mode 100644\n--- /dev/null\n+++ b/new.ts\n@@ -0,0 +1 @@\n+x\n`;

async function openPage() {
  const sdk = await loadSDK();
  const page = { ...sdk, files: {} as Record<string, object>, truncated: false, patch, fail: null as string | null, code: undefined as string | undefined };
  sdk.post.mockImplementation((data) => {
    const { type, id, command, args } = data as { type: string; id: number; command: string; args: { headSha: string; part: number; path: string } };
    if (type !== "cf:view:read") return;
    const bytes = new TextEncoder().encode(page.patch(args.headSha[0] ?? ""));
    // The first part ends inside the é.
    const cut = bytes.indexOf(0xc3) + 1;
    const read = command === "pr.file" ? page.files[args.path] : { revision: args.headSha, headSha: args.headSha, baseSha: sha("0"), truncated: page.truncated, more: args.part === 0, contents: btoa(String.fromCharCode(...(args.part === 0 ? bytes.slice(0, cut) : bytes.slice(cut)))) };
    setTimeout(() => { sdk.deliver("response", { id, result: page.fail ? { ok: false, error: page.fail, code: page.code } : { ok: true, asked: false, exitCode: 0, message: "", data: read } }); });
  });
  sdk.deliver("snapshot", snap);
  return page;
}
const soon = (check: () => void) => act(() => vi.waitFor(check));

describe("usePullRequestDiff", () => {
  it("has the patch in files, and the last one until a newer head is read", async () => {
    const page = await openPage();
    const { result, rerender } = renderHook(({ headSha }) => page.usePullRequestDiff({ repo: "o/r", number: 1, headSha }), { initialProps: { headSha: sha("1") } });
    expect(result.current.loading).toBe(true);
    await soon(() => { expect(result.current.data).toMatchObject({ headSha: sha("1"), baseSha: sha("0"), truncated: false, files: [{ path: "a.ts", added: 1, deleted: 1 }, { path: "new.ts", status: "added" }] }); });
    expect(result.current.data?.files[0]?.patch).toContain("-é\n+1\n");
    rerender({ headSha: sha("2") });
    expect(result.current.data?.headSha).toBe(sha("1"));
    await soon(() => { expect(result.current.data?.headSha).toBe(sha("2")); });
    page.fail = "Sorry, the diff exceeded the maximum number of files (300).";
    page.code = "too-large";
    act(() => { result.current.reload(); });
    await soon(() => { expect(result.current).toMatchObject({ error: page.fail, code: "too-large", data: { headSha: sha("2") } }); });
    page.fail = "GitHub does not answer.";
    page.code = undefined;
    rerender({ headSha: sha("3") });
    await soon(() => { expect(result.current).toMatchObject({ loading: false, error: "GitHub does not answer.", data: { headSha: sha("2") } }); });
    expect(result.current).not.toHaveProperty("code");
    page.fail = null;
    act(() => { result.current.reload(); });
    await soon(() => { expect(result.current.data?.headSha).toBe(sha("3")); });
    expect(result.current.error).toBeUndefined();
  });

  it("reads the rest of a file once, and again after that failed", async () => {
    const page = await openPage();
    const { result } = renderHook(() => page.usePullRequestDiff({ repo: "o/r", number: 1, headSha: sha("1") }));
    await soon(() => { expect(result.current.data).toBeDefined(); });
    const [a, added] = result.current.data?.files ?? [];
    expect(added?.expand).toBeUndefined();
    page.files["a.ts"] = { contents: "", truncated: true, binary: false, notFound: false };
    await expect(a?.expand?.()).rejects.toThrow("over 1 MiB");
    page.files["a.ts"] = { contents: btoa("1\n"), truncated: false, binary: false, notFound: false };
    await expect(a?.expand?.()).resolves.toBe("1\n");
    await a?.expand?.();
    expect(page.sent("read").filter(({ command }) => command === "pr.file")).toHaveLength(2);
  });

  it("does not say how to read the rest of a file whose own part was cut", async () => {
    const page = await openPage();
    page.truncated = true;
    page.patch = (to) => [patch(to), patch(to).replaceAll("a.ts", "cut.ts").split("diff --git a/new.ts")[0]].join("");
    const { result } = renderHook(() => page.usePullRequestDiff({ repo: "o/r", number: 1, headSha: sha("1") }));
    await soon(() => { expect(result.current.data?.truncated).toBe(true); });
    expect(result.current.data?.files.map(({ path, expand }) => [path, !!expand])).toEqual([["a.ts", true], ["new.ts", false], ["cut.ts", false]]);
  });

  it("reads nothing for null", async () => {
    const page = await openPage();
    const { result } = renderHook(() => page.usePullRequestDiff(null));
    expect(result.current).toMatchObject({ loading: false });
    expect(page.counts("read")).toBe(0);
  });
});
