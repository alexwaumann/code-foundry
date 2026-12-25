import { describe, expect, it } from "vitest";
import type { PullRequestView } from "@/api/gh";
import { knownPullRequests, type KnownPr, type LinkedPrRef } from "./knownPrs";
import type { CompletionGroup } from "./completion";
import type { ArtifactView } from "@/api/artifacts";
import { artifactCandidates, artifactKeptFrom, mentionGroups, PR_ROWS, prCandidates, prEnterPicks, prItems, prScore, THREAD_ROWS, threadCandidates, threadItems, threadScore, type ThreadCandidate, type ThreadRow } from "./tagCandidates";

const thread = (id: string, name: string, o: Partial<ThreadCandidate> = {}): ThreadCandidate => ({
  id,
  name,
  archivedAtMs: null,
  snoozedUntilMs: null,
  lastActivityAtMs: 0,
  createdAtMs: 0,
  ...o,
});

const pr = (slug: string, number: number, title: string, o: Partial<PullRequestView> = {}): PullRequestView =>
  ({ repoSlug: slug, number, title, state: "open", draft: false, updatedAtMs: 0, partial: false, nodeId: "", revision: 0, url: "", ...o }) as PullRequestView;

/** The known list of these reads and links (lib/knownPrs.ts). */
const known = (prs: readonly PullRequestView[], linked: readonly LinkedPrRef[] = []): KnownPr[] => knownPullRequests(prs, linked);
const link = (slug: string, number: number): LinkedPrRef => ({ slug, number, url: `https://github.com/${slug}/pull/${String(number)}` });

describe("threadScore", () => {
  it.each([
    ["Fix resize race", "", 1],
    ["Fix resize race", "fix resize race", 5],
    ["Fix resize race", "fix", 4],
    ["Fix resize race", "RES", 3],
    ["Fix resize race", "size", 2],
    ["Fix resize race", "frr", 0],
    ["Fix resize race", "zzz", 0],
  ])("%s for %j: %i", (name, query, want) => {
    expect(threadScore(name, query)).toBe(want);
  });
});

describe("threadCandidates", () => {
  const threads = [
    thread("s-1", "Refactor sidebar tree", { lastActivityAtMs: 50 }),
    thread("s-2", "Fix resize race", { lastActivityAtMs: 10 }),
    thread("s-3", "Resize the dock", { lastActivityAtMs: 30 }),
    thread("s-arch", "Resize archived", { archivedAtMs: 1, lastActivityAtMs: 99 }),
    thread("s-snz", "Resize snoozed", { snoozedUntilMs: 1, lastActivityAtMs: 99 }),
    thread("s-me", "Resize me", { lastActivityAtMs: 99 }),
    thread("s-4", "Docs resize", { lastActivityAtMs: 40 }),
    thread("s-5", "Another resize pass", { lastActivityAtMs: 60 }),
  ];
  const ids = (query: string, current = "s-me", cap?: number) => threadCandidates(threads, query, current, cap).map((t) => t.id);

  it("archived, snoozed and the current thread are left out", () => {
    expect(ids("resize", "s-me", 10)).not.toEqual(expect.arrayContaining(["s-arch", "s-snz", "s-me"]));
    expect(ids("resize", "", 10)).toContain("s-me");
  });

  it("best match first, then the most recently active; capped at three", () => {
    // "Resize the dock" is a prefix (4); the rest match a word (3), newest first.
    expect(ids("resize", "s-me", 10)).toEqual(["s-3", "s-5", "s-4", "s-2"]);
    expect(ids("resize")).toEqual(["s-3", "s-5", "s-4"]);
    expect(THREAD_ROWS).toBe(3);
  });

  it("an empty query lists the most recently active", () => {
    expect(ids("")).toEqual(["s-5", "s-1", "s-4"]);
  });

  it("nothing matching: none", () => {
    expect(ids("zzz")).toEqual([]);
  });

  it("a thread without a name matches by its id", () => {
    expect(threadCandidates([thread("s-abc", "")], "s-a", "").map((t) => t.id)).toEqual(["s-abc"]);
  });
});

describe("threadItems", () => {
  it("rows insert a thread tag with a cleaned name", () => {
    expect(threadItems([{ id: "s-1", name: 'Fix "the" race', detail: "code-foundry · Working" }])).toEqual([
      { key: "thread:s-1", label: "Fix the race", detail: "code-foundry · Working", tag: { tagKind: "thread", id: "s-1", name: "Fix the race" } },
    ]);
  });
});

