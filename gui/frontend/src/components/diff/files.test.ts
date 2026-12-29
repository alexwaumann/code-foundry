// @vitest-environment node
import { describe, expect, it } from "vitest";
import { diffTitle, inProject, narrowedTo, shortRef, sourceLabel } from "./files";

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
