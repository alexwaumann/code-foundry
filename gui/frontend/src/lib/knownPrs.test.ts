import { describe, expect, it } from "vitest";
import type { PullRequestView } from "@/api/gh";
import { bestRead, betterRead, knownPullRequests, knownTitle, prKey } from "./knownPrs";

const pr = (slug: string, number: number, title: string, o: Partial<PullRequestView> = {}): PullRequestView =>
  ({ repoSlug: slug, number, title, state: "open", draft: false, updatedAtMs: 0, partial: false, url: `https://github.com/${slug}/pull/${String(number)}`, ...o }) as PullRequestView;

describe("prKey", () => {
  it("is the slug in lower case, then #N (stores/gh pullRequestKey's form)", () => {
    expect(prKey("Alex/CF", 7)).toBe("alex/cf#7");
  });
});

describe("betterRead", () => {
  const old = pr("o/r", 1, "old", { updatedAtMs: 10 });
  const fresh = pr("o/r", 1, "fresh", { updatedAtMs: 20 });
  const partial = pr("o/r", 1, "", { updatedAtMs: 99, partial: true, state: "merged" });
  it.each([
    ["none", null, null, null],
    ["one", old, null, old],
    ["the later update", old, fresh, fresh],
    ["a tie keeps the first", old, { ...old, title: "same time" }, old],
    ["an unknown time loses", pr("o/r", 1, "?", { updatedAtMs: null }), old, old],
    ["a complete read over a later partial one", old, partial, old],
    ["a partial read when nothing else", null, partial, partial],
  ] as const)("%s", (_name, a, b, want) => {
    expect(betterRead(a, b)).toBe(want);
  });
});

describe("bestRead", () => {
  it("the best read of the key across lists, any case; null when none has it", () => {
    const a = pr("O/R", 1, "a", { updatedAtMs: 1 });
    const b = pr("o/r", 1, "b", { updatedAtMs: 2 });
    expect(bestRead([[a], [pr("o/r", 2, "x"), b]], "o/r#1")).toBe(b);
    expect(bestRead([[a]], "o/r#3")).toBeNull();
  });
});

describe("knownPullRequests", () => {
  it("each pull request once (slug any case), the freshest read winning, in first-seen order", () => {
    const dash = pr("Alex/CF", 1, "one", { updatedAtMs: 5 });
    const branch = pr("alex/cf", 1, "one, renamed", { updatedAtMs: 9 });
    const other = pr("other/x", 2, "two");
    const list = knownPullRequests([[dash, other], [branch]], []);
    expect(list.map((k) => [k.key, k.slug, knownTitle(k), k.linked])).toEqual([
      ["alex/cf#1", "alex/cf", "one, renamed", false],
      ["other/x#2", "other/x", "two", false],
    ]);
  });

  it("a partial read counts only while no complete one exists", () => {
    const partial = pr("o/r", 3, "", { partial: true, state: "closed", updatedAtMs: 50 });
    expect(knownPullRequests([[partial]], [])[0]?.pr).toBe(partial);
    const full = pr("o/r", 3, "three", { updatedAtMs: 1 });
    expect(knownPullRequests([[partial], [full]], [])[0]?.pr).toBe(full);
  });

  it("linked pull requests: marked when read, kept without a read when nothing has them, each once", () => {
    const read = pr("o/r", 4, "four");
    const list = knownPullRequests(
      [[read]],
      [
        { slug: "O/R", number: 4, url: "u4" },
        { slug: "o/r", number: 5, url: "https://github.com/o/r/pull/5" },
        { slug: "o/r", number: 5, url: "https://github.com/o/r/pull/5" },
      ],
    );
    expect(list).toEqual([
      { key: "o/r#4", slug: "o/r", number: 4, url: read.url, pr: read, linked: true },
      { key: "o/r#5", slug: "o/r", number: 5, url: "https://github.com/o/r/pull/5", pr: null, linked: true },
    ]);
    expect(knownTitle(list[1] as (typeof list)[number])).toBe("");
  });

  it("skips rows without a repository or number", () => {
    expect(knownPullRequests([[pr("", 1, "x"), pr("o/r", 0, "y")]], [{ slug: "", number: 2, url: "" }])).toEqual([]);
  });
});
