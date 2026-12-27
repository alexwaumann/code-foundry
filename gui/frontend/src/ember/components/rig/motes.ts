import { clamp, lerp, smooth } from "./pose";

/**
 * Loose bits of fire and paper. A mote flies its own course once it is thrown,
 * so a gesture cut short never takes its sparks back in one frame.
 */
export type MoteShape = "bit" | "fleck" | "star" | "heart" | "swoosh" | "orbiter";
export type MoteTone = "tip" | "orange" | "gold" | "red";

export interface Mote {
  shape: MoteShape;
  tone: MoteTone;
  /** Where it starts, in viewBox units, and how far it gets. */
  x: number;
  y: number;
  dx: number;
  dy: number;
  /** Degrees at the start, and how many it turns. */
  turn: number;
  spin: number;
  /** Its scale once grown, and the share of it that is left at the end. */
  size: number;
  end: number;
  /** Seconds before it shows and seconds it lasts. */
  delay: number;
  life: number;
  /** The shares of its life by which it has grown, and from which it fades. */
  grown: number;
  fades: number;
}

const PLAIN: Mote = {
  shape: "bit", tone: "orange", x: 32, y: 40, dx: 0, dy: 0, turn: 0, spin: 0,
  size: 1, end: .2, delay: 0, life: .6, grown: .25, fades: .25,
};

/** How many can be up at once. The view draws a slot for each. */
export const MOTE_SLOTS = 12;

export interface Flying extends Mote { age: number }
export const thrown = (mote: Partial<Mote>): Flying => ({ ...PLAIN, ...mote, age: -(mote.delay ?? 0) });

/** Where a mote is now. Out of sight before its delay is up. */
export function moteAt(m: Flying) {
  const u = clamp(m.age / m.life, 0, 1);
  const out = 1 - (1 - u) ** 2;
  const grow = smooth(clamp(u / m.grown, 0, 1));
  const fade = clamp((u - m.fades) / (1 - m.fades), 0, 1);
  return {
    x: m.x + m.dx * out,
    y: m.y + m.dy * out,
    turn: m.turn + m.spin * out,
    scale: m.size * lerp(.2, 1, grow) * lerp(1, m.end, fade),
    opacity: m.age <= 0 ? 0 : grow * (1 - fade * fade),
  };
}

const star = (mote: Partial<Mote>): Partial<Mote> => ({ shape: "star", tone: "tip", ...mote });

/** The glint of a greeting, at the top left. */
export const glint = (): Partial<Mote> => star({ x: 2, y: 6, size: .85, life: .75, spin: 14, grown: .3, fades: .5 });

export const heart = (): Partial<Mote> =>
  ({ shape: "heart", tone: "red", x: 47, y: 25, dx: 12, dy: -26, size: 1.05, delay: .16, life: 1.05, grown: .34, fades: .6, end: .55 });

/** Three stars, thrown up and out from the middle of the hop. */
export const burst = (): Partial<Mote>[] => [
  star({ x: 14, y: 35, dx: -20, dy: -15 }),
  star({ x: 30, y: 20, dx: -3, dy: -33, tone: "orange" }),
  star({ x: 49, y: 30, dx: 20, dy: -20 }),
].map((m) => ({ ...m, life: .95, spin: 14, size: 1.02, grown: .24, fades: .4, end: 1.1 }));

/** The fire flares as a spark comes home: small stars, thrown all round. */
export const flare = (random: () => number): Partial<Mote>[] => (["tip", "gold", "orange", "tip", "red"] as const).map((tone, i) => {
  const a = (i / 5 + random() * .05) * Math.PI * 2;
  const reach = 33 * (.75 + random() * .4);
  return star({ tone, x: 32, y: 27, dx: Math.cos(a) * reach, dy: Math.sin(a) * reach, size: .24 + random() * .18, life: .75 + random() * .25, fades: .3 });
});

/** A ribbon with a star at its tip, swept once around Ember. */
export const orbit = (): Partial<Mote>[] => (["swoosh", "orbiter"] as const).map((shape) =>
  ({ shape, tone: shape === "swoosh" ? "gold" : "tip", x: 32, y: 36, turn: -75, spin: 150, life: 1.05, grown: .25, fades: .42, end: 1.1 }));

/** The spray of a sneeze, fanned out from the nose. */
export const spray = (): Partial<Mote>[] => [-67, -47, -23, -6, 14, 31, 56, 74].map((angle, i) => {
  const a = angle * Math.PI / 180;
  const reach = i % 2 ? 34 : 28;
  return {
    shape: i % 2 ? "fleck" : "star", tone: i % 2 ? "orange" : "tip",
    x: 35, y: 24, dx: Math.sin(a) * reach, dy: -Math.cos(a) * reach, turn: angle, spin: 0,
    size: i % 2 ? .95 : .72, delay: i % 2 ? .05 : 0, life: i % 2 ? .68 : .8, grown: .25, fades: .4, end: .3,
  };
});

export const puff = (): Partial<Mote> =>
  ({ shape: "fleck", tone: "tip", x: 47, y: 21, dx: 11, dy: -24, spin: 32, life: .52, grown: .3, fades: .4, end: .8 });

/** What work throws off: small coals, from anywhere across the crown. */
export const coal = (random: () => number): Partial<Mote> =>
  ({ tone: random() < .5 ? "orange" : "gold", x: 32 + (random() - .5) * 58, y: 27, dx: (random() - .5) * 22, dy: -29, size: 5.2, life: .62 });

/** A cinder that drifts off while Ember has nothing to do. The eyes go after it. */
export const cinder = (): Partial<Mote> =>
  ({ shape: "fleck", x: 18, y: 20, dx: -8, dy: -23, size: 1, life: 1.1, grown: .2, fades: .3, end: .5 });
