import { afterEach, describe, expect, it, vi } from "vitest";
import { GESTURES, type GestureName } from "./gestures";
import { CHANNELS, REST, type Channel, type Pose } from "./pose";
import { EmberRig } from "./rig";
import { STATUSES, type RigStatus } from "./statuses";

const FRAME = .016;
const statuses = Object.keys(STATUSES) as RigStatus[];
const gestures = Object.keys(GESTURES) as GestureName[];

/** The same run every time, and not the same number every time. */
function seeded(seed = 7) {
  let s = seed;
  return () => (s = (s * 16807) % 2147483647) / 2147483647;
}
const live = (status: RigStatus = "idle") => new EmberRig({ status, random: seeded() });
function run(rig: EmberRig, seconds: number, each?: () => void) {
  for (let t = 0; t < seconds; t += FRAME) {
    rig.step(FRAME);
    each?.();
  }
}

/**
 * The most a value may move in one 16 ms frame: a fifth or so of the way it can go at
 * all. A cut, a value set where it should have been sprung, moves it the whole way.
 */
const STEP: Partial<Record<Channel, number>> = {
  rot: 3.5, sq: .1, h: 6, x: 1, lx: .3, ly: .3, wide: .05, heat: .12, speed: .2, spin: .1,
  leftX: 5, leftY: 9, leftTurn: 14, rightX: 5, rightY: 9, rightTurn: 14, helperX: 6, helperY: 5, helperTurn: 5,
};
const step = (channel: Channel) => STEP[channel] ?? .25;

function watchSteps(rig: EmberRig) {
  let before: Pose = { ...rig.pose };
  let speed: Pose = { ...rig.speed };
  let lag = rig.lag;
  const jumps: string[] = [];
  return {
    jumps,
    check: () => {
      for (const k of CHANNELS) {
        const by = Math.abs(rig.pose[k] - before[k]);
        // Nor may it get further than its spring was going, which a small cut would.
        const reach = Math.max(Math.abs(speed[k]), Math.abs(rig.speed[k])) * FRAME * 1.5 + .02 * step(k);
        if (by > step(k) || by > reach) jumps.push(`${k} by ${by.toFixed(2)} at ${rig.clock.toFixed(2)}s`);
      }
      if (Math.abs(rig.lag - lag) > 2) jumps.push("lag");
      before = { ...rig.pose };
      speed = { ...rig.speed };
      lag = rig.lag;
    },
  };
}

describe("a change of status", () => {
  it.each(statuses.flatMap((from) => statuses.filter((to) => to !== from).map((to) => [from, to] as const)))("%s to %s has no cut", (from, to) => {
    // At several moments of the status it leaves, which breathes and strikes as it goes.
    for (const after of [.05, .4, 1.13, 2]) {
      const rig = live(from);
      run(rig, after);
      const steps = watchSteps(rig);
      rig.become(to);
      steps.check();
      run(rig, 1.5, steps.check);
      expect(steps.jumps).toEqual([]);
    }
  });

  it.each(gestures)("in the middle of %s has no cut, whether the gesture stays or goes", (name) => {
    for (const stays of [true, false]) {
      for (const after of [.1, .3, .7, 1.3]) {
        const rig = live("working");
        run(rig, 1);
        rig.play(name);
        run(rig, after);
        // Props are put in their place before they show, not while they do.
        const steps = watchSteps(rig);
        rig.become("attention");
        if (!stays) rig.cancel();
        steps.check();
        run(rig, stays ? .2 : 1.5, steps.check);
        expect(steps.jumps).toEqual([]);
      }
    }
  });

  it("happens behind shut eyes", () => {
    const rig = live("working");
    run(rig, 1);
    rig.become("attention");
    let lids = 1;
    while (rig.pose.call < .05) {
      rig.step(FRAME);
      lids = rig.pose.lidL;
    }
    expect(lids).toBeLessThan(.3);
  });

  it("settles on the last of many quick ones", () => {
    const rig = live("idle");
    for (let i = 0; i < 40; i++) {
      rig.become(statuses[i % 4] ?? "idle");
      run(rig, i % 3 ? .03 : .15);
    }
    rig.become("working");
    rig.become("attention");
    rig.become("working");
    run(rig, 2);
    expect(rig.status).toBe("working");
    expect(rig.pose.prompt).toBeCloseTo(1, 1);
    expect(rig.pose.call).toBeCloseTo(0, 1);
    expect(rig.pose.dots).toBeCloseTo(0, 1);
  });

  it("changed back before the lids shut just blinks", () => {
    const rig = live("idle");
    rig.become("attention");
    run(rig, .05);
    rig.become("idle");
    let call = 0;
    run(rig, 1, () => { call = Math.max(call, rig.pose.call); });
    expect(call).toBe(0);
  });

  it("hops twice for attention, then holds the leaning pose with the mark up", () => {
    const rig = live("working");
    run(rig, 1);
    rig.become("attention");
    const rises: number[] = [];
    let rising = false;
    run(rig, 1.2, () => {
      if (rig.speed.h > 30 && !rising) rises.push(rig.clock);
      rising = rig.speed.h > 15;
    });
    expect(rises).toHaveLength(2);
    let fastest = 0;
    run(rig, 20, () => {
      fastest = Math.max(fastest, Math.abs(rig.speed.h));
      expect(rig.pose.call).toBeGreaterThan(.95);
      expect(rig.pose.rot).toBeLessThan(-3);
    });
    // Only breathing is left.
    expect(fastest).toBeLessThan(3);
  });
});

