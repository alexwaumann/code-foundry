import { clamp, lerp, smooth, stepSprings, SUBSTEP, type Vec } from "./pose";

/** A spark's own springs: its size, its lean, the "!" beside it, and the smile its eyes close into. */
const REST = { grow: 0, lean: 0, call: 0, glad: 0 };
type Channel = keyof typeof REST;
const SPRINGS = [["grow", 300, 15], ["lean", 190, 15], ["call", 380, 14], ["glad", 700, 48]] as const;

/** Speeds and gravity are in the spark's own widths, so a hop looks the same at every size. */
const GRAVITY = 36;
export const HOP = { land: 2.8, joy: 3.8, ask: 4.4 };
/** It hops this often as it starts to need you, and this many seconds apart. Then it holds the "!". */
const ASKS = 3;
const ASK_EVERY = .34;
/** Seconds a spark takes to get going after Ember, from wherever it was. */
const SET_OFF = .12;

interface Flight { from: Vec; to: Vec; t: number; seconds: number; arc: number; even: boolean; done: () => void }

/**
 * One thread's spark. Like Ember's rig it knows nothing of the DOM or of time but the `dt`
 * it is stepped by. It is placed in pixels from Ember's feet, y down.
 */
export class Spark {
  /** Its own name, for React. A thread that starts again gets another spark. */
  readonly key: number;
  /** Its thread, or "" for one that only stands for a number. */
  readonly id: string;
  /** The place it has or is on its way to; -1 for none. */
  place = -1;
  x: number;
  y: number;
  /** Its width, in pixels, and the width it is changing to. */
  size: number;
  full: number;
  /** It has left its place to follow Ember through the air. */
  loose = false;
  /** How far off the floor a hop has it, in its own widths. */
  up = 0;
  readonly pose: Record<Channel, number> = { ...REST };
  /** Where the springs should go. */
  readonly want: Record<Channel, number> = { ...REST, grow: 1 };
  /** Off the board and on its way out. */
  leaving = false;
  /** Seconds lived. It starts anywhere, so no two sparks flicker as one. */
  private clock: number;
  private readonly speed: Record<Channel, number> = { ...REST };
  private upSpeed = 0;
  private flight: Flight | null = null;
  private hops = 0;
  private nextHop = 0;
  /** How far over the screen it was taken along since the last step. */
  private drift = 0;
  private aloft = 0;

  constructor(key: number, id: string, at: Vec, size: number, clock = 0) {
    this.key = key;
    this.id = id;
    this.x = at.x;
    this.y = at.y;
    this.size = this.full = size;
    this.clock = clock;
  }

  get asks() { return this.want.call > 0; }
  get flying() { return this.flight !== null; }
  /** Shrunk to nothing. */
  get gone() { return this.want.grow === 0 && this.pose.grow < .03; }
  /** Its bob at work: a little taller and thinner, then wider. */
  get bob() { return this.busy ? Math.sin(this.clock * 7) * .07 : 0; }
  /** A spark at work is never at rest: it flickers. */
  private get busy() { return !this.asks && !this.leaving && !this.flight; }

  get resting(): boolean {
    return !this.busy && !this.flight && !this.loose && this.size === this.full && this.up === 0 && this.hops === 0
      && SPRINGS.every(([k]) => Math.abs(this.want[k] - this.pose[k]) < .004 && Math.abs(this.speed[k]) < .02);
  }

  hop(speed: number) {
    this.upSpeed = speed;
    this.up = Math.max(this.up, .004);
  }

  /** Whether it needs you. `now`: it began just now, so it hops for you. */
  ask(on: boolean, now: boolean) {
    if (on === this.asks) return;
    this.want.call = on ? 1 : 0;
    this.hops = on && now ? ASKS : 0;
    this.nextHop = 0;
    if (on && !now) this.pose.call = 1;
  }

  /** Its thread is done, and it is glad. */
  cheer() {
    this.ask(false, false);
    this.want.glad = 1;
    this.hop(HOP.joy);
  }

  /** Leave without a word. */
  shrink() {
    this.leaving = true;
    this.want.grow = 0;
    this.hops = 0;
    this.flight = null;
  }

  /** Keep to a place: hop over to it if it is another, or go along with it as Ember's header changes. */
  settle(place: number, at: Vec) {
    if (place !== this.place || this.loose) this.fly(at, .3, this.size * .6, false, () => { this.land(); });
    else if (this.flight) this.flight.to = at;
    else {
      this.x = at.x;
      this.y = at.y;
    }
    this.place = place;
    this.loose = false;
  }

  /** The point it is placed from is another one. */
  move(by: Vec) {
    this.x += by.x;
    this.y += by.y;
    this.flight = null;
  }

  /**
   * Follow Ember through the air, `late` seconds behind it. Ember's feet moved by `by`, and a
   * spark that is placed from them stays where it was on the screen until it catches up.
   */
  trail(by: Vec, late: number, dt: number) {
    this.aloft = this.loose ? this.aloft + dt : 0;
    this.loose = true;
    this.flight = null;
    const keep = Math.exp(-dt / late * Math.min(1, this.aloft / SET_OFF));
    const { x } = this;
    this.x = (x - by.x) * keep;
    this.y = (this.y - by.y) * keep;
    this.drift = this.x - x + by.x;
  }

  /** Through the air to a point. `even`: thrown, at one speed; otherwise it sets off and slows down by itself. */
  fly(to: Vec, seconds: number, arc: number, even: boolean, done: () => void) {
    this.flight = { from: { x: this.x, y: this.y }, to, t: 0, seconds, arc, even, done };
  }

  /** It lands with a dip and a last small hop. */
  land() {
    this.speed.grow -= 5;
    this.hop(HOP.land);
  }

  step(dt: number) {
    this.clock += dt;
    const { flight } = this;
    const from = this.x - this.drift;
    this.drift = 0;
    if (flight) {
      flight.t += dt / flight.seconds;
      const u = Math.min(1, flight.t);
      const e = flight.even ? u : lerp(u, smooth(u), .65);
      this.x = lerp(flight.from.x, flight.to.x, e);
      this.y = lerp(flight.from.y, flight.to.y, e) - flight.arc * 4 * u * (1 - u);
      if (u >= 1) {
        this.flight = null;
        flight.done();
      }
    }
    this.want.lean = (this.flight || this.loose) && dt > 0 ? clamp((this.x - from) / dt / this.size * 1.25, -24, 24) : 0;
    this.size = Math.abs(this.full - this.size) < .05 ? this.full : lerp(this.full, this.size, Math.exp(-dt * 12));
    if (this.hops > 0 && !this.flight && (this.nextHop -= dt) <= 0) {
      this.hops--;
      this.nextHop = ASK_EVERY;
      this.hop(HOP.ask);
    }
    const n = Math.ceil(dt / SUBSTEP);
    const d = dt / n;
    for (let i = 0; i < n; i++) {
      stepSprings(SPRINGS, this.pose, this.speed, this.want, d);
      if (this.up <= 0) continue;
      this.upSpeed -= GRAVITY * d;
      this.up = Math.max(0, this.up + this.upSpeed * d);
    }
  }
}