describe("mentionGroups", () => {
  const row = (id: string, name: string): ThreadRow => ({ id, name, detail: "code-foundry · Idle" });
  const fileGroup = (key: string, paths: string[], projectId = ""): CompletionGroup => ({
    key,
    heading: projectId ? { kind: "project", projectId } : null,
    items: paths.map((p) => ({ key: `${key}/${p}`, label: p, detail: p, tag: { tagKind: "file" as const, projectId: key, path: p } })),
  });
  const order = (gs: CompletionGroup[]) => gs.map((g) => (g.heading?.kind === "label" ? g.heading.text : g.heading?.kind === "project" ? g.heading.projectId : null));
  const first = (gs: CompletionGroup[]) => gs[0]?.items[0]?.label;

  it.each<[string, ThreadRow[], string, CompletionGroup[], (string | null)[], string | undefined]>([
    ["an empty query: threads first", [row("s-1", "Write thread docs")], "", [fileGroup("r", ["README.md"])], ["Threads", "Files"], "Write thread docs"],
    ["a word-start thread beats the files", [row("s-3", "Fix resize race")], "res", [fileGroup("r", ["resize.md"])], ["Threads", "Files"], "Fix resize race"],
    ["a thread containing the query lets the files lead", [row("s-1", "Write thread docs")], "read", [fileGroup("r", ["README.md"])], ["Files", "Threads"], "README.md"],
    ["a weak thread and no file rows: threads only", [row("s-1", "Write thread docs")], "read", [], ["Threads"], "Write thread docs"],
    ["a strong thread ahead of a weak one: threads first", [row("s-2", "Read the logs"), row("s-1", "Write thread docs")], "read", [fileGroup("r", ["README.md"])], ["Threads", "Files"], "Read the logs"],
    ["files leading keep their project headings", [row("s-1", "Write thread docs")], "read", [fileGroup("a", ["README.md"], "a"), fileGroup("b", ["reader.go"], "b")], ["a", "b", "Threads"], "README.md"],
    ["no threads: the files as they are", [], "read", [fileGroup("r", ["README.md"])], [null], "README.md"],
  ])("%s", (_name, rows, query, files, want, top) => {
    const gs = mentionGroups(rows, query, files);
    expect(order(gs)).toEqual(want);
    expect(first(gs)).toBe(top);
  });
});

describe("artifacts under @", () => {
  const art = (id: string, title: string, o: Partial<ArtifactView> = {}): ArtifactView => ({ id, kind: "page", title, files: [`/a/${id}.html`], threadIds: ["s-1"], saved: false, updatedAtMs: 0, ...o });
  const residents = new Set(["s-ember"]);

  it("leaves out for another thread what only Ember's thread links, unless it is saved", () => {
    const embers = art("a-1", "Talk", { threadIds: ["s-ember"] });
    expect(artifactKeptFrom(embers, "s-1", residents)).toBe(true);
    expect(artifactKeptFrom(embers, "", residents)).toBe(true);
    expect(artifactKeptFrom(embers, "s-ember", residents)).toBe(false);
    expect(artifactKeptFrom({ ...embers, saved: true }, "s-1", residents)).toBe(false);
    expect(artifactKeptFrom({ ...embers, threadIds: ["s-ember", "s-2"] }, "s-1", residents)).toBe(false);
    expect(artifactKeptFrom({ ...embers, threadIds: [] }, "s-1", residents)).toBe(false); // saved, else not listed
  });

  it("matches by title, the best and then the latest first, at most three", () => {
    const all = [
      art("a-1", "Usage dashboard", { updatedAtMs: 1 }), art("a-2", "Q3 usage", { updatedAtMs: 3 }), art("a-3", "Plan"),
      art("a-4", "Usage", { updatedAtMs: 0 }), art("a-5", "Usage notes", { updatedAtMs: 2, threadIds: ["s-ember"] }),
    ];
    expect(artifactCandidates(all, "usage", "s-1", residents).map((a) => a.id)).toEqual(["a-4", "a-1", "a-2"]);
    expect(artifactCandidates(all, "usage", "s-ember", residents).map((a) => a.id)).toEqual(["a-4", "a-5", "a-1"]);
  });

  it("are a group of their own after the threads and the files", () => {
    const files: CompletionGroup[] = [{ key: "r", heading: null, items: [{ key: "r/u.md", label: "u.md", detail: "u.md", tag: { tagKind: "file", projectId: "r", path: "u.md" } }] }];
    const gs = mentionGroups([{ id: "s-2", name: "Usage", detail: "" }], "usage", files, [art("a-4", "Usage")]);
    expect(gs.map((g) => (g.heading?.kind === "label" ? g.heading.text : null))).toEqual(["Threads", "Files", "Artifacts"]);
    expect(gs[2]?.items[0]).toMatchObject({ label: "Usage", detail: "Page", tag: { tagKind: "artifact", id: "a-4", name: "Usage" } });
    expect(mentionGroups([], "usage", [], [art("a-4", "Usage")]).map((g) => g.key)).toEqual(["\u0002artifacts"]);
  });
});

