import { GESTURES, OPEN, type Cue, type GestureName, type Script } from "./gestures";
import { cinder, coal, glint, MOTE_SLOTS, thrown, type Flying, type Mote } from "./motes";
import { CHANNELS, clamp, REST, SPRING_LIST, stepSprings, SUBSTEP, type Channel, type Pose, type Vec } from "./pose";
import { STATUSES, type RigStatus } from "./statuses";

/** A flame that holds still is drawn as its status looks once it has settled in. */
const LONG_AGO = 60;

interface Play { steps: ReturnType<Script>; wait: number }

export interface RigOptions {
  status?: RigStatus;
  /** Hold still: no breathing, blinking or sparks. Only sleep, waking and a peek move it. */
  still?: boolean;
  random?: () => number;
}

/**
 * One Ember, without a picture: springs, the status they tend to and whatever is
 * playing on top. It knows nothing of the DOM or of time but the `dt` it is stepped
 * by, so it can be drawn by one SVG now and another in the next frame
 * (stage.ts attachRig) and never notice.
 */
export class EmberRig {
  readonly pose: Pose = { ...REST };
  /** How fast each value is going, per second. */
  readonly speed: Pose;
  /** Seconds lived, on the rig's own clock. It stands still while nothing steps the rig. */
  clock = 0;
  /** Where the fire is between its outlines, and how far its tips trail to the side. */
  phase: number;
  lag = 0;
  readonly motes: (Flying | null)[] = Array.from({ length: MOTE_SLOTS }, () => null);

  private lagSpeed = 0;
  private lift = 0;
  private goal: RigStatus;
  private shown: RigStatus;
  private since = 0;
  /** The change of status under way. It has parted once the new one shows behind the lids. */
  private bridge: (Play & { parted: boolean }) | null = null;
  private playing: (Play & { name: GestureName; pose: Partial<Pose> }) | null = null;
  private held: Partial<Pose> | null = null;
  private minding: Partial<Pose> | null = null;
  private wish: Vec | null = null;
  private eye: Vec | null = null;
  private point: (() => Vec | null) | null = null;
  private drift: Vec = { x: 0, y: 0 };
  private frozen: boolean;
  private shut = 0;
  private nextBlink = 2;
  private nextGlance = 1;
  private nextCoal = 0;
  private glance: Vec = { x: 0, y: 0 };
  private readonly want: Pose = { ...REST };
  private readonly random: () => number;
  private readonly listeners = new Set<() => void>();

  constructor({ status = "idle", still = false, random = Math.random }: RigOptions = {}) {
    this.random = random;
    this.goal = status;
    this.shown = status;
    this.frozen = still;
    this.phase = still ? 0 : random() * 4;
    this.speed = { ...REST };
    this.settle();
  }

  // ---------- what Ember is told ----------

  /** The status it is in, or on its way to. */
  get status(): RigStatus { return this.goal; }

  /**
   * Change status. The eyes shut, the body dips, the change happens behind the lids
   * and Ember springs back up. While the eyes are still closing a newer change just
   * takes the older one's place.
   */
  become(next: RigStatus) {
    if (next === this.goal) return;
    const sleep = next === "asleep" || this.goal === "asleep";
    this.goal = next;
    if (this.frozen && !sleep) {
      this.shown = next;
      this.settle();
    } else if (!this.bridge || this.bridge.parted) {
      this.bridge = { steps: this.cross(), wait: 0, parted: false };
    }
    this.changed();
  }

  private *cross(): Generator<number, void> {
    this.shut = .17;
    // Not another blink on top of this one.
    this.nextBlink = Math.max(this.nextBlink, 1.4);
    this.kick("sq", 2.6);
    this.kick("heat", -1.4);
    yield .12;
    const woke = this.shown === "asleep";
    if (this.shown === this.goal) return;
    this.shown = this.goal;
    this.since = 0;
    if (this.bridge) this.bridge.parted = true;
    // Two hops as it starts to need you. Then it holds the pose.
    if (this.shown === "attention") {
      this.kick("h", 95);
      yield .33;
      this.kick("h", 70);
    } else if (this.shown === "working") this.kick("heat", 5);
    else if (woke && !this.frozen) {
      this.kick("h", 60);
      this.toss(glint());
    }
  }

  /** The gesture playing now. */
  get gesture(): GestureName | null { return this.playing?.name ?? null; }

