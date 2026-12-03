import { describe, expect, it } from "vitest";
import type { TimelineRow, WorkerState, WorkersRow } from "./threadTimeline";
import { PIN_RADIUS, pinIndex, pinnable, pinState } from "./workerPin";

const card = (live: boolean, ...states: WorkerState[]): WorkersRow => ({
  type: "workers",
  key: `w:${String(live)}`,
  live,
  folded: !live,
  start: 0,
  end: null,
  lines: states.map((state, i) => ({ id: `W${String(i)}`, state, since: 0, until: null })),
});

describe("pinState", () => {
  // The title line is 32px tall with its borders; the top edge is at 0 (or 58 under the find bar).
  const cases: { name: string; title: number; pin: number; cardBottom: number | null; pinned: boolean; radius: number }[] = [
    { name: "card well in view", title: 300, pin: 300, cardBottom: 300 + 32 + 75, pinned: false, radius: 0 },
    { name: "its title exactly at the edge: not yet", title: 0, pin: 0, cardBottom: 107, pinned: false, radius: 0 },
    { name: "half a pixel above: subpixel slack, not yet", title: -0.4, pin: 0, cardBottom: 106.6, pinned: false, radius: 0 },
    { name: "a pixel above: pinned, its lines go on under it (square bottom)", title: -1, pin: 0, cardBottom: 106, pinned: true, radius: 0 },
    { name: "the last line half under it", title: -60, pin: 0, cardBottom: 47, pinned: true, radius: 0 },
    { name: "the last line's rounded bottom sliding under it", title: -71, pin: 0, cardBottom: 36, pinned: true, radius: 6 },
    { name: "the card all gone under it: round", title: -200, pin: 0, cardBottom: -93, pinned: true, radius: PIN_RADIUS },
    { name: "the card far above, its row not mounted", title: -5000, pin: 0, cardBottom: null, pinned: true, radius: PIN_RADIUS },
    { name: "under the find bar: the edge is lower", title: 40, pin: 58, cardBottom: 147, pinned: true, radius: 0 },
    { name: "under the find bar, in view", title: 120, pin: 120, cardBottom: 227, pinned: false, radius: 0 },
  ];
  it.each(cases)("$name", ({ title, pin, cardBottom, pinned, radius }) => {
    expect(pinState({ title, pin, height: 32, cardBottom })).toEqual({ pinned, radius });
  });
});

describe("pinnable / pinIndex", () => {
  it.each([
    ["the current card with a worker working", card(true, "finished", "working"), true],
    ["the current card with one that needs the user", card(true, "needs"), true],
    ["the current card with one that asks", card(true, "asks"), true],
    ["the current card with nothing running (Worked with)", card(true, "finished", "failed"), false],
    ["a frozen card, even with a worker working", card(false, "working"), false],
  ] as const)("%s → %s", (_n, row, want) => {
    expect(pinnable(row)).toBe(want);
  });

  it("finds the current card; none when nothing pins", () => {
    const user: TimelineRow = { type: "user", key: "u1", id: "u1" };
    expect(pinIndex([user, card(false, "working"), user, card(true, "working")])).toBe(3);
    expect(pinIndex([user, card(false, "working"), user, card(true, "finished")])).toBe(-1);
    expect(pinIndex([])).toBe(-1);
  });
});
