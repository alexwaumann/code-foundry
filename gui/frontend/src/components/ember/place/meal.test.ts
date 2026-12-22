import { beforeEach, describe, expect, it } from "vitest";
import { tagToken } from "@/lib/prompt";
import { EmberRig } from "../rig/rig";
import type { Spot } from "./flight";
import { Meal } from "./meal";
import { morselText, type Morsel, type Plate } from "./morsel";

const FRAME = 1 / 60;
const EMBER: Spot = { x: 900, y: 500, w: 50 };
/** Its mouth, a little over its feet. */
const MOUTH = { x: 900, y: 500 - 50 * (7 / 64 + .22) };

describe("the text of a morsel", () => {
  it.each<[string, string, string[], string]>([
    ["a short message", "Yes, go on", [], "Yes, go on"],
    ["a long one, cut to 24", "Draft the release notes for 0.20", [], "Draft the release notes…"],
    ["several lines as one", "One\n\n  two\nthree", [], "One two three"],
    ["a thread by its name", `Ask ${tagToken({ tagKind: "thread", id: "s-1", name: "Fix it" })} now`, [], "Ask Fix it now"],
    ["emoji are not cut in half", "👩‍🚀" + "x".repeat(30), [], `👩‍🚀${"x".repeat(20)}…`],
    ["one file", "", ["screen.png"], "screen.png"],
    ["several files", " ", ["a.png", "b.png", "c.pdf"], "3 files"],
    ["words before files", "Look", ["a.png"], "Look"],
    ["nothing", "", [], ""],
  ])("%s", (_, text, files, want) => {
    expect(morselText(text, files.map((name) => ({ name })))).toBe(want);
  });
});

class Table {
  readonly rig = new EmberRig({ random: () => .5 });
  readonly meal = new Meal(this.rig, () => undefined);
  /** Every plate there was: where its morsel is, and whether it is gone. */
  readonly plates: { x: number; y: number; scale: number; opacity: number; cleared: number }[] = [];
  serve() {
    const seen = { x: 0, y: 0, scale: 1, opacity: 1, cleared: 0 };
    return this.meal.serve((): Plate => {
      this.plates.push(seen);
      return {
        at: { x: 100, y: 520 },
        draw: ({ x, y, scale, opacity }: Morsel) => { Object.assign(seen, { x, y, scale, opacity }); },
        clear: () => { seen.cleared++; },
      };
    });
  }
  pass(ms: number, ember: Spot | null = EMBER) { for (let t = 0; t < ms - 1; t += 1000 * FRAME) this.meal.step(FRAME, ember); }
  /** What is still on the page. */
  get left() { return this.plates.filter((p) => !p.cleared).length; }
}

let table: Table;
beforeEach(() => { table = new Table(); });

describe("a meal", () => {
  it("lifts out of the composer and hovers until Ember is ready", () => {
    table.serve();
    expect([table.plates[0]?.x, table.plates[0]?.y]).toEqual([100, 520]);
    table.pass(1000);
    expect(table.meal.waiting).toBe(true);
    expect(table.plates[0]?.x).toBe(100);
    expect(Math.abs((table.plates[0]?.y ?? 0) - (520 - 46))).toBeLessThan(3);
  });

  it("is eaten with an open mouth, then gulped, then felt", () => {
    const { meal, rig } = table;
    table.serve();
    meal.sit();
    table.pass(300);
    expect(meal.pose).toMatchObject({ mouth: 1.25, smile: 0 });
    // It ends in the mouth, small.
    expect(Math.hypot((table.plates[0]?.x ?? 0) - MOUTH.x, (table.plates[0]?.y ?? 0) - MOUTH.y)).toBeLessThan(130);
    expect(table.plates[0]?.scale).toBeLessThan(.5);
    table.pass(70);
    expect([table.left, meal.pose?.mouth, meal.pose?.sq]).toEqual([0, 0, .24]);
    table.pass(170);
    expect(meal.pose?.heat).toBe(1.7);
    table.pass(360);
    expect([meal.pose, meal.over, rig.gesture]).toEqual([null, true, null]);
  });

  it("follows a mouth that moves", () => {
    table.serve();
    table.meal.snap(1, .4);
    for (let x = 300; x < 700; x += 20) table.meal.step(FRAME, { ...EMBER, x });
    expect(table.plates[0]?.x).toBeGreaterThan(400);
    table.pass(200, { ...EMBER, x: 700 });
    expect(table.left).toBe(0);
  });

  it("takes three at most, and what waits hovers higher", () => {
    expect([table.serve(), table.serve(), table.serve(), table.serve()]).toEqual([true, true, true, false]);
    table.pass(400);
    for (const [i, p] of table.plates.entries()) expect(Math.abs(520 - p.y - 46 - 28 * i)).toBeLessThan(3);
    // The one in its mouth counts, until it is swallowed.
    table.meal.sit();
    expect(table.serve()).toBe(false);
    table.pass(1000);
    expect(table.serve()).toBe(true);
  });

  it("leaves nothing behind when it is cut off, at any moment", () => {
    for (const ms of [0, 100, 350, 450, 700]) for (const now of [true, false]) {
      table = new Table();
      table.serve();
      table.serve();
      table.meal.sit();
      table.pass(ms);
      table.meal.clear(now);
      expect([table.meal.waiting, table.meal.eating, table.meal.pose]).toEqual([false, false, null]);
      if (!now) table.pass(200, null);
      expect([table.left, table.meal.over]).toEqual([0, true]);
      expect(table.plates.every((p) => p.cleared === 1)).toBe(true);
    }
  });

  it("is without a morsel when there is nothing to put it on", () => {
    expect(table.meal.serve(() => null)).toBe(false);
    table.meal.sit();
    expect([table.meal.eating, table.meal.over]).toEqual([false, true]);
  });
});
