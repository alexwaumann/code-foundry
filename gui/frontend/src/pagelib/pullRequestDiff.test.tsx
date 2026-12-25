import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadSDK } from "./testSDK";

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const snap = { instance: "pr/1", version: 1, model: {}, state: null, draft: null, reads: ["diff.get", "diff.file"], commands: [], actions: [], requests: [], theme: {} };
const sha = (c: string) => c.repeat(40);
const patch = (to: string) => `diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-é\n+${to}\ndiff --git a/new.ts b/new.ts\nnew file mode 100644\n--- /dev/null\n+++ b/new.ts\n@@ -0,0 +1 @@\n+x\n`;

async function openPage() {
  const sdk = await loadSDK();
  // The hook loads it with its first read: here, so that no wait below is for the parser to load.
  await import("./code/patchFiles");
  const page = { ...sdk, base: sha("0"), files: {} as Record<string, object>, truncated: false, patch, fail: null as string | null, code: undefined as string | undefined };
  sdk.post.mockImplementation((data) => {
    const { type, id, command, args } = data as { type: string; id: number; command: string; args: { head?: string; base?: string; after?: string; path: string } };
    if (type !== "cf:view:read") return;
    const bytes = new TextEncoder().encode(page.patch(args.head?.[0] ?? ""));
    // The first part is text up to the é, and the second has its bytes.
    const cut = bytes.indexOf(0xc3);
    const part = !args.after ? { offset: 0, text: new TextDecoder().decode(bytes.slice(0, cut)) } : { offset: cut, contents: btoa(String.fromCharCode(...bytes.slice(cut))) };
    const read = command === "diff.file" ? page.files[args.path] : {
      base: { kind: "ref", ...(args.base && { ref: args.base }), commit: page.base }, head: { kind: "ref", ref: args.head ?? "", commit: args.head ?? "" },
      items: [], more: !args.after, ...(!args.after && { next: `${String(cut)}.${args.head ?? ""}` }), totals: { files: 0, added: 0, deleted: 0 }, skippedNames: 0, refusedFiles: 0, unmatchedPaths: [],
      etag: args.head ?? "", patch: { size: bytes.length, truncated: page.truncated, mime: "text/x-diff", ...part },
    };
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

  it("reads again when only the base moves, and pins every part to both commits", async () => {
    const page = await openPage();
    const at = (base: string) => ({ repo: "o/r", number: 1, headSha: sha("1"), baseSha: base });
    const asked = (base: string) => ({ repo: "o/r", number: 1, head: sha("1"), base });
    const { result, rerender } = renderHook(({ base }) => page.usePullRequestDiff(at(base)), { initialProps: { base: sha("0") } });
    await soon(() => { expect(result.current.data?.baseSha).toBe(sha("0")); });
    page.base = sha("d");
    page.patch = () => patch("rebased");
    rerender({ base: sha("0") });
    expect(page.counts("read")).toBe(2);
    rerender({ base: sha("d") });
    expect(result.current.loading).toBe(true);
    expect(result.current.data).toBeUndefined();
    await soon(() => { expect(result.current.data).toMatchObject({ headSha: sha("1"), baseSha: sha("d") }); });
    expect(result.current.data?.files[0]?.patch).toContain("+rebased\n");
    expect(page.sent("read").map(({ args }) => args)).toEqual([
      asked(sha("0")), { ...asked(sha("0")), after: `60.${sha("1")}` },
      asked(sha("d")), { ...asked(sha("d")), after: `60.${sha("1")}` },
    ]);
  });

  it("does not show a previous base when a new comparison fails", async () => {
    const page = await openPage();
    const { result, rerender } = renderHook(({ baseSha }) => page.usePullRequestDiff({ repo: "o/r", number: 1, headSha: sha("1"), baseSha }), { initialProps: { baseSha: sha("0") } });
    await soon(() => { expect(result.current.data?.baseSha).toBe(sha("0")); });
    page.fail = "Could not fetch the new comparison";
    rerender({ baseSha: sha("d") });
    await soon(() => { expect(result.current.error).toBe(page.fail); });
    expect(result.current.data).toBeUndefined();
    page.base = sha("d");
    page.fail = null;
    act(() => { result.current.reload(); });
    await soon(() => { expect(result.current.data?.baseSha).toBe(sha("d")); });
  });

  it("keeps the files when the base moves under the same patch", async () => {
    const page = await openPage();
    const { result, rerender } = renderHook(({ baseSha }) => page.usePullRequestDiff({ repo: "o/r", number: 1, headSha: sha("1"), baseSha }), { initialProps: { baseSha: sha("0") } });
    await soon(() => { expect(result.current.data).toBeDefined(); });
    const files = result.current.data?.files;
    page.base = sha("d");
    rerender({ baseSha: sha("d") });
    await soon(() => { expect(result.current.data?.baseSha).toBe(sha("d")); });
    expect(result.current.data?.files).toBe(files);
  });

  it("does not take the patch of another base for the one asked for", async () => {
    const page = await openPage();
    const { result } = renderHook(() => page.usePullRequestDiff({ repo: "o/r", number: 1, headSha: sha("1"), baseSha: sha("d") }));
    await soon(() => { expect(result.current).toMatchObject({ loading: false, code: "changed" }); });
    expect(result.current.data).toBeUndefined();
    page.base = sha("d");
    act(() => { result.current.reload(); });
    await soon(() => { expect(result.current.data?.baseSha).toBe(sha("d")); });
    expect(result.current.error).toBeUndefined();
  });

  it("reads the rest of a file once, and again after that failed", async () => {
    const page = await openPage();
    const { result } = renderHook(() => page.usePullRequestDiff({ repo: "o/r", number: 1, headSha: sha("1"), baseSha: sha("0") }));
    await soon(() => { expect(result.current.data).toBeDefined(); });
    const [a, added] = result.current.data?.files ?? [];
    expect(added?.expand).toBeUndefined();
    page.files["a.ts"] = { exists: true, text: "", truncated: true, binary: false };
    await expect(a?.expand?.()).rejects.toThrow("over 1 MiB");
    page.files["a.ts"] = { exists: true, text: "1\n", truncated: false, binary: false };
    await expect(a?.expand?.()).resolves.toBe("1\n");
    await a?.expand?.();
    // "diff.file" reads the head's side alone.
    const reads = page.sent("read").filter(({ command }) => command === "diff.file");
    expect(reads).toHaveLength(2);
    expect(reads[0]?.args).toEqual({ repo: "o/r", number: 1, side: sha("1"), path: "a.ts" });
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
