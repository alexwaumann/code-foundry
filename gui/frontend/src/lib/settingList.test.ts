import { expect, it } from "vitest";
import { listSetting, settingList, splitTyped, typedList } from "./settingList";

it.each([
  ["items", '["a b","c"]', ["a b", "c"]],
  ["the empty list", "[]", []],
  ["unset", undefined, []],
  ["no list", "a, b", []],
  ["other JSON", '{"a":1}', []],
])("reads %s", (_name, value, want) => {
  expect(settingList(value)).toEqual(want);
});

it("writes what it reads, and shows it with commas", () => {
  const items = ["JetBrains Mono", '"SF" <Mono>'];
  expect(settingList(listSetting(items))).toEqual(items);
  expect(listSetting([])).toBe("[]");
  expect(splitTyped(typedList(items))).toEqual(items);
  expect(splitTyped(" a b ,, c\nd,")).toEqual(["a b", "c", "d"]);
  expect(splitTyped(" , ")).toEqual([]);
});
