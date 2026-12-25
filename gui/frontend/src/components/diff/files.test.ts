// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { CompareFileSidesView, CompareFileView, CompareSideView } from "@/api/compare";
import { buildFileRows } from "@/lib/changes";
import { diffTitle, inProject, narrowedTo, pickRow, sameSides, shortRef, sourceLabel } from "./files";
import { refChoices, REF_CHOICES_MAX } from "./sources";

const file = (path: string, o: Partial<CompareFileView> = {}): CompareFileView => ({ path, oldPath: "", status: "M", added: 1, deleted: 1, binary: false, submodule: false, ...o });

describe("pickRow", () => {
  const rows = buildFileRows([file("a"), file("b"), file("c")]);
  it("the tab's file, listed or not; the first only without one; nothing with neither", () => {
    expect(pickRow(rows, "b")?.path).toBe("b");
    expect(pickRow(rows, "")?.path).toBe("a");
    const gone = pickRow(rows, "x/gone.ts");
    expect(gone).toMatchObject({ path: "x/gone.ts", oldPath: "", dir: "x/", name: "gone.ts", status: "" });
    expect(rows.includes(gone as never)).toBe(false);
    expect(pickRow([], "")).toBeNull();
    expect(pickRow([], "a")?.path).toBe("a");
  });
  it("a listed rename brings its own source; the tab's is not asked for", () => {
    const renamed = buildFileRows([file("src/renamed.ts", { status: "R", oldPath: "src/f3.ts" })]);
    expect(pickRow(renamed, "src/renamed.ts")?.oldPath).toBe("src/f3.ts");
    expect(pickRow(rows, "src/renamed.ts")?.oldPath).toBe("");
  });
});

describe("shortRef", () => {
  it.each([
    ["origin/main", ["origin"], "main"],
    ["upstream/main", ["origin"], "upstream/main"],
    ["main", ["origin"], "main"],
  ])("%s", (ref, remotes, want) => {
    expect(shortRef(ref, remotes)).toBe(want);
  });
});

describe("shortRef of a commit", () => {
  it("cuts a full sha, and only a full one", () => {
    expect(shortRef("a".repeat(40), [])).toBe("aaaaaaa");
    expect(shortRef("b".repeat(64), [])).toBe("bbbbbbb");
    expect(shortRef("abc123", [])).toBe("abc123");
    expect(shortRef("Empty tree", [])).toBe("Empty tree");
  });
});

describe("a tab's name and band", () => {
  it("another project's name leads, so one title on two checkouts stays two names", () => {
    expect(inProject("Review", { project: "web", own: false })).toBe("web · Review");
    expect(inProject("Review", { project: "web", own: true })).toBe("Review");
  });
  it("a narrowed list names one path and counts several", () => {
    expect(narrowedTo(["src"])).toBe("Listing only src");
    expect(narrowedTo(["a.go", "b.go", "c.go"])).toBe("Listing only 3 paths");
  });
});

describe("diffTitle", () => {
  const view = { base: { source: { kind: "merge-base" as const }, label: "origin/main", sha: "a" }, head: { source: { kind: "working" as const }, label: "Working tree", sha: "" } };
  const o = { branch: "feat/sidebar", remotes: ["origin"], project: "web", own: true };
  it("the working tree goes by its branch, as the strip's title", () => {
    expect(diffTitle(view, o)).toBe("feat/sidebar vs main");
  });
  it("on a detached HEAD it is the working tree", () => {
    expect(diffTitle(view, { ...o, branch: "" })).toBe("Working tree vs main");
  });
  it("another side keeps its own name", () => {
    expect(diffTitle({ ...view, head: { source: { kind: "staged" }, label: "Staged", sha: "" } }, o)).toBe("Staged vs main");
  });
  it("on the default branch the two sides stay apart", () => {
    expect(diffTitle(view, { ...o, branch: "main" })).toBe("main vs origin/main");
  });
  it("another project's checkout says whose, so a thread's checkouts stay apart", () => {
    expect(diffTitle(view, { ...o, own: false })).toBe("web · feat/sidebar vs main");
  });
});

describe("refChoices", () => {
  const refs = ["main", "origin/main", "feat/Tree", "origin/feat/tree"];
  it("everything without a query; what holds it, case aside, with one", () => {
    expect(refChoices(refs, "")).toEqual(refs);
    expect(refChoices(refs, "TREE")).toEqual(["feat/Tree", "origin/feat/tree"]);
  });
  it("leaves out the exact match, which the typed row already offers", () => {
    expect(refChoices(refs, "main")).toEqual(["origin/main"]);
  });
  it("never lists more than it can show", () => {
    expect(refChoices(Array.from({ length: 5000 }, (_, i) => `b${String(i)}`), "")).toHaveLength(REF_CHOICES_MAX);
  });
});

describe("sourceLabel", () => {
  it.each([
    [{ kind: "ref", ref: "v1" } as const, "v1"],
    [{ kind: "working" } as const, "Working tree"],
    [{ kind: "staged" } as const, "Staged"],
    [{ kind: "merge-base" } as const, "origin/main"],
  ])("%j", (s, want) => {
    expect(sourceLabel(s, "origin/main")).toBe(want);
  });
});

describe("sameSides", () => {
  const side = (o: Partial<CompareSideView> = {}): CompareSideView => ({ present: true, text: "a\n", truncated: false, binary: false, submodule: false, ...o });
  const sides = (o: Partial<CompareFileSidesView> = {}): CompareFileSidesView => ({ old: side(), new: side({ text: "b\n" }), status: "M", error: "", ...o });
  it.each<[string, CompareFileSidesView, boolean]>([
    ["the same answer, another object", sides(), true],
    ["the new side's text", sides({ new: side({ text: "c\n" }) }), false],
    ["the old side's text", sides({ old: side({ text: "z\n" }) }), false],
    ["a side gone", sides({ new: side({ present: false, text: "" }), status: "D" }), false],
    ["binary", sides({ old: side({ binary: true }) }), false],
    ["truncated", sides({ new: side({ text: "b\n", truncated: true }) }), false],
    ["a submodule", sides({ old: side({ submodule: true }) }), false],
    ["the status", sides({ status: "R" }), false],
    ["an error", sides({ error: "gone" }), false],
  ])("%s", (_name, b, same) => {
    expect(sameSides(sides(), b)).toBe(same);
  });
});
