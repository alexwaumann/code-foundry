import { expect, it } from "vitest";
import { bindTabMenu, parseMenu, useMenus } from "./tabMenu";

it("rejects malformed menu labels, duplicate ids and oversized menus", () => {
  const row = { id: "a", label: "Update" };
  for (const value of [null, [null], [row, row], [{ ...row, disabled: "false" }], [{ ...row, label: "x\ny" }],
    [{ ...row, label: "a".repeat(81) }], Array.from({ length: 13 }, (_, i) => ({ ...row, id: String(i) }))]) {
    expect(parseMenu(value)).toBeNull();
  }
  expect(parseMenu([{ ...row, disabled: true }])).toEqual([{ ...row, disabled: true }]);
});

it("a retired document cannot remove the new menu or host fallback", () => {
  const remove = bindTabMenu("t", "fallback", { title: "Details", run() {} });
  const item = { items: [], owner: "first", select() {} };
  const stale = bindTabMenu("t", "contribution", item);
  const current = bindTabMenu("t", "contribution", { ...item, owner: "second" });
  stale();
  expect(useMenus.getState().get("t")?.contribution?.owner).toBe("second");
  current();
  expect(useMenus.getState().get("t")?.fallback?.title).toBe("Details");
  remove();
  expect(useMenus.getState().has("t")).toBe(false);
});

it("an item may bring a text to copy", () => {
  expect(parseMenu([{ id: "a", label: "Copy link", copy: "https://x.test" }])).toEqual([{ id: "a", label: "Copy link", disabled: false, copy: "https://x.test" }]);
  expect(parseMenu([{ id: "a", label: "Copy link", copy: 1 }])).toBeNull();
  expect(parseMenu([{ id: "a", label: "Copy link", copy: "x".repeat(1001) }])).toBeNull();
});
