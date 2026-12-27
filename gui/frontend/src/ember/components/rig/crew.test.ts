import { describe, expect, it } from "vitest";
import { placeAt, type BoardSparks, type SparkNews } from "@/ember/lib/emberSparks";
import { SparkCrew } from "./crew";
import type { Cue, GestureName } from "./gestures";
import { lerp, smooth } from "./pose";
import { EmberRig } from "./rig";

const FRAME = 1 / 60;
const PLACES = [0, 1, 2, 3, 4, 5];

const board = (ids: string, over: Partial<BoardSparks> = {}): BoardSparks =>
  ({ threads: ids.split("").map((c) => ({ id: c.toLowerCase(), name: c, doing: "Working", asks: c !== c.toLowerCase() })), unnamed: 0, unnamedAsks: 0, ...over });
const news = (over: Partial<SparkNews> = {}): SparkNews =>
  ({ started: [], ended: [], asked: [], startedUnnamed: 0, endedUnnamed: 0, ...over });
const glad = (...ids: string[]) => ids.map((id) => ({ id, glad: true }));

/** A crew with an Ember that has time, unless `busy`. A capital in `ids` is a thread that asks. */
function crewOf(ids: string, { places = PLACES, count, busy = () => false }: { places?: number[]; count?: () => { x: number; y: number } | null; busy?: () => boolean } = {}) {
  const rig = new EmberRig({ status: "working", random: () => .5 });
  const crew = new SparkCrew(() => .5);
  const played: [GestureName, Partial<Cue>][] = [];
  crew.ground({ ember: 56, places, count });
  crew.show(board(ids));
  crew.join({
    rig,
    play: (gesture, cue) => {
      if (busy()) return false;
      played.push([gesture, cue]);
      rig.play(gesture, cue);
      return true;
    },
  });
  const run = (seconds: number, each: () => void = () => undefined) => {
    for (let t = 0; t < seconds; t += FRAME) {
      crew.step(FRAME);
      rig.step(FRAME);
      each();
    }
  };
  const spark = (id: string) => crew.snapshot().sparks.find((s) => s.id === id);
  const seats = () => Object.fromEntries(crew.snapshot().seated.map((s) => [s.id, s.x]));
  return { crew, rig, played, run, spark, seats };
}
const x = (place: number) => placeAt(place, 56);

