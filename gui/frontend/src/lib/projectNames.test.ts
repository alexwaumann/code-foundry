// @vitest-environment node
import { describe, expect, it } from "vitest";
import { nameHint, type NamedProject } from "./projectNames";

const p = (id: string, name: string, path: string): NamedProject => ({ id, name, path });

describe("nameHint", () => {
  it.each<[string, NamedProject[], string, string]>([
    ["a unique name: none", [p("a", "api", "/Users/me/work/api"), p("b", "web", "/Users/me/work/web")], "a", ""],
    ["two of a name: parent and folder", [p("a", "api", "/Users/me/work/api"), p("b", "api", "/Users/me/personal/api")], "b", "personal/api"],
    ["three of a name", [p("a", "alpha", "/x/dupes/a/alpha"), p("b", "alpha", "/x/dupes/b/alpha"), p("c", "alpha", "/x/alpha")], "c", "x/alpha"],
    ["the same parent's name: one segment more", [p("a", "api", "/Users/me/one/src/api"), p("b", "api", "/Users/me/two/src/api")], "a", "one/src/api"],
    ["different depths", [p("a", "api", "/Users/me/src/api"), p("b", "api", "/Users/me/old/archive/src/api")], "a", "me/src/api"],
    ["names differing only in case are the same", [p("a", "API", "/Users/me/work/api"), p("b", "api", "/Users/me/personal/api")], "a", "work/api"],
    ["a renamed project shows its folder", [p("a", "api", "/Users/me/work/backend"), p("b", "api", "/Users/me/work/api")], "a", "work/backend"],
    ["no path yet: none", [p("a", "api", ""), p("b", "api", "/Users/me/work/api")], "a", ""],
    ["an unknown id: none", [p("a", "api", "/Users/me/work/api")], "z", ""],
  ])("%s", (_n, projects, id, want) => {
    expect(nameHint(projects, id)).toBe(want);
  });
});
