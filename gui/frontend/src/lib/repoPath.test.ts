// @vitest-environment node
import { expect, it } from "vitest";
import casesJson from "../../../../internal/store/project/testdata/compared_paths.json?raw";
import { comparedPath, comparePath, isRepoPath } from "./repoPath";

const cases = JSON.parse(casesJson) as { path: string; want?: string; refused?: string; times?: number }[];

it.each(cases)("a file of a comparison is the daemon's: $path", ({ path, want, refused, times = 1 }) => {
  expect(comparedPath(path.repeat(times))).toEqual(refused === undefined ? { path: want?.repeat(times) } : { refused });
});

it("a folder is compared without its slash, and the checkout is one", () => {
  expect(comparePath("src/")).toEqual({ path: "src" });
  expect(comparePath("src/..")).toEqual({ path: "." });
  expect(comparePath("a\0")).toHaveProperty("refused");
});

it("a pull request's file is spelled as Git lists it", () => {
  for (const path of ["a.ts", "src/a b.ts", "a".repeat(4096)]) expect(isRepoPath(path)).toBe(true);
  for (const path of ["", "/a", "a/", "a//b", "./a", "a/../b", "a\nb", "a".repeat(4097)]) expect(isRepoPath(path)).toBe(false);
});
