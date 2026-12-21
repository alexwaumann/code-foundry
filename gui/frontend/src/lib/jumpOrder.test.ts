// @vitest-environment node
import { describe, expect, it } from "vitest";
import { buildShellSections, jumpDigits, jumpOrder, shellRows, shellThreadOrder, type ShellListOptions, type ShellListThread } from "./shellSections";

/**
 * cmd+1..9's order and the numbers the sidebar shows while cmd is held
 * (docs/notes/sidebar-jump-numbers.md): one order for both, the expanded list's rows as drawn or
 * the rail's icons.
 */

const t = (id: string, o: Partial<ShellListThread> = {}): ShellListThread => ({ id, pinned: false, group: "idle", archivedAtMs: null, snoozedUntilMs: null, spaceId: "A", ...o });

const OPTS: ShellListOptions = { currentSpaceId: "A", needsScope: "all", drafts: [{ id: "d-1", label: "Draft" }] };

const WORLD: ShellListThread[] = [
  t("idle-a", { lastActivityAtMs: 100 }),
  t("ask-a", { group: "prompt", statusChangedAtMs: 10 }),
  t("done-a", { group: "done", statusChangedAtMs: 5 }),
  t("work-a", { group: "working" }),
  t("pin-a", { pinned: true }),
  t("snooze-a", { snoozedUntilMs: Date.now() + 60_000 }),
  t("arch-a", { archivedAtMs: 2 }),
];

const rowsOf = (opts: Partial<ShellListOptions>) => shellRows(buildShellSections(WORLD, { ...OPTS, ...opts }));

describe("jumpOrder", () => {
  it.each<[string, Partial<ShellListOptions>, boolean, string[]]>([
    ["expanded, every section open: every thread row, the draft skipped", { snoozedCollapsed: false, archivedCollapsed: false }, false, ["ask-a", "pin-a", "done-a", "idle-a", "work-a", "snooze-a", "arch-a"]],
    ["expanded, the footers collapsed", { workingCollapsed: true, snoozedCollapsed: true, archivedCollapsed: true }, false, ["ask-a", "pin-a", "done-a", "idle-a"]],
    ["expanded, Needs you and Active collapsed: the footers' rows only", { needsCollapsed: true, activeCollapsed: true }, false, ["work-a", "snooze-a", "arch-a"]],
    ["the rail: Needs you and Active, no footer row", { snoozedCollapsed: false, archivedCollapsed: false }, true, ["ask-a", "pin-a", "done-a", "idle-a"]],
  ])("%s", (_name, opts, rail, want) => {
    expect(jumpOrder(rowsOf(opts), rail)).toEqual(want);
  });
});

describe("shellThreadOrder", () => {
  it("expanded: the rows as drawn, collapsed sections skipped", () => {
    expect(shellThreadOrder(WORLD, { ...OPTS, needsCollapsed: true, workingCollapsed: true, snoozedCollapsed: true, archivedCollapsed: true })).toEqual(["pin-a", "done-a", "idle-a"]);
  });

  it("the rail: every Needs you and Active icon, whatever the expanded list has collapsed, and no footer row", () => {
    expect(shellThreadOrder(WORLD, { ...OPTS, needsCollapsed: true, activeCollapsed: true, snoozedCollapsed: false }, true)).toEqual(["ask-a", "pin-a", "done-a", "idle-a"]);
  });
});

describe("jumpDigits", () => {
  it("numbers the first nine, 1 to 9, and nothing after", () => {
    const ids = Array.from({ length: 12 }, (_, i) => `t-${String(i + 1)}`);
    const d = jumpDigits(ids);
    expect([...d.entries()]).toEqual(ids.slice(0, 9).map((id, i) => [id, i + 1]));
    expect(d.has("t-10")).toBe(false);
  });

  it("fewer than nine: each one its place", () => {
    expect([...jumpDigits(["a", "b"]).entries()]).toEqual([
      ["a", 1],
      ["b", 2],
    ]);
  });
});
