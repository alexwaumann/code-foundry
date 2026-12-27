import type { Mote, MoteTone } from "../rig/motes";
import type { Pose } from "../rig/pose";
import type { EmberRig } from "../rig/rig";
import type { Spot } from "./flight";
import { Morsel, type Plate } from "./morsel";

/** This many at once, the one in its mouth among them. Any more are sent without a morsel, so Ember never falls far behind. */
const MOST = 3;

/** Nothing of a status shows on a full mouth. The change waits for the end of the bite. */
const CLEAN: Partial<Pose> = { prompt: 0, dots: 0, call: 0, desk: 0, rot: 0 };
const GAPE: Partial<Pose> = { ...CLEAN, smile: 0, mouth: 1.25, sq: -.1, wide: 1.1, heat: 1.1 };
const PLEASED: Partial<Pose> = { prompt: 0, dots: 0, call: 0, desk: 0, mouth: 0, smile: 1, heat: 1.35 };

const TONES: readonly MoteTone[] = ["tip", "gold", "orange", "gold", "red"];

/** Both are as big on the screen whatever size Ember is, `k` art units to a pixel. */
const crumbs = (k: number): Partial<Mote>[] => [-1, 1].map((side) =>
  ({ tone: side < 0 ? "gold" : "orange", size: 4 * k, life: .4, x: 32 + side * 7 * k, y: 65 - 16 * k, dx: side * 17 * k, dy: -12 * k }));
const puff = (k: number, count: number, high: number): Partial<Mote>[] => Array.from({ length: count }, (_, i) => {
  const a = i / count * 6.283 + Math.random() * .3;
  const reach = 30 * (.75 + Math.random() * .4) * k;
  return {
    tone: TONES[i % TONES.length] ?? "gold", size: 5 * k * (.7 + Math.random() * .6), life: .75 + Math.random() * .25,
    x: 32, y: 65 - high * k, dx: Math.cos(a) * reach, dy: Math.sin(a) * reach,
  };
});

type Bite = Generator<number, void>;

/**
 * The messages Ember eats, one after another, and what its face does about them. Where it
 * eats is the roamer's: sitting on the composer, or in the air over it. Like all of
 * Ember it runs on the `dt` it is stepped by and can be cut at any moment.
 */
export class Meal {
  /** What it does to the pose, over whatever carries Ember about. */
  pose: Partial<Pose> | null = null;
  private readonly served: Morsel[] = [];
  /** All there are to draw: the served, the one on its way down, and any that were spilt. */
  private readonly flying = new Set<Morsel>();
  private bite: { steps: Bite; wait: number } | null = null;
  private wide = 50;
  private readonly rig: EmberRig;
  private readonly changed: () => void;

  constructor(rig: EmberRig, changed: () => void) {
    this.rig = rig;
    this.changed = changed;
  }

  /** Something lies ready. */
  get waiting() { return this.served.length > 0; }
  get eating() { return this.bite !== null; }
  /** Nothing left to do or to draw. */
  get over() { return !this.waiting && !this.eating && this.flying.size === 0; }

  serve(plate: () => Plate | null): boolean {
    if (this.served.length + (this.eating ? 1 : 0) >= MOST) return false;
    const on = plate();
    if (!on) return false;
    const morsel = new Morsel(on, this.served.length);
    this.served.push(morsel);
    this.flying.add(morsel);
    return true;
  }

  /** The next one, from where Ember is. */
  sit() { this.start((morsel) => this.sitting(morsel)); }
  /** The next one, out of the air: Ember is `seconds` away from it, going to that side. */
  snap(side: number, seconds: number) { this.start((morsel) => this.snapping(morsel, side, seconds)); }
  /** Still pleased on the way home. */
  savour() { this.wear(PLEASED); }
  /** Home. It has a moment more of it. */
  settle() {
    if (this.pose !== PLEASED || this.bite) return;
    this.bite = { steps: afterwards(), wait: 0 };
  }

  /** Whatever was under way is over. Without `now` what is in the air fades. */
  clear(now = false) {
    this.bite = null;
    this.served.length = 0;
    for (const morsel of this.flying) {
      if (now) morsel.drop();
      else morsel.spill();
    }
    if (now) this.flying.clear();
    this.wear(null);
  }

  step(dt: number, ember: Spot | null) {
    if (ember) {
      this.wide = ember.w;
      // A little over its feet, which are 65 of the art's 72 units down.
      const mouth = { x: ember.x, y: ember.y - ember.w * (7 / 64 + .22) };
      for (const morsel of this.flying) this.move(morsel, dt, mouth);
    } else for (const morsel of this.flying) this.move(morsel, dt, morsel);
    const { bite } = this;
    if (!bite) return;
    bite.wait -= dt;
    while (bite.wait <= 0) {
      const { done, value } = bite.steps.next();
      if (done) {
        this.bite = null;
        this.wear(null);
        return;
      }
      bite.wait += value;
    }
  }

  private move(morsel: Morsel, dt: number, mouth: { x: number; y: number }) {
    morsel.step(dt, mouth);
    if (morsel.gone) this.flying.delete(morsel);
  }

  private start(steps: (morsel: Morsel) => Bite) {
    const morsel = this.served.shift();
    if (morsel) this.bite = { steps: steps(morsel), wait: 0 };
  }

  private wear(pose: Partial<Pose> | null) {
    if (pose === this.pose) return;
    this.pose = pose;
    this.changed();
  }

  private *sitting(morsel: Morsel): Bite {
    const { rig } = this;
    this.wear({ ...GAPE, lx: -1.2, ly: .3 });
    morsel.fly(.33, 44);
    yield .33;
    const last = !this.waiting;
    const k = 64 / this.wide;
    this.wear({ ...CLEAN, mouth: 0, smile: 1, sq: .24, lx: 0, ly: 0, heat: .85, wide: 1 });
    rig.toss(...crumbs(k));
    yield last ? .17 : .12;
    this.wear({ ...CLEAN, mouth: 0, smile: 1, sq: -.08, lx: 0, ly: 0, heat: last ? 1.7 : 1.4, wide: 1 });
    rig.kick("heat", last ? 8 : 5);
    rig.toss(...puff(k, last ? 6 : 4, this.wide * .8));
    yield last ? .34 : .2;
  }

  private *snapping(morsel: Morsel, side: number, seconds: number): Bite {
    this.wear({ ...GAPE, sq: -.16, rot: side * 10, lx: side * .6, ly: 1 });
    morsel.fly(seconds, 6);
    yield seconds;
    this.wear({ ...PLEASED, sq: .22, rot: side * -4, lx: 0, ly: 0 });
    this.rig.toss(...puff(64 / this.wide, 6, 24));
    yield .13;
  }
}

function* afterwards(): Bite {
  yield .26;
}
