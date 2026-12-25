import { Code, ConnectError } from "@connectrpc/connect";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PageCallFailureSchema } from "@/gen/codefoundry/v1/plugin_pb";
import type { GitRef } from "@/pagelib/operations";
import { branchesByRecency, listRefs } from "./project";
import { read } from "./reads";

vi.mock("./reads", () => ({ read: vi.fn() }));

const readMock = vi.mocked(read);
const changed = () => new ConnectError("the project's branches have changed since the first page", Code.Aborted, undefined, [{ desc: PageCallFailureSchema, value: { code: "changed" } }]);
// A page of git.branch.list as the daemon answers it.
const page = (p: { items: GitRef[]; next?: string; total: number; defaultRef?: string; defaultBranch?: string }) => ({ more: !!p.next, ...p }) as never;
const ref = (name: string, committedAt?: string, remote = false): GitRef => ({ name, remote, ...(committedAt ? { committedAt } : {}) });

describe("branchesByRecency", () => {
  it.each<[string, GitRef[], string[]]>([
    ["newest commit first", [ref("a", "2026-12-01T00:00:00Z"), ref("b", "2026-12-03T00:00:00Z"), ref("c", "2026-12-02T00:00:00Z")], ["b", "c", "a"]],
    [
      "a branch and origin's copy are one, at the newer date of the two",
      [ref("old", "2026-12-02T00:00:00Z"), ref("main", "2026-12-01T00:00:00Z"), ref("origin/main", "2026-12-05T00:00:00Z", true)],
      ["main", "old"],
    ],
    ["origin's branch with no local copy", [ref("main", "2026-12-01T00:00:00Z"), ref("origin/feat", "2026-12-04T00:00:00Z", true)], ["feat", "main"]],
    ["the same date: by name", [ref("zeta", "2026-12-01T00:00:00Z"), ref("alpha", "2026-12-01T00:00:00Z"), ref("mid", "2026-12-01T00:00:00Z")], ["alpha", "mid", "zeta"]],
    ["no date sorts last", [ref("undated"), ref("dated", "2026-12-01T00:00:00Z")], ["dated", "undated"]],
    [
      "origin/HEAD and other remotes' branches are left out",
      [ref("main", "2026-12-01T00:00:00Z"), ref("origin/HEAD", "2026-12-09T00:00:00Z", true), ref("fork/side", "2026-12-09T00:00:00Z", true), ref("upstream/main", "2026-12-09T00:00:00Z", true)],
      ["main"],
    ],
  ])("%s", (_name, items, want) => {
    expect(branchesByRecency(items)).toEqual(want);
  });
});

describe("listRefs", () => {
  beforeEach(() => readMock.mockReset());

  it("reads every page, with the default branch of the first", async () => {
    readMock
      .mockResolvedValueOnce(page({ defaultRef: "origin/main", defaultBranch: "main", items: [ref("main", "2026-12-01T00:00:00Z")], next: "p2", total: 3 }))
      .mockResolvedValueOnce(page({ items: [ref("feat", "2026-12-02T00:00:00Z")], next: "p3", total: 3 }))
      .mockResolvedValueOnce(page({ items: [ref("origin/main", "2026-12-03T00:00:00Z", true)], total: 3 }));
    await expect(listRefs("p1")).resolves.toEqual({ refs: ["main", "feat", "origin/main"], defaultRef: "origin/main", branches: ["main", "feat"], defaultBranch: "main" });
    expect(readMock.mock.calls.map((c) => c[1])).toEqual([{ project: "p1" }, { project: "p1", after: "p2" }, { project: "p1", after: "p3" }]);
  });

  it("starts again when the branches change between pages", async () => {
    readMock
      .mockResolvedValueOnce(page({ items: [ref("gone")], next: "p2", total: 2 }))
      .mockRejectedValueOnce(changed())
      .mockResolvedValueOnce(page({ defaultBranch: "main", items: [ref("main")], total: 1 }));
    await expect(listRefs("p1")).resolves.toMatchObject({ refs: ["main"], defaultBranch: "main" });
    expect(readMock.mock.calls.map((c) => c[1])).toEqual([{ project: "p1" }, { project: "p1", after: "p2" }, { project: "p1" }]);
  });

  it("gives up on the third change", async () => {
    // Each first page is followed by a change.
    for (let i = 0; i < 3; i++) readMock.mockResolvedValueOnce(page({ items: [ref("main")], next: "p2", total: 2 })).mockRejectedValueOnce(changed());
    await expect(listRefs("p1")).rejects.toThrow("changed since the first page");
    expect(readMock).toHaveBeenCalledTimes(6);
  });

  it("any other error is not retried", async () => {
    readMock.mockRejectedValueOnce(new ConnectError("not a git repository", Code.FailedPrecondition));
    await expect(listRefs("p1")).rejects.toThrow("not a git repository");
    expect(readMock).toHaveBeenCalledTimes(1);
  });
});
