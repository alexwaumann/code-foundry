import { describe, expect, it } from "vitest";
import { defaultVisibility, keepVisibility, type PublishOwnerView } from "./publish";

const owner = (allowed: PublishOwnerView["allowed"], known = true): PublishOwnerView => ({ login: "o", kind: "org", allowed, known });

describe("defaultVisibility", () => {
  it.each([
    ["Internal where the policy offers it", owner(["public", "internal", "private"]), "internal"],
    ["Internal before Private alone", owner(["internal", "private"]), "internal"],
    ["the most open otherwise", owner(["public", "private"]), "public"],
    ["Public when the policy is unknown", owner(["public", "internal", "private"], false), "public"],
    ["never Private", owner(["private"]), null],
    ["nothing without an owner", undefined, null],
  ] as const)("%s", (_, o, want) => {
    expect(defaultVisibility(o)).toBe(want);
  });
});

describe("keepVisibility", () => {
  it("keeps the choice the next owner allows, else takes its default", () => {
    expect(keepVisibility("private", owner(["public", "internal", "private"]))).toBe("private");
    expect(keepVisibility("internal", owner(["public", "private"]))).toBe("public");
  });
});