describe("a crew of sparks", () => {
  it("is there from the first snapshot, growing in without a spit", () => {
    const { crew, played, run, spark, seats } = crewOf("abc");
    expect(seats()).toEqual({ a: x(0), b: x(1), c: x(2) });
    expect(spark("a")?.pose.grow).toBe(0);
    run(1);
    expect(spark("a")?.pose.grow).toBeCloseTo(1, 1);
    expect(spark("b")?.x).toBe(x(1));
    crew.show(board("abcd"));
    run(1);
    expect(played).toEqual([]);
    expect(spark("d")?.pose.grow).toBeCloseTo(1, 1);
  });

  it("is spat out one after another, each to its own side and place", () => {
    const { crew, played, run, spark } = crewOf("");
    crew.show(board("abc"), news({ started: ["a", "b", "c"] }));
    expect(played).toEqual([["send", { side: 1, count: 1 }]]);
    expect(crew.snapshot().sparks).toHaveLength(0);
    const born: Record<string, number> = {};
    let at = 0;
    let highest = 0;
    run(1.6, () => {
      at += FRAME;
      for (const s of crew.snapshot().sparks) {
        born[s.id] ??= at;
        highest = Math.min(highest, s.y);
      }
    });
    expect(played.map(([, cue]) => cue.side)).toEqual([1, -1, 1]);
    expect(born.a).toBeCloseTo(.3, 1);
    expect(born.c).toBeLessThan(1);
    expect((born.b ?? 0) - (born.a ?? 0)).toBeGreaterThan(.2);
    expect(highest).toBeLessThan(-25);
    for (const [i, id] of ["a", "b", "c"].entries()) expect(spark(id)).toMatchObject({ x: x(i), y: 0, up: 0 });
  });

  it("grows in while Ember has no time to spit", () => {
    const { crew, played, run, spark } = crewOf("", { busy: () => true });
    crew.show(board("a"), news({ started: ["a"] }));
    run(.5);
    expect(played).toEqual([]);
    expect(spark("a")).toMatchObject({ x: x(0), y: 0 });
  });

  it("never shows one that was over before its turn", () => {
    const { crew, run } = crewOf("");
    crew.show(board("ab"), news({ started: ["a", "b"] }));
    crew.show(board("a"), news({ ended: glad("b") }));
    const seen = new Set<string>();
    run(2, () => { for (const s of crew.snapshot().sparks) if (s.pose.grow > .1 && s.x < 0) seen.add(s.id); });
    expect(seen).toEqual(new Set());
    expect(crew.snapshot().sparks.map((s) => s.id)).toEqual(["a"]);
  });

  it("runs home glad, and its place goes to the next one while the others stay", () => {
    const { crew, rig, played, run, spark, seats } = crewOf("abc");
    run(1);
    const a = spark("a");
    crew.show(board("bc"), news({ ended: glad("a") }));
    expect(played).toEqual([["return", { side: 1, glad: true }]]);
    expect(crew.snapshot().seated.map((s) => s.id)).toEqual(["b", "c"]);
    run(.1);
    expect(a?.want.glad).toBe(1);
    expect(a?.up).toBeGreaterThan(0);
    run(.45);
    expect(a?.x).toBeLessThan(x(0));
    let heat = 0;
    run(.6, () => { heat = Math.max(heat, rig.heat); });
    expect(heat).toBeGreaterThan(1.3);
    expect(rig.motes.some((m) => m?.shape === "star")).toBe(true);
    expect(crew.snapshot().sparks.map((s) => s.id)).toEqual(["b", "c"]);
    crew.show(board("dbc"), news({ started: ["d"] }));
    expect(seats()).toEqual({ d: x(0), b: x(1), c: x(2) });
  });

  it("comes home without a hop or a flare when its thread failed", () => {
    const { crew, rig, played, run, spark } = crewOf("a");
    run(1);
    const a = spark("a");
    crew.show(board(""), news({ ended: [{ id: "a", glad: false }] }));
    let up = 0;
    run(1.2, () => { up = Math.max(up, a?.up ?? 0); });
    expect(played).toEqual([["return", { side: 1, glad: false }]]);
    expect(up).toBe(0);
    expect(a?.want.glad).toBe(0);
    expect(rig.motes.some((m) => m?.shape === "star")).toBe(false);
    expect(crew.snapshot().sparks).toEqual([]);
  });

  it("hops as it starts to need you, then holds the mark and comes to rest", () => {
    const { crew, rig, run, spark } = crewOf("a");
    run(1);
    expect(crew.resting).toBe(false);
    crew.show(board("A"), news({ asked: ["a"] }));
    rig.become("attention");
    let hops = 0;
    let before = 0;
    run(4, () => {
      const up = spark("a")?.up ?? 0;
      if (up > 0 && before === 0) hops++;
      before = up;
    });
    expect(hops).toBe(3);
    expect(spark("a")?.pose.call).toBeCloseTo(1, 1);
    expect(crew.resting).toBe(true);
    // Ember leaves the mark to it, and looks.
    expect(rig.pose.call).toBeCloseTo(0, 1);
    expect(rig.pose.lx).toBeGreaterThan(1);
    crew.show(board("a"), news());
    run(1);
    expect(spark("a")?.pose.call).toBeCloseTo(0, 1);
  });

  it.each([
    ["Ember has something of its own to ask", board("A"), true],
    ["one that asks has no name", board("A", { unnamed: 1, unnamedAsks: 1 }), false],
    ["one that asks has no place", board("ABCDEFG"), false],
  ])("leaves Ember its mark when %s", (_when, now, own) => {
    const { crew, rig, run } = crewOf("");
    rig.become("attention");
    crew.calls(own);
    crew.show(now);
    run(2);
    expect(rig.pose.call).toBeCloseTo(1, 1);
    expect(rig.pose.lx).toBeGreaterThan(1);
  });

  it("counts those without a name or a place, and spits theirs out to the number", () => {
    const { crew, run } = crewOf("ab", { places: [0, 1, 2] });
    expect(crew.snapshot().more).toBeNull();
    crew.show(board("abcd", { unnamed: 2 }), news({ started: ["c", "d"] }));
    expect(crew.snapshot().more).toMatchObject({ x: x(2), count: 4, named: [{ id: "c" }, { id: "d" }] });
    let furthest = 0;
    run(2, () => { for (const s of crew.snapshot().sparks) furthest = Math.max(furthest, s.x); });
    expect(furthest).toBeCloseTo(x(2), 0);
    expect(crew.snapshot().sparks).toHaveLength(2);
  });

  it("without places flies to the number on screen and home from it, or is just spat out", () => {
    const row = crewOf("a", { places: [], count: () => ({ x: 90, y: -10 }) });
    const rail = crewOf("a", { places: [], count: () => null });
    for (const { crew, run } of [row, rail]) {
      crew.show(board("ab"), news({ started: ["b"] }));
      let last = { x: 0, y: 0 };
      run(1, () => { for (const s of crew.snapshot().sparks) last = { x: s.x, y: s.y }; });
      expect(last).toEqual(crew === row.crew ? { x: 90, y: -10 } : { x: expect.closeTo(61.6, 1) as number, y: 0 });
      expect(crew.snapshot()).toMatchObject({ sparks: [], seated: [], more: null });
      expect(crew.resting).toBe(true);
      crew.show(board("a"), news({ ended: glad("b") }));
      expect(crew.snapshot().sparks).toHaveLength(crew === row.crew ? 1 : 0);
      run(1);
      expect(crew.snapshot().sparks).toEqual([]);
    }
    expect(rail.played.map(([gesture]) => gesture)).toEqual(["send", "return"]);
  });

  it("holds the celebration back until the last one is home", () => {
    const { crew, run } = crewOf("ab");
    run(1);
    let home = -1;
    let at = 0;
    crew.whenHome(() => { home = at; });
    crew.show(board(""), news({ ended: glad("a", "b") }));
    run(3, () => { at += FRAME; });
    expect(home).toBeGreaterThan(1);
    expect(home).toBeLessThan(2);
    // With no one on the way it does not wait.
    let now = false;
    crew.whenHome(() => { now = true; });
    run(FRAME);
    expect(now).toBe(true);
  });

  it("drops what was under way when the board starts over", () => {
    const { crew, run } = crewOf("ab");
    run(1);
    crew.show(board("bc"), news({ ended: glad("a"), started: ["c"] }));
    run(.1);
    crew.show(board("d"));
    run(1);
    expect(crew.snapshot().sparks.map((s) => s.id)).toEqual(["d"]);
  });

  it("moves with the room it gets, and keeps its places while they fit", () => {
    const { crew, run, seats, spark } = crewOf("abcd");
    run(1);
    crew.ground({ ember: 44, places: [0, 1, 2] });
    expect(seats()).toEqual({ a: placeAt(0, 44), b: placeAt(1, 44) });
    expect(crew.snapshot().more).toMatchObject({ count: 2 });
    expect(spark("a")).toMatchObject({ x: placeAt(0, 44) });
    run(1);
    expect(spark("a")).toMatchObject({ x: placeAt(0, 44), size: 15 });
    crew.ground({ ember: 44, places: [] });
    run(1);
    expect(crew.snapshot()).toEqual({ sparks: [], seated: [], more: null });
  });
});

