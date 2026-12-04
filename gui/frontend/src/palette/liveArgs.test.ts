import { afterEach, describe, expect, it } from "vitest";
import { setUserThemes, themeById, type UserThemeFile } from "@/themes";
import { resetLayout } from "@/stores/layout";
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
    ["space.switch", "space"],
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
    expect(liveChoices("space.switch", "space")).toEqual([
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
    expect(liveChoices("space.switch", "space")?.map((c) => c.value)).toEqual(["sp-b", "sp-c"]);
  });

  it("only for its own arg", async () => {
    await seedSpaces([
      ["sp-a", "Main"],
      ["sp-b", "Two"],
    ]);
    expect(liveChoices("space.switch", "index")).toBeNull();
    expect(liveChoices("space.remove", "space")).toBeNull();
  });
});

describe("Delete Theme's choices", () => {
  it("the user's themes only, by id with name and scheme", () => {
    setUserThemes([userFile("ocean-dusk", "Ocean Dusk", "catppuccin-mocha"), userFile("paper", "Paper", "github-light")], false);
    expect(liveChoices("theme.delete", "theme")).toEqual([
      { value: "ocean-dusk", label: "Ocean Dusk", hint: "dark" },
      { value: "paper", label: "Paper", hint: "light" },
    ]);
  });
});

describe("hasLiveChoices", () => {
  it("false with one space, true with two; true before the layout has loaded", async () => {
    expect(hasLiveChoices("space.switch")).toBe(true);
    await seedSpaces([["sp-a", "Main"]]);
    expect(hasLiveChoices("space.switch")).toBe(false);
    await seedSpaces([
      ["sp-a", "Main"],
      ["sp-b", "Two"],
    ]);
    expect(hasLiveChoices("space.switch")).toBe(true);
  });

  it("false with no theme of the user's, true with one", () => {
    expect(hasLiveChoices("theme.delete")).toBe(false);
    setUserThemes([userFile("paper", "Paper", "github-light")], false);
    expect(hasLiveChoices("theme.delete")).toBe(true);
  });

  it("true for a command with no live arg", () => {
    expect(hasLiveChoices("project.refresh")).toBe(true);
  });
});
