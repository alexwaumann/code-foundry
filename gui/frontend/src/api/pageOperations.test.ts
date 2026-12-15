import { expect, it } from "vitest";
import { artifactActions } from "./artifactActions";
import { artifactReads, isArtifactRead } from "./artifactReads";

it("offers a trusted page what does not need a plugin, reads apart from the rest", () => {
  expect(artifactReads).toContain("thread.get");
  expect(artifactActions).toEqual(expect.arrayContaining(["pr.merge", "pr.show", "thread.pin"]));
  const all = [...artifactReads, ...artifactActions];
  expect(new Set(all).size).toBe(all.length);
  for (const name of ["surface.open", "companion.status", "companion.open"]) expect(all).not.toContain(name);
});

it("lets a page watch only what is declared as a watch", () => {
  expect(isArtifactRead("pr.branch", true)).toBe(true);
  expect(isArtifactRead("pr.diff")).toBe(true);
  expect(isArtifactRead("pr.diff", true)).toBe(false);
  expect(isArtifactRead("pr.merge")).toBe(false);
  expect(isArtifactRead("constructor", true)).toBe(false);
});
