/**
 * Everything about Ember that moves. Each value is a spring in viewBox units
 * (64 × 72, feet at y 65), degrees, or an amount from 0 to 1. A status or a
 * gesture never sets a value, only where it should go, so any of them can start
 * from wherever another one left off.
 */
export const REST = {
  /** The body: tilt, squash (above 0 is flat and wide), and its offset from the ground. */
  rot: 0, sq: 0, h: 0, x: 0,
  /** Whole turns about the upright axis. It rests at any whole number. */
  spin: 0,
  /** How far the body leans to the side its eyes are on. */
  follow: 0,
  /** The fire: its height, how fast it flickers, and the warmth of the glow. */
  heat: 1, speed: 1, warm: 0,
  /** The eyes: where they look (about -1.4 to 1.4), each lid, and their size. */
  lx: 0, ly: 0, lidL: 1, lidR: 1, wide: 1,
  /** Faces that open out of the closed eyes. */
  smile: 0, prompt: 0, dizzy: 0, squint: 0,
  mouth: 0, cheeks: 1,
  /** The marks beside the flame. */
  dots: 0, call: 0, z: 0,
  /** Paws, from where they sit at Ember's feet. */
  left: 0, leftX: 0, leftY: 0, leftTurn: 0,
  right: 0, rightX: 0, rightY: 0, rightTurn: 0,
  desk: 0,
  /** Asleep, the colour drains. Peeking out, the whole flame shows up. */
  drain: 0, show: 1,
};

export type Channel = keyof typeof REST;
export type Pose = Record<Channel, number>;
export const CHANNELS = Object.keys(REST) as Channel[];

type Spring = readonly [stiffness: number, damping: number];
const EVEN: Spring = [260, 22];
const PAW: Spring = [700, 38];
const SPRINGS: Partial<Record<Channel, Spring>> = {
  sq: [420, 15], rot: [190, 15], h: [320, 20], spin: [130, 18],
  heat: [150, 10], speed: [30, 12], warm: [120, 18],
  lx: [260, 24], ly: [260, 24], lidL: [900, 50], lidR: [900, 50],
  smile: [700, 48], prompt: [520, 34], squint: [900, 50], mouth: [420, 24],
  dots: [260, 20], call: [380, 14], z: [150, 17],
  leftX: PAW, leftY: PAW, leftTurn: PAW, rightX: PAW, rightY: PAW, rightTurn: PAW,
  drain: [60, 15], show: [300, 34],
};
type Named<K extends string> = readonly [value: K, ...Spring];
export const SPRING_LIST = CHANNELS.map((channel): Named<Channel> => [channel, ...(SPRINGS[channel] ?? EVEN)]);

/** The longest a spring is stepped at once, so a slow frame moves it as two quick ones would. */
export const SUBSTEP = 1 / 110;

/** Step every spring toward where it should rest. Ember and its sparks move by this alone. */
export function stepSprings<K extends string>(springs: readonly Named<K>[], pose: Record<K, number>, speed: Record<K, number>, want: Record<K, number>, d: number) {
  for (const [k, stiffness, damping] of springs) {
    speed[k] += ((want[k] - pose[k]) * stiffness - speed[k] * damping) * d;
    pose[k] += speed[k] * d;
  }
}

export const clamp = (v: number, low: number, high: number) => Math.min(high, Math.max(low, v));
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
export const smooth = (t: number) => t * t * (3 - 2 * t);

/** A direction to look in, 1 being all the way. */
export interface Vec { x: number; y: number }

/** From the middle of a box toward a point, both in the same pixels. */
export function toward(box: { left: number; top: number; width: number; height: number }, point: Vec): Vec {
  const dx = point.x - box.left - box.width / 2;
  const dy = point.y - box.top - box.height / 2;
  const scale = Math.max(Math.hypot(dx, dy), box.width / 2, 1);
  return { x: dx / scale, y: dy / scale };
}
