import { expect, it } from "vitest";
import { artifactActions } from "./artifactActions";
import { artifactReads, isArtifactRead } from "./artifactReads";

it("offers a trusted page what is not about a plugin page's own file, reads apart from the rest", () => {
  expect(artifactReads).toContain("thread.list");
  expect(artifactActions).toEqual(expect.arrayContaining(["pr.merge", "pr.open", "thread.pin", "plugin.open"]));
  const all = [...artifactReads, ...artifactActions];
  expect(new Set(all).size).toBe(all.length);
  for (const name of ["file.edit", "file.discard", "file.unsaved"]) expect(all).not.toContain(name);
});

it("lets a page watch only what is declared as a watch", () => {
  expect(isArtifactRead("pr.list", true)).toBe(true);
  expect(isArtifactRead("git.log")).toBe(true);
  expect(isArtifactRead("git.log", true)).toBe(false);
  expect(isArtifactRead("pr.merge")).toBe(false);
  expect(isArtifactRead("constructor", true)).toBe(false);
});
