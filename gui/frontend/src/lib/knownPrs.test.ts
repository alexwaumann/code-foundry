// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { PullRequestView } from "@/api/gh";
import { knownPullRequests, knownTitle, prKey } from "./knownPrs";

const pr = (slug: string, number: number, title: string, o: Partial<PullRequestView> = {}): PullRequestView =>
  ({ repoSlug: slug, number, title, state: "open", draft: false, updatedAtMs: 0, partial: false, nodeId: "", revision: 0, url: `https://github.com/${slug}/pull/${String(number)}`, ...o }) as PullRequestView;

describe("prKey", () => {
  it("is the slug in lower case, then #N (stores/pullRequests pullRequestKey)", () => {
    expect(prKey("Alex/CF", 7)).toBe("alex/cf#7");
  });
});

describe("knownPullRequests", () => {
  it("linked pull requests: marked when read, kept without a read when nothing has them, each once", () => {
    const read = pr("o/r", 4, "four");
    const list = knownPullRequests(
      [read],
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
    expect(knownPullRequests([pr("", 1, "x"), pr("o/r", 0, "y")], [{ slug: "", number: 2, url: "" }])).toEqual([]);
  });
});