  /** Play a gesture over the status, in place of any other. */
  play(name: GestureName, { side = 1, count = 1, glad = true }: Partial<Cue> = {}) {
    if (this.frozen) return;
    const pose = { ...OPEN };
    const steps = GESTURES[name]({
      pose: this.pose,
      set: (next) => { Object.assign(pose, next); },
      kick: (channel, speed) => { this.kick(channel, speed); },
      blink: () => { this.shut = .11; },
      toss: (...motes) => { this.toss(...motes); },
      place: (next) => { this.place(next); },
    }, { side, count, glad });
    this.playing = { name, steps, wait: 0, pose };
    this.changed();
  }

  /** Let the gesture go. What it had set springs back to the status. */
  cancel() {
    if (!this.playing) return;
    this.playing = null;
    this.changed();
  }

  /** Values held from outside, over the status and under a gesture, until `hold(null)`. */
  hold(pose: Partial<Pose> | null) {
    this.held = pose;
    this.changed();
  }
  /** Something holds it: it has no hand free for a pose of its own. */
  get busy() { return this.held !== null; }

  /** How it needs you while a spark beside it is the one that asks: this instead of the status's
   * own lean and mark. Whatever catches its eye, a hold and a gesture all go before it. */
  mind(pose: Partial<Pose> | null) {
    if (pose === this.minding) return;
    this.minding = pose;
    this.changed();
  }

  /** A push, in units per second. */
  kick(channel: Channel, speed: number) {
    this.speed[channel] += speed;
    this.changed();
  }

  /** Turn the eyes this way (1 is all the way), or let them wander again with null. */
  look(direction: Vec | null) {
    this.wish = direction;
  }
  get looking(): Vec | null { return this.wish; }
  /** Keep an eye on something this way, while there is nothing nearer to look at. */
  attend(direction: Vec | null) {
    this.eye = direction;
  }

  /** Follow a point on the screen, in client pixels. The view asks for it before every frame. */
  watch(point: (() => Vec | null) | null) {
    this.point = point;
    if (!point) this.wish = null;
  }
  get watched(): (() => Vec | null) | null { return this.point; }

  /** How fast the whole flame is being carried, in its own widths per second. The tips trail behind. */
  carry(velocity: Vec) {
    this.drift = velocity;
  }

  /** Throw something loose. It keeps its course whatever Ember does next. */
  toss(...motes: Partial<Mote>[]) {
    for (const mote of motes) {
      const slot = this.motes.indexOf(null);
      if (slot < 0) return;
      this.motes[slot] = thrown(mote);
    }
  }

  /** Come up from behind something, from nothing. */
  peek() {
    this.place({ show: 0, h: -12, sq: .6 });
    this.kick("h", 90);
  }

  /** The ground went down under it by this much, in the art's units. It falls after it. */
  fall(by: number) {
    this.place({ h: this.pose.h + by });
  }

  /** Grow up from the ground, small and quick. */
  sprout() {
    this.place({ show: 0, h: 0, sq: .6, heat: .4 });
    this.kick("sq", -3);
  }

  get still() { return this.frozen; }
  /** Hold still, or stop holding. Holding drops what is playing and takes the status's own pose at once. */
  freeze(on: boolean) {
    if (on === this.frozen) return;
    this.frozen = on;
    if (on) {
      this.playing = null;
      this.bridge = null;
      this.wish = null;
      this.shown = this.goal;
      this.motes.fill(null);
      this.settle();
    }
    this.changed();
  }

  /** Call back on every order, so that whoever draws the rig can wake up. */
  listen(changed: () => void): () => void {
    this.listeners.add(changed);
    return () => { this.listeners.delete(changed); };
  }

  // ---------- time ----------

  /** Whether another step would change nothing: it holds still and every spring has come to rest. */
  get resting(): boolean {
    if (!this.frozen || this.bridge || this.shut > 0 || this.motes.some(Boolean)) return false;
    const want = this.aim();
    return CHANNELS.every((k) => Math.abs(want[k] - this.pose[k]) < .004 && Math.abs(this.speed[k]) < .02);
  }

