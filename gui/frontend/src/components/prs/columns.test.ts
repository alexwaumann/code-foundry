import { describe, expect, it } from "vitest";
import { COLUMNS, IMPORTANCE, visibleColumns } from "./columns";
import { SECTIONS } from "@/lib/pr/pageModel";

describe("visibleColumns", () => {
  it("each table ranks exactly its own columns, and every shown set is a prefix of the ranking", () => {
    for (const s of SECTIONS) {
      expect([...IMPORTANCE[s]].sort()).toEqual([...COLUMNS[s]].sort());
      for (let w = 0; w <= 1400; w += 10) {
        const shown = new Set(visibleColumns(s, w));
        expect(IMPORTANCE[s].slice(0, shown.size).every((c) => shown.has(c))).toBe(true);
      }
    }
  });
});
