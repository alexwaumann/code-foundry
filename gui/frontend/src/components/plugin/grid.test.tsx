/**
 * Grid column formula and spans (docs/notes/plugins-layout-2-grid-inline.md).
 */
import { describe, expect, it } from "vitest";
import type { GridItemData, ViewNode } from "@/api/plugin";
import { GRID_GAP, GRID_MAX_COLUMNS, GRID_MAX_SPAN, GRID_MIN_WIDTH, gridColumns, gridMinWidth, gridSpan } from "./layout";

const text = (key: string): ViewNode => ({ key, text: { content: key } });
const item = (key: string, extra: Partial<GridItemData> = {}, children: ViewNode[] = [text(`${key}-t`)]): GridItemData => ({ key, children, ...extra });

describe("grid: the formula", () => {
  it("fits floor((width + 12) / (minWidth + 12)) columns, at least 1 and at most 6", () => {
    expect([GRID_MIN_WIDTH, GRID_GAP, GRID_MAX_COLUMNS, GRID_MAX_SPAN]).toEqual([240, 12, 6, 2]);
    expect(gridColumns(null, 240)).toBe(1);
    expect(gridColumns(0, 240)).toBe(1);
    expect(gridColumns(239, 240)).toBe(1);
    // The side panel at its default width: one column, at the default and at 160 px.
    expect(gridColumns(328, 240)).toBe(1);
    expect(gridColumns(328, 160)).toBe(1);
    expect(gridColumns(491, 240)).toBe(1);
    expect(gridColumns(492, 240)).toBe(2);
    expect(gridColumns(743, 240)).toBe(2);
    expect(gridColumns(744, 240)).toBe(3);
    expect(gridColumns(332, 160)).toBe(2);
    expect(gridColumns(412, 200)).toBe(2);
    expect(gridColumns(411, 200)).toBe(1);
    expect(gridColumns(6 * 160 + 5 * 12, 160)).toBe(6);
    expect(gridColumns(4000, 160)).toBe(6);
    expect(gridColumns(4000, 480)).toBe(6);
    expect(gridColumns(2 * 480 + 12, 480)).toBe(2);
  });

  it("takes minWidth in 160..480, else 240", () => {
    expect(gridMinWidth({ items: [] })).toBe(240);
    expect(gridMinWidth({ items: [], minWidth: 160 })).toBe(160);
    expect(gridMinWidth({ items: [], minWidth: 480 })).toBe(480);
    expect(gridMinWidth({ items: [], minWidth: 159 })).toBe(240);
    expect(gridMinWidth({ items: [], minWidth: 481 })).toBe(240);
    expect(gridMinWidth({ items: [], minWidth: Number.NaN })).toBe(240);
  });

  it("spans 1 or 2 columns, never more than there are", () => {
    expect(gridSpan(item("a"), 3)).toBe(1);
    expect(gridSpan(item("a", { span: 2 }), 3)).toBe(2);
    expect(gridSpan(item("a", { span: 2 }), 1)).toBe(1);
    expect(gridSpan(item("a", { span: 3 }), 6)).toBe(1);
    expect(gridSpan(item("a", { span: 0 }), 6)).toBe(1);
    expect(gridSpan(item("a", { span: 1.5 }), 6)).toBe(1);
  });
});
