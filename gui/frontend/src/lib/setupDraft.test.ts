// @vitest-environment node
import { describe, expect, it } from "vitest";
import { tagToken } from "./prompt";
import { encodeSetupDraft, keptBranches, keptModel, keptPlace, MAX_DRAFT_JSON_BYTES, parseDiscardedSetup, parsePicks, parseSetupDraft, remapAttachmentChips, SETUP_DRAFT_VERSION, type PlacePicks, type SetupDraft } from "./setupDraft";

const chip = (id: string) => tagToken({ tagKind: "image", id, name: "shot.png" });

const draft: SetupDraft = {
  v: SETUP_DRAFT_VERSION,
  target: { kind: "workspace", workspaceId: "w-1" },
  text: `Look at ${chip("a3")} and fix it`,
  attachments: [{ id: "a3", path: "/att/1-shot.png", name: "shot.png", kind: "image", pages: null }],
  citations: { c1: { id: "c1", threadId: "s-1", itemId: "i-1", text: "quoted", start: 0, end: 6, prefix: "", suffix: "", comment: "" } },
  model: "claude-opus-4-8[1m]",
  effort: "high",
  permission: "accept-edits",
  worktree: { kind: "branch", name: "dev" },
  base: "origin/main",
  projects: ["repo-a", "repo-b"],
  workspace: "w-1",
  primary: "repo-b",
};

describe("the draft snapshot", () => {
  it("comes back as it went", () => {
    expect(parseSetupDraft(encodeSetupDraft(draft))).toEqual(draft);
  });

  it.each([
    ["a project", { kind: "project", projectId: "p" }],
    ["a like draft", { kind: "like", threadId: "s-1" }],
    ["no project", { kind: "home" }],
  ] as const)("keeps %s as its target", (_n, target) => {
    expect(parseSetupDraft(encodeSetupDraft({ ...draft, target }))?.target).toEqual(target);
  });

  it("over the cap drops the prompt and the citations, keeping the options: Discard's first has the prompt", () => {
    const big = { ...draft, text: "x".repeat(2000) };
    const json = encodeSetupDraft(big, 1000);
    expect(new TextEncoder().encode(json).length).toBeLessThanOrEqual(1000);
    const back = parseSetupDraft(json);
    expect(back?.text).toBeNull();
    expect(back?.citations).toEqual({});
    expect(back?.attachments).toEqual(draft.attachments);
    expect(back?.projects).toEqual(draft.projects);
  });

  it("measures bytes as the daemon does, not characters", () => {
    const text = "é".repeat(MAX_DRAFT_JSON_BYTES / 2 + 10);
    expect(parseSetupDraft(encodeSetupDraft({ ...draft, text }))?.text).toBeNull();
  });

  it("sends nothing rather than fail the send when even the options do not fit", () => {
    expect(encodeSetupDraft(draft, 10)).toBe("");
  });

  it.each([
    ["nothing", ""],
    ["not JSON", "{nope"],
    ["not an object", "[1]"],
    ["another version", JSON.stringify({ ...draft, v: 2 })],
    ["no target", JSON.stringify({ ...draft, target: undefined })],
    ["a target of no kind", JSON.stringify({ ...draft, target: { kind: "other" } })],
    ["a project target with no project", JSON.stringify({ ...draft, target: { kind: "project" } })],
  ])("is unreadable with %s", (_n, json) => {
    expect(parseSetupDraft(json)).toBeNull();
  });

  it("reads a field that makes no sense as not set, and keeps the rest", () => {
    const back = parseSetupDraft(
      JSON.stringify({ ...draft, model: 7, permission: "root", worktree: { kind: "branch" }, projects: "repo-a", attachments: [{ id: "a1" }, 4, draft.attachments[0]], citations: { c1: { id: "other", text: "x" } } }),
    );
    expect(back).toMatchObject({ model: null, permission: null, worktree: null, projects: null, attachments: draft.attachments, citations: {}, effort: "high", text: draft.text });
  });
});

describe("remapAttachmentChips", () => {
  it("points a chip at its attachment's new id, and drops one that did not come back", () => {
    expect(remapAttachmentChips(`a ${chip("a1")} b ${chip("a2")}`, (id) => (id === "a1" ? "a9" : undefined))).toBe(`a ${chip("a9")} b `);
  });

  it("leaves other tags and the lines alone", () => {
    const skill = tagToken({ tagKind: "skill", name: "deploy", projectId: "p" });
    expect(remapAttachmentChips(`${skill}\n\nnext`, () => undefined)).toBe(`${skill}\n\nnext`);
  });
});

describe("parseDiscardedSetup", () => {
  it("reads what Discard gives back", () => {
    const json = JSON.stringify({ draftJson: "{}", error: "no", first: { text: "go", composerText: "go!", attachments: ["/a"] }, queued: [{ text: "and" }], keptWorktrees: ["/w"] });
    expect(parseDiscardedSetup(json)).toEqual({
      draftJson: "{}",
      error: "no",
      first: { text: "go", composerText: "go!", attachments: ["/a"] },
      queued: [{ text: "and", composerText: "", attachments: [] }],
      keptWorktrees: ["/w"],
    });
  });

  it.each(["", "nope", "null", "[]"])("gives nothing back for %j", (json) => {
    expect(parseDiscardedSetup(json)).toEqual({ draftJson: "", error: "", first: null, queued: [], keptWorktrees: [] });
  });
});