describe("gestures", () => {
  it.each(gestures)("%s ends by itself and lets go of everything it set", (name) => {
    const rig = live("idle");
    rig.play(name);
    expect(rig.gesture).toBe(name);
    let took = 0;
    while (rig.gesture && took < 10) {
      rig.step(FRAME);
      took += FRAME;
    }
    expect(took).toBeLessThan(4);
    run(rig, 2);
    for (const k of ["smile", "prompt", "dizzy", "squint", "mouth", "left", "right", "desk", "helper", "warm", "follow", "drain"] as const) {
      expect(rig.pose[k], k).toBeCloseTo(REST[k], 1);
    }
    expect(Math.cos(rig.pose.spin * Math.PI * 2)).toBeCloseTo(1, 1);
    expect(rig.motes.filter((m) => m?.shape !== "fleck").every((m) => m === null)).toBe(true);
  });

  it("does not depend on how long the frames are", () => {
    const smoothly = live();
    const slowly = live();
    for (const rig of [smoothly, slowly]) rig.play("stretch");
    for (let i = 0; i < 100; i++) smoothly.step(.01);
    for (let i = 0; i < 25; i++) slowly.step(.04);
    expect(slowly.pose.leftY).toBeCloseTo(smoothly.pose.leftY, 0);
    expect(slowly.pose.sq).toBeCloseTo(smoothly.pose.sq, 1);
  });

  it("turns to the side it is told", () => {
    const [left, right] = ([-1, 1] as const).map((side) => {
      const rig = live();
      rig.play("send", { side });
      run(rig, .6);
      return rig.pose;
    });
    expect(left?.helperX).toBeLessThan(20);
    expect(right?.helperX).toBeGreaterThan(44);
    expect(Math.sign(left?.rot ?? 0)).toBe(-Math.sign(right?.rot ?? 0));
  });

  it("dizzy swirls the eyes and rocks both ways, and gives the status its face back", () => {
    const rig = live("working");
    rig.play("dizzy");
    const tilt = { left: 0, right: 0 };
    run(rig, 1.5, () => {
      tilt.left = Math.min(tilt.left, rig.pose.rot);
      tilt.right = Math.max(tilt.right, rig.pose.rot);
    });
    expect(rig.pose.dizzy).toBeCloseTo(1, 1);
    expect(tilt.left).toBeLessThan(-9);
    expect(tilt.right).toBeGreaterThan(9);
    run(rig, 2);
    expect(rig.gesture).toBeNull();
    expect(rig.pose.prompt).toBeCloseTo(1, 1);
  });
});

describe("what others may tell it", () => {
  it("trails the fire behind when it is carried, and lets it swing back", () => {
    const rig = live();
    rig.carry({ x: 8, y: 0 });
    run(rig, .5);
    expect(rig.lag).toBeLessThan(-8);
    rig.carry({ x: 0, y: 0 });
    let over = 0;
    run(rig, 1, () => { over = Math.max(over, rig.lag); });
    expect(over).toBeGreaterThan(1);
  });

  it("looks where it is told, from behind the prompt too", () => {
    const rig = live("working");
    run(rig, 1);
    rig.look({ x: -1, y: 0 });
    run(rig, .6);
    expect(rig.pose.lx).toBeCloseTo(-1.35, 1);
    expect(rig.pose.prompt).toBeCloseTo(0, 1);
    rig.look(null);
    run(rig, .6);
    expect(rig.pose.prompt).toBeCloseTo(1, 1);
  });

  it("holds a pose given from outside until it is let go", () => {
    const rig = live();
    rig.hold({ mouth: .8, rot: 10 });
    run(rig, 1);
    expect(rig.pose.mouth).toBeCloseTo(.8, 1);
    expect(rig.pose.rot).toBeCloseTo(10, 0);
    rig.hold(null);
    run(rig, 1);
    expect(rig.pose.mouth).toBeCloseTo(0, 1);
  });
});

describe("holding still", () => {
  it("rests at once, and takes a new status in one step", () => {
    const rig = new EmberRig({ status: "idle", still: true });
    expect(rig.resting).toBe(true);
    rig.become("attention");
    expect(rig.resting).toBe(true);
    expect(rig.pose.call).toBe(1);
    rig.play("hello");
    rig.toss();
    expect(rig.gesture).toBeNull();
    expect(rig.resting).toBe(true);
  });

  it("falls asleep and wakes over a moment, then rests again", () => {
    const rig = new EmberRig({ status: "idle", still: true });
    for (const next of ["asleep", "idle"] as const) {
      const steps = watchSteps(rig);
      rig.become(next);
      expect(rig.resting).toBe(false);
      let took = 0;
      while (!rig.resting && took < 5) {
        rig.step(FRAME);
        steps.check();
        took += FRAME;
      }
      expect(steps.jumps).toEqual([]);
      expect(took).toBeLessThan(3);
      expect(rig.pose.drain).toBeCloseTo(next === "asleep" ? 1 : 0, 1);
    }
  });

  it("never rests while it is live", () => {
    const rig = live();
    run(rig, 5, () => { expect(rig.resting).toBe(false); });
  });
});

describe("Reduce Motion", () => {
  afterEach(() => { vi.unstubAllGlobals(); });
  it("is never asked about", () => {
    const asked = vi.fn(() => ({ matches: true }));
    vi.stubGlobal("matchMedia", asked);
    const rig = live();
    rig.become("attention");
    rig.play("dizzy");
    let tilt = 0;
    run(rig, 1, () => { tilt = Math.max(tilt, Math.abs(rig.pose.rot)); });
    expect(tilt).toBeGreaterThan(9);
    expect(asked).not.toHaveBeenCalled();
  });
});
