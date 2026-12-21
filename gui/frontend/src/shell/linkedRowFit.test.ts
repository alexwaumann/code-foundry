// @vitest-environment node
import { describe, expect, it } from "vitest";
import { linkedRowFit, NAME_MIN_PX } from "./linkedRowFit";

// The order things give way as the pane narrows (docs/notes/tab-closes-with-thread.md): the
// name is cut first, down to NAME_MIN_PX; then the switch drops its words; then the name again.
describe("linkedRowFit", () => {
  const w = { fixed: 200, name: 300, words: 110 };
  it.each([
    ["everything fits", 700, { words: true, name: 300, cut: false }],
    ["the name is cut first, the words stay", 500, { words: true, name: 190, cut: true }],
    ["the name down to its minimum, the words still there", 200 + 110 + NAME_MIN_PX, { words: true, name: NAME_MIN_PX, cut: true }],
    ["one px less: the words drop and the name gets their room", 200 + 110 + NAME_MIN_PX - 1, { words: false, name: 110 + NAME_MIN_PX - 1, cut: true }],
    ["narrower still: only the name shrinks further", 230, { words: false, name: 30, cut: true }],
    ["narrower than what never drops: the name gets nothing", 150, { words: false, name: 0, cut: true }],
  ])("%s", (_name, avail, want) => {
    expect(linkedRowFit({ avail, ...w })).toEqual(want);
  });

  it("keeps the words for a short name that fits whole beside them", () => {
    expect(linkedRowFit({ avail: 200 + 110 + 40, fixed: 200, name: 40, words: 110 })).toEqual({ words: true, name: 40, cut: false });
    expect(linkedRowFit({ avail: 200 + 110 + 39, fixed: 200, name: 40, words: 110 })).toEqual({ words: false, name: 40, cut: false });
  });
});
