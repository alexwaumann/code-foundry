import { beforeEach, describe, expect, it } from "vitest";
import { EmberRig } from "../rig/rig";
import type { Spot } from "./flight";
import type { Now, Place, PlaceName } from "./places";
import { Roamer, type Whereabouts } from "./roamer";

const SPOTS: Record<PlaceName, Spot> = {
  row: { x: 36, y: 200, w: 32 },
  rail: { x: 20, y: 180, w: 18 },
  header: { x: 700, y: 120, w: 56 },
  perch: { x: 700, y: 560, w: 76 },
};
const FRAME = 1 / 60;

/** A window with the stores, the page and the frames in the test's hand. */
class Page {
  now: Now = { on: true, chat: false };
  visible = true;
  hidden = new Set<PlaceName>();
  where: Whereabouts = { here: null, air: false, near: null, inChat: false };
  /** Every spot it was drawn at in the air. */
  path: Spot[] = [];
  flights = 0;
  readonly rig = new EmberRig({ random: () => .5 });
  private frame: ((dt: number) => void) | null = null;
  private readonly places = new Map<string, Place>();
  readonly spots = structuredClone(SPOTS);
  readonly ember = new Roamer({
    rig: this.rig,
    now: () => this.now,
    spot: ({ name }) => this.hidden.has(name) ? null : this.spots[name],
    draw: (spot) => { this.path.push(spot); },
    trail: () => false,
    show: (where) => {
      if (where.air && !this.where.air) this.flights++;
      this.where = where;
    },
    run: (step) => {
      this.frame = step;
      return () => { this.frame = null; };
    },
    visible: () => this.visible,
  });
  enter(name: PlaceName, id: string = name) {
    const place: Place = { id, name, el: {} as HTMLElement, focused: false };
    this.places.set(id, place);
    this.ember.enter(place);
  }
  leave(id: string) { this.ember.leave(id); }
  select(chat: boolean) {
    this.now = { ...this.now, chat };
    this.ember.settle();
  }
  pass(ms: number) {
    for (let t = 0; t < ms / 1000; t += FRAME) {
      this.frame?.(FRAME);
      this.rig.step(FRAME);
    }
  }
  /** Opened as the app does: the selection first, then the pane. */
  openChat() {
    this.select(true);
    this.enter("header");
  }
  openThread() {
    this.select(false);
    this.leave("header");
  }
  get at() { return this.where.air ? "air" : this.where.here; }
  get running() { return this.frame !== null; }
}

let page: Page;
beforeEach(() => {
  page = new Page();
  page.enter("row");
  page.pass(500);
});
/** The longest step between two frames of a path. */
const jump = (path: Spot[]) => Math.max(...path.slice(1).map((s, i) => Math.hypot(s.x - (path[i]?.x ?? 0), s.y - (path[i]?.y ?? 0))));