describe("the sparks of an Ember that leaps", () => {
  /** Fly the crew as place/ember.ts does, `run` of it at a time, and hold every spark to a small step on the screen. */
  function flight(crewed: ReturnType<typeof crewOf>, from: { x: number; y: number; w: number }) {
    let feet = from;
    const seen = new Map<number, { x: number; y: number }>();
    const steps: number[] = [];
    const look = () => {
      const now = new Set<number>();
      for (const s of crewed.crew.snapshot().sparks) {
        const at = { x: feet.x + s.x, y: feet.y + s.y };
        const was = seen.get(s.key);
        if (was) steps.push(Math.hypot(at.x - was.x, at.y - was.y));
        seen.set(s.key, at);
        now.add(s.key);
      }
      return now;
    };
    crewed.crew.carry(from, from.w);
    look();
    crewed.crew.lift();
    look();
    return {
      steps, look,
      /** Off the ground at speed, as a real flight (place/flight.ts). */
      to(next: typeof from, seconds: number) {
        const start = feet;
        for (let t = FRAME; t <= seconds + 1e-6; t += FRAME) {
          const u = lerp(t / seconds, smooth(t / seconds), .65);
          feet = { x: start.x + (next.x - start.x) * u, y: start.y + (next.y - start.y) * u, w: start.w + (next.w - start.w) * u };
          crewed.crew.carry(feet, feet.w);
          crewed.crew.step(FRAME);
          look();
        }
      },
      stand(seconds: number) { crewed.run(seconds, look); },
    };
  }
  const ROW = { x: 26, y: 100, w: 32 };
  const HEAD = { x: 750, y: 70, w: 56 };
  const at = { x: 180, y: -12 };
  /** Ember does 32 pixels in its fastest frame. */
  const FAST = 40;

  it("come out of the number, follow it one behind the other and hop to their places", () => {
    const crewed = crewOf("abC", { places: [], count: () => at });
    const { crew, spark, seats } = crewed;
    expect(crew.snapshot().sparks).toEqual([]);
    const way = flight(crewed, ROW);
    expect(crew.snapshot().sparks.map((s) => [s.x, s.y])).toEqual([[180, -12], [180, -12], [180, -12]]);
    way.to(HEAD, .54);
    // In the air there is nothing to click.
    expect(crew.snapshot()).toMatchObject({ seated: [], more: null });
    const behind = ["a", "b", "c"].map((id) => spark(id)?.x ?? 0);
    expect(behind[0]).toBeLessThan(-20);
    expect(behind[1]).toBeLessThan(behind[0] ?? 0);
    expect(behind[2]).toBeLessThan(behind[1] ?? 0);
    const flew = crew.snapshot().sparks;
    crew.ground({ ember: 56, places: PLACES });
    way.stand(1);
    expect(crew.snapshot().sparks).toEqual(flew);
    expect(seats()).toEqual({ a: x(0), b: x(1), c: x(2) });
    for (const id of ["a", "b", "c"]) expect(spark(id)).toMatchObject({ y: 0, size: 19 });
    expect(Math.max(...way.steps)).toBeLessThan(FAST);
  });

  it("leave their places with it, and go into the number where it lands", () => {
    const crewed = crewOf("ab");
    crewed.run(1);
    const { crew } = crewed;
    const flew = crew.snapshot().sparks;
    const way = flight(crewed, HEAD);
    way.to(ROW, .48);
    expect(crew.snapshot().sparks).toEqual(flew);
    crew.ground({ ember: 32, places: [], count: () => at });
    way.stand(.28);
    expect(crew.snapshot().sparks).toHaveLength(2);
    way.stand(1);
    expect(crew.snapshot().sparks).toEqual([]);
    expect(crew.resting).toBe(true);
    expect(Math.max(...way.steps)).toBeLessThan(FAST);
  });

  it("come out right when threads start, ask and finish on the way", () => {
    for (const home of [true, false]) {
      const crewed = crewOf("ab", home ? {} : { places: [], count: () => at, busy: () => true });
      crewed.run(1);
      const { crew, run, spark } = crewed;
      const way = flight(crewed, home ? HEAD : ROW);
      way.to(home ? { ...ROW, x: 400 } : { ...HEAD, x: 400 }, .25);
      crew.show(board("bCd"), news({ started: ["c", "d"], ended: glad("a"), asked: ["c"] }));
      way.to(home ? ROW : HEAD, .25);
      crew.ground(home ? { ember: 32, places: [], count: () => at } : { ember: 56, places: PLACES });
      run(2);
      expect(crew.snapshot().sparks.map((s) => s.id).sort()).toEqual(home ? [] : ["b", "c", "d"]);
      expect(crew.snapshot().seated).toHaveLength(home ? 0 : 3);
      if (!home) expect(spark("c")).toMatchObject({ y: 0, up: 0, asks: true });
    }
  });

  it("turn round with it, and are never two of the same thread", () => {
    const crewed = crewOf("ab", { places: [], count: () => at });
    const way = flight(crewed, ROW);
    way.to({ ...HEAD, x: 300 }, .2);
    way.to(ROW, .2);
    crewed.crew.ground({ ember: 32, places: [], count: () => at });
    way.stand(.1);
    // Off again while they are still going into the number.
    crewed.crew.carry(ROW, 32);
    crewed.crew.lift();
    way.to(HEAD, .54);
    expect(crewed.crew.snapshot().sparks.map((s) => s.id)).toEqual(["a", "b"]);
    expect(Math.max(...way.steps)).toBeLessThan(FAST);
  });

  it("are over with an Ember that is gone, and nothing waits for them", () => {
    const { crew, played, run } = crewOf("ab");
    run(1);
    crew.show(board("b"), news({ ended: glad("a") }));
    let done = 0;
    crew.whenHome(() => { done++; });
    crew.away();
    expect(done).toBe(1);
    crew.show(board("bc"), news({ started: ["c"] }));
    crew.whenHome(() => { done++; });
    expect(done).toBe(2);
    crew.ground({ ember: 56, places: PLACES });
    run(1);
    expect(played).toHaveLength(1);
    expect(crew.snapshot().sparks.map((s) => s.id)).toEqual(["b", "c"]);
  });
});

