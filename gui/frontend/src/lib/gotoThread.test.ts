// @vitest-environment node
import { describe, expect, it } from "vitest";
import { gotoMatch, gotoScore, gotoThreads, nameMatch, prQuery, type GotoThreadCandidate } from "./gotoThread";

function cand(id: string, over: Partial<GotoThreadCandidate> = {}): GotoThreadCandidate {
  return { id, name: id, place: "code-foundry", archived: false, snoozed: false, inCurrentSpace: true, activityMs: 0, prNumbers: [], ...over };
}

const ids = (cs: GotoThreadCandidate[], q: string) => gotoThreads(cs, q).map((h) => h.candidate.id);

describe("prQuery", () => {
  it.each([
    ["940", "940"],
    ["#940", "940"],
    [" #9 ", "9"],
    ["#", null],
    ["", null],
    ["94a", null],
    ["fix 940", null],
    ["##9", null],
  ])("%j → %j", (q, want) => {
    expect(prQuery(q)).toBe(want);
  });
});

describe("gotoScore", () => {
  it.each([
    ["empty query matches all", cand("a", { name: "Palette go-to" }), "", 1],
    ["exact name", cand("a", { name: "Palette" }), "palette", 5],
    ["name prefix", cand("a", { name: "Palette go-to" }), "pal", 4],
    ["word prefix", cand("a", { name: "Palette go-to" }), "go", 3],
    ["inside the name", cand("a", { name: "Palette go-to" }), "lett", 2],
    ["no subsequence matching", cand("a", { name: "Palette go-to" }), "pgt", 0],
    ["place only: weaker", cand("a", { name: "Fix the poll", place: "foundry-site" }), "site", 1],
    ["no project matches its place", cand("a", { name: "Scratch", place: "No project" }), "no proj", 1],
    ["unnamed: the id", cand("t-12ab", { name: "" }), "t-12", 4],
    ["digits: linked pr exact, above any name", cand("a", { prNumbers: [12, 940] }), "940", 6],
    ["digits: pr prefix only", cand("a", { prNumbers: [9401] }), "940", 1],
    ["digits: pr not a substring", cand("a", { prNumbers: [1940] }), "940", 0],
    ["digits: in a name", cand("a", { name: "Fix issue 4521 login loop" }), "4521", 3],
    ["digits: in a name linked to that pr", cand("a", { name: "Fix issue 4521 login loop", prNumbers: [4521] }), "4521", 6],
    ["digits: a pr prefix, the name lacking them", cand("a", { name: "Fix the login", prNumbers: [45210] }), "4521", 1],
    ["digits: exact name", cand("a", { name: "2026" }), "2026", 5],
    ["digits: unnamed matches its id", cand("t-4521", { name: "" }), "4521", 3],
    ["# pr exact", cand("a", { prNumbers: [940] }), "#940", 2],
    ["# pr prefix", cand("a", { prNumbers: [9401] }), "#940", 1],
    ["# never matches names", cand("a", { name: "Fix issue 4521 login loop" }), "#4521", 0],
    ["no linked pr", cand("a"), "#1", 0],
  ])("%s", (_name, c, q, want) => {
    expect(gotoScore(c, q)).toBe(want);
  });
});

describe("nameMatch", () => {
  it.each([
    ["Palette go-to", "pal", [0, 3]],
    ["Palette go-to", "GO", [8, 10]],
    ["Palette go-to", "lett", [2, 6]],
    ["Palette go-to", "x", null],
    ["Palette", "  ", null],
  ] as const)("%j / %j", (name, q, want) => {
    expect(nameMatch(name, q)).toEqual(want);
  });
});

describe("gotoMatch", () => {
  it.each([
    ["Fix 45 things", "#45", null],
    ["Fix 45 things", "45", [4, 6]],
    ["Fix #x", "#x", [4, 6]],
  ] as const)("%j / %j", (name, q, want) => {
    expect(gotoMatch(name, q)).toEqual(want);
  });
});

describe("gotoThreads", () => {
  it("lists no archived thread", () => {
    expect(ids([cand("a"), cand("b", { archived: true })], "")).toEqual(["a"]);
  });

  it("with nothing typed: the current space by recency, then other spaces by recency, then snoozed", () => {
    const cs = [
      cand("old-here", { activityMs: 1 }),
      cand("new-there", { inCurrentSpace: false, activityMs: 9 }),
      cand("snoozed-new", { snoozed: true, activityMs: 10 }),
      cand("new-here", { activityMs: 5 }),
      cand("old-there", { inCurrentSpace: false, activityMs: 2 }),
      cand("snoozed-old", { snoozed: true, inCurrentSpace: true, activityMs: 0 }),
    ];
    expect(ids(cs, "")).toEqual(["new-here", "old-here", "new-there", "old-there", "snoozed-new", "snoozed-old"]);
  });

  it("orders by: snoozed last, then score, then current space, then recency, then id", () => {
    const cs = [
      cand("snoozed-exact", { name: "go", snoozed: true, activityMs: 99 }),
      cand("word-here", { name: "Palette go-to", activityMs: 1 }),
      cand("prefix-there", { name: "Go to file", inCurrentSpace: false }),
      cand("word-there-new", { name: "Fix go", inCurrentSpace: false, activityMs: 50 }),
      cand("place-only", { name: "Fix it", place: "gorilla" }),
      cand("b-tie", { name: "x go" }),
      cand("a-tie", { name: "y go" }),
      cand("none", { name: "Nothing" }),
    ];
    expect(ids(cs, "go")).toEqual(["prefix-there", "word-here", "a-tie", "b-tie", "word-there-new", "place-only", "snoozed-exact"]);
  });

  it("a number after # finds only the threads linked to that pull request, exact before prefix", () => {
    const cs = [
      cand("prefix-new", { prNumbers: [9401], activityMs: 9 }),
      cand("exact-old", { prNumbers: [940], activityMs: 1 }),
      cand("snoozed-exact", { prNumbers: [940], snoozed: true }),
      cand("named-940", { name: "940 things" }),
    ];
    expect(ids(cs, "#940")).toEqual(["exact-old", "prefix-new", "snoozed-exact"]);
    expect(gotoThreads(cs, "#940").every((h) => h.match === null)).toBe(true);
  });

  it("bare digits: the thread linked to that pull request, then names with them, then a pull request prefix", () => {
    const cs = [
      cand("prefix", { name: "Fix the login", prNumbers: [45210], activityMs: 9 }),
      cand("named", { name: "Fix issue 4521 login loop", activityMs: 5 }),
      cand("linked", { name: "Login loop", prNumbers: [4521], activityMs: 1 }),
      cand("other", { name: "Unrelated" }),
    ];
    const hits = gotoThreads(cs, "4521");
    expect(hits.map((h) => h.candidate.id)).toEqual(["linked", "named", "prefix"]);
    expect(hits.map((h) => h.match)).toEqual([null, [10, 14], null]);
  });

  it("marks the match of a name match, and none for a place-only match", () => {
    const hits = gotoThreads([cand("a", { name: "Palette go-to" }), cand("b", { name: "Fix", place: "gorilla" })], "go");
    expect(hits.map((h) => h.match)).toEqual([[8, 10], null]);
  });
});