describe("the one Ember", () => {
  it("crouches, leaps into the header and rests there; then hops home at once", () => {
    expect([page.at, page.running]).toEqual(["row", false]);
    page.openChat();
    page.pass(120);
    expect(page.at).toBe("row");
    expect(page.rig.pose.sq).toBeGreaterThan(.15);
    expect(page.rig.pose.lx).toBeGreaterThan(.8);
    page.pass(60);
    expect(page.at).toBe("air");
    page.pass(270);
    expect(Math.abs(page.rig.lag)).toBeGreaterThan(4);
    page.pass(300);
    expect([page.at, page.running, page.flights]).toEqual(["header", false, 1]);
    expect(page.path.at(0)).toEqual(SPOTS.row);
    expect(page.path.at(-1)).toEqual(SPOTS.header);
    expect(page.rig.busy).toBe(false);

    page.path = [];
    page.openThread();
    // In the same breath: the header it stood in is gone.
    expect(page.at).toBe("air");
    page.pass(500);
    expect(page.at).toBe("row");
    expect(page.path.at(0)).toEqual(SPOTS.header);
    expect(page.path.at(-1)).toEqual(SPOTS.row);
  });

  it("turns round in the air from where it is, with no jump and no corner", () => {
    page.openChat();
    page.pass(420);
    const before = page.path.length;
    page.openThread();
    page.pass(700);
    expect(page.at).toBe("row");
    expect(jump(page.path)).toBeLessThan(40);
    const speeds = page.path.slice(1).map((s, i) => s.x - (page.path[i]?.x ?? 0));
    const around = speeds.slice(before - 3, before + 3);
    // It still goes on for a moment, slower every frame.
    expect(around.every((v, i) => !i || Math.abs(v - (around[i - 1] ?? 0)) < 9)).toBe(true);
    expect(Math.max(...speeds.slice(before, before + 2))).toBeGreaterThan(0);
    expect(page.flights).toBe(1);
  });

  it("heads for the latest place only, however quickly the threads go by", () => {
    for (let i = 0; i < 6; i++) {
      page.openChat();
      page.pass(50);
      page.openThread();
      page.pass(50);
    }
    // Never past the crouch, so it never left.
    expect([page.at, page.flights]).toEqual(["row", 0]);
    page.pass(400);
    expect([page.at, page.running]).toEqual(["row", false]);
    expect(Math.abs(page.rig.pose.sq)).toBeLessThan(.1);
  });

  it("waits in the crouch for a header, then for the next one standing up", () => {
    page.select(true);
    page.pass(600);
    expect(page.at).toBe("row");
    expect(page.rig.pose.sq).toBeCloseTo(.3, 1);
    page.pass(900);
    // It never came. Ember gets up, in the row, and nothing runs for it.
    expect([page.at, page.running, page.rig.busy]).toEqual(["row", false, false]);
    page.enter("header");
    page.pass(900);
    expect([page.at, page.flights]).toEqual(["header", 1]);
  });

  it("follows a target that moves, and one that is drawn anew under it", () => {
    page.openChat();
    page.pass(400);
    page.spots.header = { x: 640, y: 90, w: 34 };
    page.leave("header");
    expect(page.at).toBe("air");
    page.enter("header", "header 2");
    page.pass(600);
    expect(page.at).toBe("header 2");
    expect(page.path.at(-1)).toEqual(page.spots.header);
    expect([page.flights, jump(page.path) < 45]).toEqual([1, true]);
    // At rest the same goes without a word.
    page.leave("header 2");
    page.enter("header", "header 3");
    expect([page.at, page.flights]).toEqual(["header 3", 1]);
  });

  it("changes the row for the rail with a grow-in, and heads for the rail from the air", () => {
    page.leave("row");
    expect(page.at).toBeNull();
    page.enter("rail");
    expect([page.at, page.rig.pose.show]).toEqual(["rail", 0]);
    page.pass(400);
    expect(page.rig.pose.show).toBeCloseTo(1, 1);
    page.openChat();
    page.pass(900);
    page.openThread();
    page.pass(150);
    page.leave("rail");
    page.enter("row");
    expect(page.at).toBe("air");
    page.pass(600);
    expect([page.at, page.path.at(-1)]).toEqual(["row", SPOTS.row]);
  });

  it("is not lost when its target goes from under it", () => {
    page.openChat();
    page.pass(900);
    page.openThread();
    page.pass(150);
    page.leave("row");
    page.pass(1700);
    expect([page.at, page.running]).toEqual([null, false]);
    page.enter("row", "row 2");
    expect([page.at, page.rig.pose.show]).toEqual(["row 2", 0]);
  });

  it("grows in where it can't fly: a place out of sight, or a hidden window", () => {
    page.hidden.add("header");
    page.openChat();
    page.pass(200);
    expect([page.at, page.flights]).toEqual(["header", 0]);
    page.visible = false;
    page.openThread();
    expect([page.at, page.flights]).toEqual(["row", 0]);
    page.visible = true;
    page.hidden.clear();
    page.openChat();
    page.pass(300);
    expect(page.at).toBe("air");
    page.visible = false;
    page.ember.hide();
    expect(page.at).toBe("header");
  });

  it("goes from the perch to the header with a dip, 575 ms in all, and comes up new after a reset", () => {
    page.select(true);
    page.enter("perch");
    page.pass(900);
    expect(page.at).toBe("perch");
    page.path = [];
    page.leave("perch");
    page.enter("header");
    expect(page.at).toBe("air");
    page.pass(70);
    expect(page.path).toEqual([SPOTS.perch]);
    page.pass(440);
    expect(page.at).toBe("air");
    page.pass(100);
    expect(page.at).toBe("header");
    // Up, with a bulge to the side.
    expect(Math.max(...page.path.map((s) => s.x))).toBeGreaterThan(720);
    page.leave("header");
    expect(page.at).toBeNull();
    page.enter("perch", "perch 2");
    expect([page.at, page.rig.pose.show, page.flights]).toEqual(["perch 2", 0, 2]);
  });

  it("starts in the chat when that is what the window opens with, never in the row first", () => {
    page = new Page();
    page.now = { on: true, chat: true };
    page.enter("row");
    page.pass(300);
    expect(page.at).toBeNull();
    page.enter("header");
    expect([page.at, page.flights]).toEqual(["header", 0]);
    // Without a header it doesn't wait for ever.
    page = new Page();
    page.now = { on: true, chat: true };
    page.enter("row");
    page.pass(1300);
    expect(page.at).toBe("row");
  });

  it("moves to the pane that has the focus, and stays for its board", () => {
    page.openChat();
    page.pass(900);
    page.enter("header", "header b");
    expect(page.at).toBe("header");
    page.ember.focus("header b", true);
    page.pass(700);
    expect(page.at).toBe("header b");
    page.ember.focus("header b", false);
    expect(page.at).toBe("header b");
  });

  it("goes out when Ember is turned off, wherever it was, and comes back on", () => {
    page.openChat();
    page.pass(300);
    page.now = { on: false, chat: false };
    page.leave("header");
    page.leave("row");
    expect([page.at, page.rig.busy]).toEqual([null, false]);
    page.pass(1300);
    expect(page.running).toBe(false);
    page.now = { on: true, chat: false };
    page.enter("row");
    expect([page.at, page.rig.pose.show]).toEqual(["row", 0]);
  });

  it("takes a change of status along, and no gesture but a celebration", () => {
    page.rig.play("typing");
    page.openChat();
    expect(page.rig.gesture).toBeNull();
    page.pass(300);
    page.rig.become("attention");
    page.pass(700);
    expect([page.at, page.rig.status]).toEqual(["header", "attention"]);
    page.pass(500);
    expect(page.rig.pose.call).toBeCloseTo(1, 1);
    page.rig.play("twirl");
    page.openThread();
    expect(page.rig.gesture).toBe("twirl");
  });
});