describe("sparks whose Ember is at the composer for a moment", () => {
  /** Ember's feet in the header, and where it is at the composer. */
  const HEAD = { x: 700, y: 120 };
  const DOWN = { x: 1000, y: 600 };
  /** Four in the header, one of them asking, and Ember gone from under them. */
  function apart(engaged = true) {
    const crewed = crewOf("abCd");
    crewed.run(1);
    crewed.crew.carry(HEAD, 56);
    crewed.crew.part(engaged);
    return crewed;
  }
  const four = { a: x(0), b: x(1), c: x(2), d: x(3) };

  it("stay in their places with their buttons, wherever it goes", () => {
    const { crew, run, seats, spark } = apart();
    crew.carry(DOWN, 50);
    run(3);
    expect(seats()).toEqual(four);
    expect(spark("a")).toMatchObject({ x: x(0), y: 0 });
  });

  it("grow in and run to the coals without its mouth or its flare", () => {
    const { crew, rig, played, run, seats } = apart();
    crew.show(board("bCde"), news({ started: ["e"], ended: glad("a") }));
    const heat = rig.pose.heat;
    let hottest = heat;
    run(2, () => { hottest = Math.max(hottest, rig.pose.heat); });
    expect(played).toEqual([]);
    expect(hottest - heat).toBeLessThan(.15);
    expect(crew.snapshot().sparks.map((s) => s.id).sort()).toEqual(["b", "c", "d", "e"]);
    // The new one has the place of the one that left, and the others didn't move.
    expect(seats()).toEqual({ b: x(1), c: x(2), d: x(3), e: x(0) });
  });

  it("are all out at once if it leaves before it has spat them out, and it spits again when it is back", () => {
    const { crew, played, run, spark } = crewOf("a");
    run(1);
    crew.show(board("abc"), news({ started: ["b", "c"] }));
    run(.1);
    crew.carry(HEAD, 56);
    crew.part(true);
    run(1);
    expect(played).toHaveLength(1);
    expect([spark("b"), spark("c")].map((s) => s?.pose.grow.toFixed(1))).toEqual(["1.0", "1.0"]);
    crew.meet();
    crew.show(board("abcd"), news({ started: ["d"] }));
    run(1);
    expect(played).toHaveLength(2);
  });

  it("keep a celebration back until it has time for one", () => {
    const { crew, run } = apart();
    let danced = 0;
    crew.whenHome(() => { danced++; });
    run(1);
    expect(danced).toBe(0);
    crew.part(false);
    run(.1);
    expect(danced).toBe(1);
  });

  it("set off from the header when it flies away from the composer, not from where it is", () => {
    const { crew, spark } = apart();
    crew.carry(DOWN, 50);
    crew.lift();
    // From its feet, which are down there now.
    expect(spark("a")).toMatchObject({ x: x(0) + HEAD.x - DOWN.x, y: HEAD.y - DOWN.y });
    crew.away();
    crew.ground({ ember: 56, places: PLACES });
    crew.show(board("ab"), news({ started: ["b"] }));
    expect(crew.snapshot().sparks.map((s) => s.id)).toContain("a");
  });
});
