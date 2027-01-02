import { afterEach, describe, expect, it } from "vitest";
import { setUserThemes, themeById, type UserThemeFile } from "@/themes";
import { useActionsStore } from "@/stores/actions";
import { emptyContext } from "@/stores/context";
import { resetLayout } from "@/stores/layout";
import { useThreadsStore } from "@/stores/threads";
import { seedWorld } from "@/test/projectsWorld";
import { layoutOf, seedLayout, space } from "@/test/shellLayout";
import { hasLiveChoices, liveArgOf, liveChoices } from "./liveArgs";

function userFile(id: string, name: string, from: string): UserThemeFile {
  const src = themeById.get(from);
  if (!src) throw new Error(from);
  return { id, name, scheme: src.scheme, source: "", base: src.base, from, createdBy: "", path: `/h/themes/${id}.json` };
}

/** Spaces in bar order; the first is current unless `current` says otherwise. */
async function seedSpaces(spaces: [id: string, name: string][], current = spaces[0]?.[0] ?? ""): Promise<void> {
  const l = layoutOf(spaces.map(([id, name]) => space(null, "", { id, name })));
  await seedLayout({ ...l, currentSpaceId: current });
}

afterEach(() => {
  resetLayout();
  setUserThemes([]);
});

describe("liveArgOf", () => {
  it.each([
    ["space.focus", "space"],
    ["theme.delete", "theme"],
    ["space.remove", undefined],
  ])("%s", (name, want) => {
    expect(liveArgOf(name)).toBe(want);
  });
});

describe("Switch Space's choices", () => {
  it("every space but the current, in bar order, by id with its name and bar place", async () => {
    await seedSpaces(
      [
        ["sp-a", "Main"],
        ["sp-b", "Review"],
        ["sp-c", "Quiet"],
      ],
      "sp-b",
    );
    expect(liveChoices("space.focus", "space", emptyContext)).toEqual([
      { value: "sp-a", label: "Main", hint: "1" },
      { value: "sp-c", label: "Quiet", hint: "3" },
    ]);
  });

  it("two spaces with one name keep distinct values", async () => {
    await seedSpaces([
      ["sp-a", "Main"],
      ["sp-b", "Work"],
      ["sp-c", "Work"],
    ]);
    expect(liveChoices("space.focus", "space", emptyContext)?.map((c) => c.value)).toEqual(["sp-b", "sp-c"]);
  });

  it("only for its own arg", async () => {
    await seedSpaces([
      ["sp-a", "Main"],
      ["sp-b", "Two"],
    ]);
    expect(liveChoices("space.focus", "index", emptyContext)).toBeNull();
    expect(liveChoices("space.remove", "space", emptyContext)).toBeNull();
  });
});

describe("Delete Theme's choices", () => {
  it("the user's themes only, by id with name and scheme", () => {
    setUserThemes([userFile("ocean-dusk", "Ocean Dusk", "catppuccin-mocha"), userFile("paper", "Paper", "github-light")], false);
    expect(liveChoices("theme.delete", "theme", emptyContext)).toEqual([
      { value: "ocean-dusk", label: "Ocean Dusk", hint: "dark" },
      { value: "paper", label: "Paper", hint: "light" },
    ]);
  });
});

describe("hasLiveChoices", () => {
  it("false with one space, true with two; true before the layout has loaded", async () => {
    expect(hasLiveChoices("space.focus", emptyContext)).toBe(true);
    await seedSpaces([["sp-a", "Main"]]);
    expect(hasLiveChoices("space.focus", emptyContext)).toBe(false);
    await seedSpaces([
      ["sp-a", "Main"],
      ["sp-b", "Two"],
    ]);
    expect(hasLiveChoices("space.focus", emptyContext)).toBe(true);
  });

  it("false with no theme of the user's, true with one", () => {
    expect(hasLiveChoices("theme.delete", emptyContext)).toBe(false);
    setUserThemes([userFile("paper", "Paper", "github-light")], false);
    expect(hasLiveChoices("theme.delete", emptyContext)).toBe(true);
  });

  it("true for a command with no live arg", () => {
    expect(hasLiveChoices("git.fetch", emptyContext)).toBe(true);
  });
});

describe("the lists of a thread's projects and of actions", () => {
  it("Remove Project from Thread lists the thread's projects but the one it runs in; Add lists the others", () => {
    seedWorld();
    useThreadsStore.setState((s) => ({ byId: { ...s.byId, "s-1": { ...s.byId["s-1"], projectIds: ["repo-cf", "repo-dot"] } as never } }));
    const ctx = { ...emptyContext, activeThreadId: "s-1" };
    expect(liveChoices("thread.project.remove", "project", ctx)?.map((c) => c.label)).toEqual(["dotfiles"]);
    expect(liveChoices("thread.project.add", "project", ctx)?.map((c) => c.label)).toEqual(["ghostty-playground", "sketches", "writing"]);
  });

  it("actions by id: of the thread's projects, named by project when it has several, else of the project in front", () => {
    seedWorld();
    const a = (id: string, projectId: string, name: string) => ({ id, projectId, name, command: "make", icon: "play", inTerminal: true, onWorktreeCreate: false, position: 0 });
    useActionsStore.setState({ byId: { "a-1": a("a-1", "repo-cf", "Check"), "a-2": a("a-2", "repo-dot", "Check") } as never, byProject: { "repo-cf": ["a-1"], "repo-dot": ["a-2"] } });
    expect(liveChoices("action.run", "action", { ...emptyContext, activeProjectId: "repo-dot" })).toEqual([{ value: "a-2", label: "Check", hint: "make" }]);
    useThreadsStore.setState((s) => ({ byId: { ...s.byId, "s-1": { ...s.byId["s-1"], projectIds: ["repo-cf", "repo-dot"] } as never } }));
    expect(liveChoices("action.edit", "action", { ...emptyContext, activeThreadId: "s-1" })).toEqual([
      { value: "a-1", label: "Check", hint: "code-foundry" },
      { value: "a-2", label: "Check", hint: "dotfiles" },
    ]);
    expect(hasLiveChoices("action.run", { ...emptyContext, activeProjectId: "repo-sk" })).toBe(false);
  });
});
