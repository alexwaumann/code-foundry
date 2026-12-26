import { expect, it } from "vitest";
import { galleryLocation, galleryPaths } from "./galleryTarget";
import { checkedChange } from "./pageLocation";

it("tells a gallery's page the image it has open only while the tab has that image", () => {
  const paths = ["/w/a.png", "/w/b.png"];
  expect(galleryLocation("/w/b.png", paths)).toEqual({ path: "/w/b.png" });
  // A path the page kept that the tab no longer has, or never had: the page's own grid shows.
  expect(galleryLocation("/etc/hosts", paths)).toBeNull();
  expect(galleryLocation(undefined, paths)).toBeNull();
  expect(galleryLocation("", paths)).toBeNull();
});

it("finds an image where the daemon tells the page it is (gallery_target.go galleryPath)", () => {
  const images = [{ path: "/w/a.png" }, { path: "shots/b.png" }, { path: "~/c.png" }, { path: "/w/./a.png" }].map((i) => ({ ...i, caption: "", stamp: 0 }));
  expect(galleryPaths("/w", images)).toEqual(["/w/a.png", "/w/shots/b.png", "/w/a.png"]);
  expect(galleryPaths("", images)).toEqual(["/w/a.png", "/w/a.png"]);
  // A relative image the page has open opens, as the page was told of it.
  expect(galleryLocation("/w/shots/b.png", galleryPaths("/w", images))).toEqual({ path: "/w/shots/b.png" });
});

it("lets a gallery's page set the image open and nothing else", () => {
  expect(checkedChange("file", "gallery:t-1", { path: "/w/a.png" })).toEqual({ path: "/w/a.png" });
  expect(checkedChange("file", "gallery:t-1", { path: null })).toEqual({ path: null });
  expect(checkedChange("file", "gallery:t-1", { path: "a.png" })).toBe("path: expected the absolute path of one of the tab's images");
  expect(checkedChange("file", "gallery:t-1", { ask: null })).toBe("ask is not for the page to set");
  // A File tab's location is still its own.
  expect(checkedChange("file", "file:/w/a.png", { path: "/w/a.png" })).toBe("path is not for the page to set");
});
