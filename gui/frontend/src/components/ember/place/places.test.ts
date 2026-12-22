import { describe, expect, it } from "vitest";
import { choose, flies, type Now, type Place, type PlaceName } from "./places";

const el = {} as HTMLElement;
/** A place, or with `!` one in the focused pane. Its id is its name and pane: "header:b". */
const place = (spec: string): Place => {
  const id = spec.replace("!", "");
  return { id, name: id.split(":")[0] as PlaceName, el, focused: spec.endsWith("!") };
};

describe("where Ember lives", () => {
  const home: Now = { on: true, chat: false, typing: null };
  const chat: Now = { on: true, chat: true, typing: null };
  const writing: Now = { ...chat, typing: "composer:a" };
  it.each<[string, Now, string[], string | null, string | null, boolean?]>([
    ["another thread is open: the row", home, ["row"], null, "row"],
    ["the sidebar is a rail: the rail", home, ["rail"], null, "rail"],
    ["its chat is selected: the header", chat, ["row", "header!"], "row", "header"],
    ["the same from the rail", chat, ["rail", "header!"], "rail", "header"],
    ["its chat is empty: the perch", chat, ["row", "perch!"], "row", "perch"],
    ["the chat shows in another pane but isn't selected: the row", home, ["row", "header"], "header", "row"],
    ["selected, still loading: it waits in the row", chat, ["row"], "row", "row", true],
    ["selected, and no sidebar either", chat, [], null, null, true],
    ["two panes show the chat: the focused one", chat, ["row", "header:a", "header:b!"], "header:a", "header:b"],
    ["neither has the focus, as with the board beside it: it stays", chat, ["row", "header:a", "header:b"], "header:b", "header:b"],
    ["nothing is written in its composer: the header", chat, ["row", "header:a!", "composer:a!"], "composer:a", "header:a"],
    ["the user writes there: the composer", writing, ["row", "header:a!", "composer:a!"], "header:a", "composer:a"],
    ["of two panes, the composer that is written in", writing, ["header:a", "composer:a", "header:b!", "composer:b!"], "header:b", "composer:a"],
    ["the user writes in an empty chat: the perch", writing, ["row", "perch!", "composer:a!"], "row", "perch"],
    ["another thread is selected meanwhile: the row", { ...writing, chat: false }, ["row", "header:a", "composer:a"], "composer:a", "row"],
    ["nowhere to go", home, ["header"], "header", null],
    ["Ember is off", { ...home, on: false }, ["row"], "row", null],
  ])("%s", (_, now, places, at, goal, awaited = false) => {
    const all = places.map(place);
    const choice = choose(all, now, all.find((p) => p.id === at) ?? null);
    expect([choice.goal?.id ?? null, choice.awaited]).toEqual([goal, awaited]);
  });

  it("passes over a place without room, which it only asks of one that would win", () => {
    const all = ["header:a!", "composer:a!", "composer:b!"].map(place);
    const asked: string[] = [];
    const { goal } = choose(all, writing, null, (p) => {
      asked.push(p.id);
      return p.name !== "composer";
    });
    expect([goal?.id, asked]).toEqual(["header:a", ["header:a", "composer:a"]]);
  });

  it("flies between the sidebar and the chat, not inside the sidebar or to a chat a reset emptied", () => {
    expect([flies("row", "header"), flies("header", "rail"), flies("row", "perch"), flies("perch", "header"), flies("header", "header"), flies("header", "composer"), flies("composer", "header"), flies("composer", "row")])
      .toEqual([true, true, true, true, true, true, true, true]);
    expect([flies("row", "rail"), flies("rail", "row"), flies("header", "perch"), flies("composer", "perch")]).toEqual([false, false, false, false]);
  });
});
