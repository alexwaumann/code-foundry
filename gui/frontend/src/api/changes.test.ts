// @vitest-environment node
import { base64Encode } from "@bufbuild/protobuf/wire";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ComparedFile, GitFileVersion } from "@/pagelib/operations";
import { EMPTY_TREE } from "@/surfaces/diffTarget";
import { MOST_FILES, readChangedFile, readChanges } from "./changes";
import type { CompareTarget } from "./compare";
import { failed, FailedRead } from "./pageFailure";

const read = vi.hoisted(() => vi.fn());
vi.mock("./reads", () => ({ read }));

const sha = "a".repeat(40);
const worker: CompareTarget = { projectId: "repo-cf", worktree: "/code/feat", base: { kind: "merge-base" }, head: { kind: "working" } };
const pinned: CompareTarget = { ...worker, base: { kind: "ref", ref: sha } };
const file = (path: string): ComparedFile => ({ path, status: "modified", added: 1, deleted: 0, binary: false, submodule: false, headEtag: "" });
const page = (items: ComparedFile[], next?: string) => ({
  base: { kind: "merge-base", ref: "origin/main", commit: sha }, head: { kind: "working-tree" },
  items, more: !!next, ...(next && { next }), totals: { files: 3, added: 3, deleted: 0 }, skippedNames: 1, refusedFiles: 2, unmatchedPaths: [], etag: "e1",
});
const changed = () => new FailedRead(failed("changed", "the comparison has changed: start again"));

beforeEach(() => { read.mockReset(); });

describe("readChanges", () => {
  it("reads every page of the worker's comparison by name and keeps the totals of all", async () => {
    const signal = new AbortController().signal;
    read.mockResolvedValueOnce(page([file("a.ts"), file("b.ts")], "2")).mockResolvedValueOnce(page([file("c.ts")]));
    const view = await readChanges(worker, signal);
    expect(read.mock.calls).toEqual([
      ["diff.get", { project: "repo-cf", worktree: "/code/feat", base: "merge-base", head: "working" }, { signal }],
      ["diff.get", { project: "repo-cf", worktree: "/code/feat", base: "merge-base", head: "working", after: "2" }, { signal }],
    ]);
    expect(view.files.map((f) => [f.path, f.status])).toEqual([["a.ts", "M"], ["b.ts", "M"], ["c.ts", "M"]]);
    expect(view).toMatchObject({
      truncated: false, totalFiles: 3, totalAdded: 3, skippedNames: 1, refusedFiles: 2, baseRef: "origin/main", error: "",
      base: { label: "origin/main", sha }, head: { label: "Working tree", sha: "" },
    });
  });

  it("stops at the files the Diff tab listed, and says that there are more", async () => {
    const full = Array.from({ length: 2000 }, (_, i) => file(`f${String(i)}`));
    for (let i = 0; i < 6; i++) read.mockResolvedValueOnce(page(full, String(i + 1)));
    const view = await readChanges(worker);
    expect(read).toHaveBeenCalledTimes(MOST_FILES / 2000);
    expect(view.files).toHaveLength(MOST_FILES);
    expect(view.truncated).toBe(true);
  });

  it("starts once more when the checkout changed between two pages; another failure is the read's", async () => {
    read.mockResolvedValueOnce(page([file("a.ts")], "2")).mockRejectedValueOnce(changed()).mockResolvedValueOnce(page([file("b.ts")]));
    expect((await readChanges(worker)).files.map((f) => f.path)).toEqual(["b.ts"]);
    expect(read.mock.calls.map(([, args]) => (args as { after?: string }).after)).toEqual([undefined, "2", undefined]);

    read.mockReset();
    read.mockRejectedValueOnce(changed()).mockRejectedValueOnce(changed());
    await expect(readChanges(worker)).rejects.toThrow(/has changed/);
    read.mockRejectedValueOnce(new FailedRead(failed("not-found", "no checkout at /code/feat")));
    await expect(readChanges(worker)).rejects.toThrow("no checkout at /code/feat");
    expect(read).toHaveBeenCalledTimes(3);
  });

  it("names a merge base without a commit the empty tree, and reads that side as empty", async () => {
    read.mockResolvedValueOnce({ ...page([]), base: { kind: "merge-base" } });
    const view = await readChanges(worker);
    expect(view.base).toEqual({ source: { kind: "merge-base" }, label: "HEAD", sha: EMPTY_TREE });
    read.mockResolvedValue({ exists: false, etag: "none", size: 0, binary: false, submodule: false, truncated: false });
    await readChangedFile({ ...worker, base: { kind: "ref", ref: view.base.sha } }, "a.ts", "");
    expect(read.mock.calls.slice(1).map(([, args]) => (args as { side: string }).side)).toEqual(["empty", "working"]);
  });
});

describe("readChangedFile", () => {
  const version = (v: Partial<GitFileVersion>): GitFileVersion => ({ exists: true, etag: "x", size: 1, binary: false, submodule: false, truncated: false, ...v });
  const absent = version({ exists: false });
  const sides = (old: GitFileVersion, now: GitFileVersion) => { read.mockResolvedValueOnce(old).mockResolvedValueOnce(now); };

  it("reads the old side at the list's commit and old path, and the new one on disk", async () => {
    const signal = new AbortController().signal;
    sides(version({ text: "a\n" }), version({ text: "b\n" }));
    const got = await readChangedFile(pinned, "new.ts", "old.ts", signal);
    expect(read.mock.calls).toEqual([
      ["diff.file", { project: "repo-cf", worktree: "/code/feat", side: sha, path: "old.ts" }, { signal }],
      ["diff.file", { project: "repo-cf", worktree: "/code/feat", side: "working", path: "new.ts" }, { signal }],
    ]);
    expect(got).toEqual({
      old: { present: true, text: "a\n", truncated: false, binary: false, submodule: false },
      new: { present: true, text: "b\n", truncated: false, binary: false, submodule: false },
      status: "R", error: "",
    });
  });

  it.each([
    ["added", absent, version({ text: "a" }), "A"],
    ["deleted", version({ text: "a" }), absent, "D"],
    ["changed", version({ text: "a" }), version({ text: "b" }), "M"],
    ["cut short", version({ text: "a", truncated: true }), version({ text: "a" }), "M"],
    ["the same again", version({ text: "a" }), version({ text: "a" }), ""],
    ["gone from both", absent, absent, ""],
  ])("says how a file differs, as the daemon does: %s", async (_name, old, now, status) => {
    sides(old, now);
    expect((await readChangedFile(pinned, "a.ts", "")).status).toBe(status);
  });

  it("decodes text that is not UTF-8, and keeps an image's bytes only when asked and whole", async () => {
    const bytes = Uint8Array.of(0x89, 0x50, 0x4e, 0x47);
    sides(version({ contents: base64Encode(Uint8Array.of(0x61, 0xff)) }), version({ text: "a" }));
    expect((await readChangedFile(pinned, "a.txt", "")).old.text).toBe("a\uFFFD");

    const image = version({ binary: true, contents: base64Encode(bytes) });
    sides(version({ ...image, truncated: true }), image);
    const got = await readChangedFile(pinned, "a.png", "", undefined, { includeBinary: true });
    expect(got.old).toEqual({ present: true, text: "", truncated: true, binary: true, submodule: false });
    expect(got.new.bytes).toEqual(bytes);
    sides(image, image);
    expect((await readChangedFile(pinned, "a.png", "")).new.bytes).toBeUndefined();
  });
});
