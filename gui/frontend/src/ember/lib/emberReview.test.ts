import { describe, expect, it } from "vitest";
import type { CompareFileView } from "@/api/compare";
import { imageType, reviewCheckouts, screenshotPair } from "./emberReview";

function file(path: string, status = "A"): CompareFileView {
  return { path, status, oldPath: "", added: 0, deleted: 0, binary: true, submodule: false };
}

describe("worker artifacts", () => {
  it("uses the worker’s own primary and only recorded sibling checkouts", () => {
    const primary = { projectId: "one", path: "/checkout" };
    const other = { projectId: "two", path: "/other" };
    expect(reviewCheckouts({ projectId: primary.projectId, worktreePath: primary.path, checkoutPaths: [other, primary, { projectId: "three", path: "" }] })).toEqual([primary, other]);
    expect(reviewCheckouts({ projectId: "", worktreePath: "/home", checkoutPaths: [] })).toEqual([]);
  });

  it.each(["before.png", "screenshots/preview.before.jpg", "preview-before.webp", "home_before.PNG"])("pairs %s with its matching addition in either order", (path) => {
    const a = file(path);
    const b = file(path.replace("before", "after"), "?");
    for (const selected of [a, b]) expect(screenshotPair(selected, [b, a])).toEqual([a, b]);
  });

  it.each([
    ["before.png", "elsewhere/after.png", "A"],
    ["somebefore.png", "someafter.png", "A"],
    ["before.png", "after.png", "M"],
    ["before.png", "after.png", "D"],
    ["before.svg", "after.svg", "A"],
    ["before.png", "after.webp", "A"],
  ])("leaves %s alone beside %s (%s)", (first, second, status) => {
    const a = file(first);
    const b = file(second, status);
    for (const selected of [a, b]) expect(screenshotPair(selected, [a, b])).toBeNull();
  });

  it("only offers raster image previews", () => {
    expect(imageType("photo.JPG")).toBe("image/jpeg");
    expect(imageType("photo.png.html")).toBeUndefined();
    expect(imageType("preview.svg")).toBeUndefined();
  });
});