describe("prScore", () => {
  const p = pr("o/r", 1385, "fix(gh): pace requests");
  it.each([
    ["1385", 6],
    ["13", 5],
    ["385", 0],
    ["fix", 4],
    ["PACE", 3],
    ["ace", 2],
    ["", 0],
    ["zzz", 0],
  ])("%j: %i", (query, want) => {
    expect(prScore(p, query)).toBe(want);
  });

  it("digits that are not the number can still match the title", () => {
    expect(prScore(pr("o/r", 7, "bump to 2026 deps"), "2026")).toBe(3);
  });
});

describe("prCandidates", () => {
  const pool = known([
    pr("o/r", 120, "chore: bump", { state: "merged", updatedAtMs: 90 }),
    pr("o/r", 12, "feat: resize", { updatedAtMs: 10 }),
    pr("o/r", 125, "fix: resize race", { updatedAtMs: 50 }),
    pr("o/r", 126, "docs", { updatedAtMs: 60 }),
    pr("o/r", 127, "x", { state: "closed", updatedAtMs: 99 }),
    pr("o/r", 128, "y", { updatedAtMs: 1 }),
    pr("o/r", 129, "z", { updatedAtMs: 2 }),
  ]);
  const numbers = (query: string) => prCandidates(pool, query).map((p) => p.number);

  it("the exact number first, then numbers starting with it: open ones, then the most recently updated; at most five", () => {
    expect(numbers("12")).toEqual([12, 126, 125, 129, 128]);
    expect(PR_ROWS).toBe(5);
  });

  it("by title", () => {
    expect(numbers("resize")).toEqual([125, 12]);
  });

  it("a number nothing has stays text: no candidates", () => {
    expect(numbers("999")).toEqual([]);
    expect(numbers("")).toEqual([]);
  });

  it("every repository; among equal matches the draft's own repositories first (any case)", () => {
    const both = known([pr("other/x", 7, "a", { updatedAtMs: 99 }), pr("o/r", 7, "b", { updatedAtMs: 1 }), pr("o/r", 70, "c", { updatedAtMs: 50 })]);
    const keys = (own: readonly string[]) => prCandidates(both, "7", own).map((k) => k.key);
    expect(keys([])).toEqual(["other/x#7", "o/r#7", "o/r#70"]);
    expect(keys(["O/R"])).toEqual(["o/r#7", "other/x#7", "o/r#70"]);
  });

  it("a linked pull request nothing has read matches by number only", () => {
    const pool = known([pr("o/r", 41, "fix: linked")], [link("o/r", 42)]);
    expect(prCandidates(pool, "4").map((k) => [k.number, k.pr === null])).toEqual([
      [41, false],
      [42, true],
    ]);
    expect(prCandidates(pool, "linked").map((k) => k.number)).toEqual([41]);
  });
});

describe("prItems", () => {
  it("#N, the title with the typed text emphasized, a pull request tag", () => {
    expect(prItems(known([pr("Alex/CF", 7, "Fix the Resize race")]), "resize")).toEqual([
      { key: "alex/cf#7", label: "#7", detail: "Fix the Resize race", emphasis: [[8, 14]], tag: { tagKind: "pr", slug: "alex/cf", number: 7 } },
    ]);
  });

  it("a number query emphasizes nothing; rows spanning several repositories show theirs as the hint", () => {
    expect(prItems(known([pr("o/r", 7, "x"), pr("p/q", 7, "y")]), "7").map((i) => [i.key, i.hint, i.detail, i.emphasis])).toEqual([
      ["o/r#7", "o/r", "x", undefined],
      ["p/q#7", "p/q", "y", undefined],
    ]);
  });

  it("a row with no title yet names its repository: as the detail in one repository, as the hint across several", () => {
    expect(prItems(known([], [link("o/r", 42)]), "42").map((i) => [i.label, i.hint, i.detail])).toEqual([["#42", undefined, "o/r"]]);
    expect(prItems(known([pr("p/q", 42, "y")], [link("o/r", 42)]), "42").map((i) => [i.label, i.hint, i.detail])).toEqual([
      ["#42", "p/q", "y"],
      ["#42", "o/r", ""],
    ]);
  });
});

describe("prEnterPicks", () => {
  const row = (number: number) => ({ key: "k", label: `#${String(number)}`, detail: "", tag: { tagKind: "pr" as const, slug: "o/r", number } });
  it.each([
    ["the exact number", 187, "187", true],
    ["a prefix of the number", 187, "18", false],
    ["a title query", 187, "fix", false],
    ["digits then letters", 187, "187a", false],
    ["a zero-led number", 187, "0187", false],
  ] as const)("%s", (_name, number, query, want) => {
    expect(prEnterPicks(row(number), query)).toBe(want);
  });
  it("only pull request rows", () => {
    expect(prEnterPicks({ key: "k", label: "x", detail: "", tag: { tagKind: "thread", id: "s-1", name: "187" } }, "187")).toBe(false);
  });
});