describe("what a draft's picks keep when it is put back", () => {
  const world = {
    projects: { a: { worktrees: [{ path: "/a" }, { path: "/a-wt" }] }, b: { worktrees: [{ path: "/b" }] } },
    workspaces: { w: {} },
  };
  const none: PlacePicks = { worktree: null, base: null, projects: null, workspace: null, primary: null };

  it.each<[string, PlacePicks, PlacePicks]>([
    ["nothing picked stays nothing picked", none, none],
    ["all there: all kept", { worktree: { kind: "existing", path: "/a-wt" }, base: "dev", projects: ["a", "b"], workspace: "w", primary: "b" }, { worktree: { kind: "existing", path: "/a-wt" }, base: "dev", projects: ["a", "b"], workspace: "w", primary: "b" }],
    ["a removed project leaves the set, and the base it shared goes", { ...none, base: "dev", projects: ["a", "gone"] }, { ...none, base: null, projects: ["a"] }],
    ["a removed workspace leaves none, and its folder as primary goes", { ...none, workspace: "gone", primary: "workspace" }, { ...none, workspace: "", primary: null }],
    ["a worktree no longer on disk goes back to the default", { ...none, worktree: { kind: "existing", path: "/old" } }, none],
    ["a primary no longer registered goes back to the default", { ...none, projects: ["a"], primary: "gone" }, { ...none, projects: ["a"] }],
    ["a new branch, in place and an existing branch are not checked here", { ...none, worktree: { kind: "branch", name: "x" } }, { ...none, worktree: { kind: "branch", name: "x" } }],
  ])("%s", (_n, picks, want) => {
    expect(keptPlace(picks, world)).toEqual(want);
  });

  it.each([
    ["an offered model stays", "m1", "m1"],
    ["a retired model is its replacement", "old", "m2"],
    ["one replaced by a model not offered goes back to the default", "older", null],
    ["a model no longer offered goes back to the default", "gone", null],
    ["none picked stays none", null, null],
  ])("%s", (_n, model, want) => {
    const offered = [{ value: "m1" }, { value: "m2" }];
    expect(keptModel(model, offered, { old: "m2", older: "m3" })).toBe(want);
  });

  it("without replacements a model not offered goes back to the default", () => {
    expect(keptModel("old", [{ value: "m2" }])).toBeNull();
  });

  const list = (defaultBranch: string, ...branches: string[]) => ({ defaultBranch, branches });
  it.each<[string, Parameters<typeof keptBranches>[0], Parameters<typeof keptBranches>[1], ReturnType<typeof keptBranches>]>([
    ["kept while every git project has the base, and one has the branch", { base: "dev", worktree: { kind: "branch", name: "feat" } }, [list("main", "dev", "feat"), list("main", "dev")], { base: "dev", worktree: { kind: "branch", name: "feat" } }],
    ["a base one project lacks goes", { base: "dev", worktree: null }, [list("main", "dev"), list("main")], { base: null, worktree: null }],
    ["a branch no project has goes", { base: null, worktree: { kind: "branch", name: "gone" } }, [list("main", "dev")], { base: null, worktree: null }],
    ["a default branch counts", { base: "trunk", worktree: { kind: "branch", name: "trunk" } }, [list("trunk")], { base: "trunk", worktree: { kind: "branch", name: "trunk" } }],
    ["a list that could not be read: nothing is known gone", { base: "dev", worktree: { kind: "branch", name: "gone" } }, [list("main"), null], { base: "dev", worktree: { kind: "branch", name: "gone" } }],
    ["no git project: nothing to check", { base: "dev", worktree: null }, [], { base: "dev", worktree: null }],
    ["other worktree picks are not branches", { base: null, worktree: { kind: "new" } }, [list("main")], { base: null, worktree: { kind: "new" } }],
  ])("%s", (_n, picks, lists, want) => {
    expect(keptBranches(picks, lists)).toEqual(want);
  });

  it.each([
    ["an offered level stays", "xhigh", "xhigh"],
    ["the retired max is xhigh", "max", "xhigh"],
    ["a level never offered is not set", "huge", null],
    ["none picked stays none", undefined, null],
  ])("a stored effort: %s", (_n, effort, want) => {
    expect(parsePicks({ effort }).effort).toBe(want);
  });

  it("a discarded setup saved at max comes back at xhigh", () => {
    expect(parseSetupDraft(encodeSetupDraft({ ...draft, effort: "max" }))?.effort).toBe("xhigh");
  });

  it("reads a picks object defensively: what makes no sense is not set", () => {
    expect(parsePicks({ model: 5, effort: "high", permission: "bypassPermissions", worktree: { kind: "elsewhere" }, base: ["x"], projects: ["a", 3], workspace: null, primary: "a" })).toEqual({
      model: null,
      effort: "high",
      permission: null,
      worktree: null,
      base: null,
      projects: ["a"],
      workspace: null,
      primary: "a",
    });
  });
});
