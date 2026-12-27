import { clamp, lerp, smooth, type Vec } from "../rig/pose";

/** Where Ember is drawn: the middle of its lower edge and its width, in the layer's pixels. */
export interface Spot { x: number; y: number; w: number }

/** How much of the way eases. The rest is even, so it leaves the ground at speed. */
const EASED = .65;

/**
 * One way through the air, to a place that may move meanwhile. It starts where Ember
 * is, and at the speed it already has, so turning round in the air shows no corner.
 */
export class Flight {
  spot: Spot;
  /** Pixels per second. */
  speed: Vec;
  /** How far across the longest flight this one goes, for one that turned round on the way. */
  readonly span: number;
  /** How long it takes in all. */
  readonly seconds: number;
  private readonly from: Spot;
  private readonly arc: Vec;
  private readonly carry: Vec;
  private time = 0;

  constructor(from: Spot, to: Spot, { seconds, lift = 26, turned }: { seconds: number; lift?: number; turned?: Flight }) {
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    const way = Math.hypot(dx, dy);
    this.span = Math.max(way, turned?.span ?? 0);
    const share = clamp(way / Math.max(this.span, 1), 0, 1);
    this.from = this.spot = from;
    this.seconds = turned ? Math.max(.26, seconds * Math.sqrt(share)) : seconds;
    // Straight up or down has no room for an arc over it, so it goes round to the side.
    const bulge = this.steep(to) ? { x: Math.min(36, Math.abs(dy) * .12), y: 0 } : { x: 0, y: -lift };
    this.arc = { x: bulge.x * share, y: bulge.y * share };
    this.speed = turned?.speed ?? { x: 0, y: 0 };
    const own = (d: number, arc: number) => (d * (1 - EASED) + 4 * arc) / this.seconds;
    this.carry = turned
      ? { x: (this.speed.x - own(dx, this.arc.x)) * this.seconds, y: (this.speed.y - own(dy, this.arc.y)) * this.seconds }
      : { x: 0, y: 0 };
  }

  /** Mostly up or down. */
  steep(to: Spot) { return Math.abs(to.x - this.from.x) < Math.abs(to.y - this.from.y) * .5; }

  /** The share of the way behind it, in time. */
  get done() { return clamp(this.time / this.seconds, 0, 1); }

  step(dt: number, to: Spot): Spot {
    if (dt <= 0) return this.spot;
    this.time += dt;
    const u = this.done;
    const along = lerp(u, smooth(u), EASED);
    const over = 4 * u * (1 - u);
    // The speed it came with, spent by the end.
    const drift = u * (1 - u) ** 2;
    const { from, arc, carry } = this;
    const next = {
      x: lerp(from.x, to.x, along) + arc.x * over + carry.x * drift,
      y: lerp(from.y, to.y, along) + arc.y * over + carry.y * drift,
      w: lerp(from.w, to.w, smooth(u)),
    };
    this.speed = {
      x: lerp(this.speed.x, (next.x - this.spot.x) / dt, .5),
      y: lerp(this.speed.y, (next.y - this.spot.y) / dt, .5),
    };
    this.spot = next;
    return next;
  }
}
