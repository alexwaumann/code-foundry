import { describe, expect, it } from "vitest";

import { scopeWords } from "./state";

describe("scopeWords: the threads that get a plugin's environment", () => {
  it.each([
    ["no scope is every thread", null, "every project and threads without a project"],
    ["projects", { names: ["api", "web"], noProject: false }, "api, web"],
    ["projects and threads without one", { names: ["api"], noProject: true }, "api and threads without a project"],
    ["threads without a project alone", { names: [], noProject: true }, "no project"],
  ])("%s", (_, scope, want) => {
    expect(scopeWords(scope)).toBe(want);
  });
});