  step(dt: number) {
    if (dt <= 0) return;
    this.clock += dt;
    this.since += dt;
    if (this.shut > 0) this.shut -= dt;
    if (this.bridge && !advance(this.bridge, dt)) this.bridge = null;
    const gesture = this.playing;
    if (gesture && !advance(gesture, dt) && this.playing === gesture) this.cancel();
    if (!this.frozen) this.fidget(dt);

    const want = this.aim();
    const n = Math.ceil(dt / SUBSTEP);
    const d = dt / n;
    const { pose, speed } = this;
    for (let i = 0; i < n; i++) {
      stepSprings(SPRING_LIST, pose, speed, want, d);
      const drag = clamp(this.drift.x * -1.7, -15, 15) + clamp(pose.rot * -.12, -3, 3);
      this.lagSpeed += ((drag - this.lag) * 170 - this.lagSpeed * 11) * d;
      this.lag += this.lagSpeed * d;
    }
    // Falling draws the fire out, rising presses it down.
    this.lift = clamp(this.drift.y * .012, -.14, .3);
    if (!this.frozen) this.phase += dt * 1.43 * pose.speed;
    for (const [slot, mote] of this.motes.entries()) {
      if (!mote) continue;
      mote.age += dt;
      if (mote.age >= mote.life) this.motes[slot] = null;
    }
  }

  /** The fire's height just now, 1 being the drawing's own. */
  get heat() { return clamp(this.pose.heat + this.lift, .35, 2.3); }

  // ---------- how it gets there ----------

  /** Where every spring should go: the status, the eyes, what is held, the gesture, and last the lids. */
  private aim(): Pose {
    const { frozen, since, want } = this;
    Object.assign(want, REST, STATUSES[this.shown]({
      t: frozen ? LONG_AGO : since,
      live: frozen ? 0 : 1,
      wave: (rate, phase = 0) => frozen ? 0 : Math.sin(since * rate + phase),
      glance: this.glance,
    }));
    if (this.minding && this.shown === "attention") Object.assign(want, this.minding);
    const eye = this.wish ?? this.eye;
    if (eye && this.shown !== "asleep") {
      want.lx = eye.x * 1.35;
      want.ly = eye.y * 1.2;
      // The eyes come out to look, even from behind the prompt.
      want.prompt = 0;
      want.cheeks = 1;
    }
    if (this.held) Object.assign(want, this.held);
    if (this.playing) Object.assign(want, this.playing.pose);
    // A turn ends at whichever whole one is near, so letting go never unwinds it.
    if (this.playing?.pose.spin === undefined) want.spin = Math.round(this.pose.spin);
    if (this.shut > 0) {
      want.lidL = Math.min(want.lidL, .08);
      want.lidR = Math.min(want.lidR, .08);
    }
    return want;
  }

  /** What a live flame does of its own accord. */
  private fidget(dt: number) {
    const { random } = this;
    this.nextBlink -= dt;
    if (this.nextBlink < 0) {
      this.shut = Math.max(this.shut, .11);
      this.nextBlink = 2.2 + random() * 3.6;
    }
    this.nextGlance -= dt;
    if (this.nextGlance < 0) {
      const mood = random();
      this.nextGlance = .9 + random() * 2.2;
      if (mood < .5) this.glance = { x: 0, y: 0 };
      else if (mood < .9) this.glance = { x: (random() * 2 - 1) * 1.1, y: (random() * 2 - 1.3) * .6 };
      else {
        this.glance = { x: -.8, y: -.8 };
        if (this.shown === "idle" && !this.playing) this.toss(cinder());
      }
    }
    this.nextCoal -= dt;
    if (this.nextCoal < 0) {
      this.nextCoal = .3;
      if (this.shown === "working" && this.pose.prompt > .6 && !this.playing) this.toss(coal(random));
    }
  }

  private place(pose: Partial<Pose>) {
    Object.assign(this.pose, pose);
    for (const k of Object.keys(pose) as Channel[]) this.speed[k] = 0;
    this.changed();
  }

  private settle() {
    Object.assign(this.pose, this.aim());
    for (const k of CHANNELS) this.speed[k] = 0;
    this.lag = clamp(this.pose.rot * -.12, -3, 3);
    this.lagSpeed = 0;
  }

  private changed() {
    for (const listener of this.listeners) listener();
  }
}

/** Run a script up to the beat it should be holding. False once it is over. */
function advance(play: Play, dt: number): boolean {
  play.wait -= dt;
  while (play.wait <= 0) {
    const { done, value } = play.steps.next();
    if (done) return false;
    // A beat of nothing still waits for the next step.
    if (value <= 0) {
      play.wait = 0;
      return true;
    }
    play.wait += value;
  }
  return true;
}
