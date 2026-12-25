import { describe, expect, it } from "vitest";
import type { CheckRollupView, PullRequestView } from "@/api/gh";
import { gotoPullRequests, prGotoQuery, prRowStatus, rankShape, repoLabels } from "./gotoPullRequest";
import { prKey, type KnownPr } from "./knownPrs";

const HOUR = 3_600_000;
const NOW = 1_800_000_000_000;
const green: CheckRollupView = { state: "success", total: 2, passed: 2, failed: 0, pending: 0, skipped: 0 };

const view = (slug: string, number: number, title: string, o: Partial<PullRequestView> = {}): PullRequestView =>
  ({
    repoSlug: slug,
    number,
    title,
    author: "someone",
    state: "open",
    draft: false,
    updatedAtMs: 0,
    mergedAtMs: null,
    partial: false, nodeId: "", revision: 0, status: "open", needs: [],
    mergeable: "mergeable",
    mergeState: "clean",
    review: null,
    checks: green,
    reviewRequests: [],
    latestReviews: [],
    url: `https://github.com/${slug}/pull/${String(number)}`,
    ...o,
  }) as PullRequestView;

const known = (slug: string, number: number, title: string, o: Partial<PullRequestView> = {}): KnownPr => ({
  key: prKey(slug, number),
  slug: slug.toLowerCase(),
  number,
  url: "",
  pr: view(slug, number, title, o),
  linked: false,
});
const unread = (slug: string, number: number): KnownPr => ({ key: prKey(slug, number), slug, number, url: "", pr: null, linked: true });

const keys = (list: readonly { known: KnownPr }[]) => list.map((h) => h.known.key);

describe("prGotoQuery", () => {
  it.each([
    ["", ""],
    ["  94 ", "94"],
    ["#94", "94"],
    ["# fix", "fix"],
    ["fix #9", "fix #9"],
  ])("%j → %j", (q, want) => {
    expect(prGotoQuery(q)).toBe(want);
  });
});

describe("gotoPullRequests", () => {
  const list = [
    known("o/cf", 902, "fix(sidebar): rail tooltip chords", { state: "closed", updatedAtMs: 9 * HOUR }),
    known("o/cf", 940, "fix(gh): treat a gateway error as the network", { state: "merged", mergedAtMs: 2 * HOUR, updatedAtMs: 2 * HOUR }),
    known("o/cf", 918, "refactor(api): one watch per view", { state: "merged", mergedAtMs: 5 * HOUR, updatedAtMs: 1 * HOUR }),
    known("o/cf", 937, "ci: go test timeout", { updatedAtMs: 3 * HOUR }),
    known("o/site", 41, "docs: release notes for the tip channel", { updatedAtMs: 7 * HOUR }),
    known("o/cf", 929, "feat(thread): threads may message any thread", { draft: true, updatedAtMs: 4 * HOUR }),
    unread("o/cf", 9400),
  ];

  it("nothing typed: open (latest update first), merged (latest merge first), then closed and unknown", () => {
    expect(keys(gotoPullRequests(list, ""))).toEqual(["o/site#41", "o/cf#929", "o/cf#937", "o/cf#918", "o/cf#940", "o/cf#902", "o/cf#9400"]);
    expect(gotoPullRequests(list, "").every((h) => h.match === null)).toBe(true);
  });

  it.each([
    // The number exactly, then its start; then the title (prScore). An open one before a merged one of the same score.
    ["940", ["o/cf#940", "o/cf#9400"]],
    ["#940", ["o/cf#940", "o/cf#9400"]],
    ["94", ["o/cf#940", "o/cf#9400"]],
    ["9", ["o/cf#929", "o/cf#937", "o/cf#902", "o/cf#940", "o/cf#918", "o/cf#9400"]],
    // Title: prefix (4) before a word (3) before inside (2); then open first.
    ["fix", ["o/cf#902", "o/cf#940"]],
    ["thread", ["o/cf#929"]],
    ["the", ["o/site#41", "o/cf#940"]],
    ["nothing like it", []],
  ])("%j", (q, want) => {
    expect(keys(gotoPullRequests(list, q))).toEqual(want);
  });

  it("emphasizes the title's matched run, never for a number match", () => {
    const [byWord] = gotoPullRequests(list, "gateway");
    expect(byWord?.match).toEqual([17, 24]);
    const [byPrefix] = gotoPullRequests(list, "#ci");
    expect(byPrefix?.match).toEqual([0, 2]);
    expect(gotoPullRequests(list, "940").map((h) => h.match)).toEqual([null, null]);
  });

  it("an untitled one matches by number only", () => {
    expect(keys(gotoPullRequests([unread("o/cf", 12)], "12"))).toEqual(["o/cf#12"]);
    expect(keys(gotoPullRequests([unread("o/cf", 12)], "fix"))).toEqual([]);
  });

  it("ties on everything go to the higher number, then the repository", () => {
    const tied = [known("b/x", 5, "same"), known("a/x", 5, "same"), known("a/x", 7, "same")];
    expect(keys(gotoPullRequests(tied, ""))).toEqual(["a/x#7", "a/x#5", "b/x#5"]);
    expect(keys(gotoPullRequests(tied, "same"))).toEqual(["a/x#7", "a/x#5", "b/x#5"]);
  });
});

describe("prRowStatus", () => {
  const status = (pr: PullRequestView | null, viewer = "Me") => prRowStatus(pr, viewer, NOW);
  const asked = [{ kind: "review", reason: "team", pushedSince: false }] as const;
  it.each([
    ["nothing read", null, null],
    ["a partial read", view("o/cf", 1, "", { partial: true, state: "open", status: "" }), null],
    ["an unknown state", view("o/cf", 1, "t", { state: "unknown" }), null],
    ["merged", view("o/cf", 1, "t", { state: "merged", mergedAtMs: NOW - 2 * HOUR }), "Merged 2h ago"],
    ["merged at an unknown time", view("o/cf", 1, "t", { state: "merged" }), "Merged"],
    ["closed", view("o/cf", 1, "t", { state: "closed" }), "Closed"],
    ["mine, ready", view("o/cf", 1, "t", { author: "me", status: "ready", review: "approved" }), "Ready to merge"],
    ["mine, failing checks", view("o/cf", 1, "t", { author: "me", status: "checks-failing" }), "CI failing"],
    ["mine, changes requested", view("o/cf", 1, "t", { author: "me", status: "changes-requested" }), "Changes requested"],
    ["mine, a draft", view("o/cf", 1, "t", { author: "me", status: "draft" }), "Draft"],
    ["asking for my review", view("o/cf", 3, "t", { status: "awaiting-review", needs: [...asked] }), "Review requested"],
    ["someone else's, approved", view("o/cf", 1, "t", { status: "ready", review: "approved" }), "Approved"],
    ["someone else's, mergeable without a review", view("o/cf", 1, "t", { status: "ready" }), "Mergeable"],
    ["someone else's, a draft", view("o/cf", 1, "t", { status: "draft" }), "Draft"],
  ] as const)("%s", (_name, pr, want) => {
    expect(status(pr)).toBe(want);
  });

  it("an unknown viewer has no pull requests of their own", () => {
    // Ready, approved: "Ready to merge" is an author's word; not knowing the viewer, it is "Approved".
    expect(status(view("o/cf", 1, "t", { author: "me", status: "ready", review: "approved" }), "")).toBe("Approved");
  });
});

describe("repoLabels", () => {
  it("the name, or the whole slug when two listed repositories share it", () => {
    expect(Object.fromEntries(repoLabels(["a/cf", "a/site", "b/site", "a/cf"]))).toEqual({ "a/cf": "cf", "a/site": "a/site", "b/site": "b/site" });
  });
});

describe("rankShape", () => {
  it("changes with a pull request, a title or a state, never with an update time or the list's order", () => {
    const a = known("o/cf", 1, "one", { updatedAtMs: 1 });
    const b = known("o/cf", 2, "two");
    const shape = rankShape([a, b]);
    expect(rankShape([b, { ...a, pr: { ...view("o/cf", 1, "one"), updatedAtMs: 99 } }])).toBe(shape);
    expect(rankShape([a])).not.toBe(shape);
    expect(rankShape([a, known("o/cf", 2, "two!")])).not.toBe(shape);
    expect(rankShape([a, known("o/cf", 2, "two", { state: "merged" })])).not.toBe(shape);
    expect(rankShape([a, unread("o/cf", 2)])).not.toBe(shape);
  });
});
