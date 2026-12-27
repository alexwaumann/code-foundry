import { MOST_PLACES, placeAt, seat, sideOf, type BoardSparks, type Seating, type SparkNews, type SparkThread } from "@/ember/lib/emberSparks";
import { HOP_HOME, RUN_HOME, SPIT_AT, SPIT_FLIGHT, type Cue } from "./gestures";
import { flare } from "./motes";
import type { Pose, Vec } from "./pose";
import type { EmberRig } from "./rig";
import { Spark } from "./spark";

/** Where Ember is, for its sparks. */
export interface Grounds {
  /** Ember's width, in pixels. */
  ember: number;
  /** The places beside it that there is room for (ember/lib/emberSparks). None outside the chat's header. */
  places: readonly number[];
  /**
   * Outside the header: where a number on screen stands for the sparks, from Ember's feet.
   * Null where there is none.
   */
  count?: () => Vec | null;
}

/** The Ember that spits them out. `play` says whether it had time for the gesture. */
export interface Hearth {
  rig: EmberRig;
  play: (gesture: "send" | "return", cue: Partial<Cue>) => boolean;
}

export interface CrewView {
  /** Every spark there is to draw, those on their way in or out as well. */
  sparks: readonly Spark[];
  /** The threads with a place, from left to right, each `x` pixels from Ember's middle. */
  seated: readonly (SparkThread & { x: number })[];
  /** The threads without one. */
  more: { x: number; count: number; named: readonly SparkThread[] } | null;
}

/** After this many at once the rest are simply there. */
const MOST_SPAT = 6;
/** Ember has its mouth free again this long after a spark has left it. */
const SWALLOW = .1;
/** In the air there is room for as many as a header ever has. */
const SKY = Array.from({ length: MOST_PLACES }, (_, i) => i);
/** Seconds behind Ember in the air: the first of them, and each one after the one before it. */
const LATE = { first: .045, next: .014 };
const NOBODY: BoardSparks = { threads: [], unnamed: 0, unnamedAsks: 0 };
const NO_SEATS: Seating = { seats: new Map(), rest: [], more: null };

/**
 * The sparks of one Ember: who has which place, and who flies when. It is told how things
 * are on the board (`show`), and what just happened there, and has nothing of its own to
 * say about either. Like the rig it runs on the `dt` it is stepped by (stage.ts), so a spit
 * and its spark, or a homecoming and the smile it gets, keep time with each other.
 *
 * The sparks are placed from Ember's feet, wherever those are: in a header, in the sidebar or
 * in the air between them (`lift`, `carry`, and `ground` as it lands). So they are the same
 * sparks all the way, and one place at a time draws them.
 */
export class SparkCrew {
  private sparks: Spark[] = [];
  private board = NOBODY;
  private seating = NO_SEATS;
  private readonly byId = new Map<string, Spark>();
  private grounds: Grounds = { ember: 56, places: [] };
  private hearth: Hearth | null = null;
  /** Ember is on the page, and in the air. */
  private seen = false;
  private aloft = false;
  /** Ember has left them in the header for a moment, from where its feet were. While `engaged` it has no time for them either. */
  private left: { feet: Vec; engaged: boolean } | null = null;
  /** Ember's feet on the screen in the air, how far they moved since the last step, and its width. */
  private feet: Vec = { x: 0, y: 0 };
  private moved: Vec = { x: 0, y: 0 };
  private wide = 0;
  /** What is due, and when, on the crew's own clock. */
  private due: { at: number; run: () => void; spit: boolean }[] = [];
  private clock = 0;
  private mouthFree = 0;
  /** Threads whose spark is still in Ember. */
  private readonly unspat = new Set<string>();
  /** Homecomings under way, and what waits for the last of them. */
  private readonly homing = new Set<object>();
  private after: (() => void) | null = null;
  private countAt: Vec | null = null;
  private emberCalls = false;
  private minded = "";
  private made = 0;
  private view: CrewView = { sparks: [], seated: [], more: null };
  private readonly random: () => number;
  private readonly watchers = new Set<() => void>();
  private readonly listeners = new Set<() => void>();

  constructor(random: () => number = Math.random) { this.random = random; }

  // ---------- what it is told ----------

  /**
   * How the board is now, and what led there. Without news the sparks are simply put
   * where they belong: new ones grow in, and those that are gone shrink away.
   */
  show(board: BoardSparks, heard: SparkNews | null = null) {
    const news = this.seen ? heard : null;
    this.board = board;
    // The number may go with the last thread, so look where it is first.
    if (!this.aloft) this.countAt = this.grounds.count?.() ?? this.countAt;
    this.takeSeats();
    if (news) {
      // One that is still in Ember has no way to come home.
      const home = news.ended.filter(({ id }) => !this.unspat.delete(id)).map(({ id, glad }) => ({ glad, spark: this.take(id) }));
      for (let i = 0; i < news.endedUnnamed; i++) home.push({ glad: false, spark: null });
      this.bringHome(home);
      if (this.hearth && !this.left) {
        for (const id of news.started.slice(0, MOST_SPAT)) this.spit(id);
        for (let i = news.started.length; i < Math.min(MOST_SPAT, news.started.length + news.startedUnnamed); i++) this.spit(null);
      }
    } else this.hush();
    this.place(new Set(news?.asked));
  }

  /** Ember landed or turned up here, or it grew, shrank or got more or less room. */
  ground(grounds: Grounds) {
    this.grounds = grounds;
    // It turned up by a number, which needs no telling.
    if (!this.seen && this.outside) {
      this.byId.clear();
      this.sparks = [];
    }
    this.seen = true;
    this.aloft = false;
    this.countAt = null;
    this.takeSeats();
    this.place();
  }

  /** Ember takes off, from where `carry` last said. They all go with it: from their places, or out of the number. */
  lift() {
    if (this.aloft) return;
    if (this.left) {
      // They set off after it from the header, wherever it is by now.
      const by = { x: this.left.feet.x - this.feet.x, y: this.left.feet.y - this.feet.y };
      for (const spark of this.sparks) spark.move(by);
      this.meet();
    }
    this.countAt = this.grounds.count?.() ?? null;
    this.hush();
    this.seen = this.aloft = true;
    this.moved = { x: 0, y: 0 };
    this.takeSeats();
    this.place();
    this.countAt = null;
  }

  /**
   * Ember goes down to the composer and will be back. They stay round its coals: a thread that
   * starts meanwhile grows in there, and one that is done runs to the coals. `engaged`: it is
   * in the air or eating, so a celebration waits.
   */
  part(engaged: boolean) {
    if (this.left) {
      this.left.engaged = engaged;
      return;
    }
    this.left = { feet: this.feet, engaged };
    // Those still in Ember are out without its help. One on its way home goes on.
    this.due = this.due.filter((d) => !d.spit);
    this.unspat.clear();
    this.mouthFree = this.clock;
    if (this.seen) this.place();
  }

  /** Ember is back with them. */
  meet() { this.left = null; }

  /** Where Ember's feet are on the screen, on every frame of a flight and as it begins. */
  carry(feet: Vec, wide: number) {
    this.moved.x += feet.x - this.feet.x;
    this.moved.y += feet.y - this.feet.y;
    this.feet = feet;
    this.wide = wide;
  }

  /** Ember is nowhere on the page. What was under way is over. */
  away() {
    this.meet();
    if (!this.seen) return;
    this.seen = this.aloft = false;
    this.hush();
    this.drop((s) => s.leaving);
    this.done();
  }

  /** Give it the live Ember, until the release. Without one nothing is spat out. */
  join(hearth: Hearth): () => void {
    this.hearth = hearth;
    this.minded = "";
    this.mind();
    return () => {
      if (this.hearth !== hearth) return;
      hearth.rig.mind(null);
      this.hearth = null;
      this.after = null;
      this.hush();
      this.place();
    };
  }

  /** Whether Ember has a reason of its own to call you, besides its threads. */
  calls(own: boolean) {
    this.emberCalls = own;
    this.mind();
  }

  /** Do this once the last spark on its way home is there and has had its welcome. */
  whenHome(run: () => void) {
    this.after = run;
    if (this.seen) this.changed();
    else this.done();
  }

  // ---------- who watches it ----------

  /** Call back on every order, so that whoever steps the crew can wake up. */
  listen(changed: () => void): () => void {
    this.listeners.add(changed);
    return () => { this.listeners.delete(changed); };
  }
  /** Call back when there is something else to render: never for a movement. */
  readonly subscribe = (watcher: () => void) => {
    this.watchers.add(watcher);
    return () => { this.watchers.delete(watcher); };
  };
  readonly snapshot = () => this.view;

  // ---------- time ----------

  get resting(): boolean {
    return !this.aloft && !this.due.length && !this.after && this.sparks.every((s) => s.resting);
  }

  step(dt: number) {
    if (dt <= 0) return;
    this.clock += dt;
    this.run();
    if (this.aloft) this.follow(dt);
    for (const spark of this.sparks) spark.step(dt);
    if (this.sparks.some((s) => s.leaving && s.gone && !s.flying)) this.drop((s) => s.leaving && s.gone && !s.flying);
    if (!this.homing.size && !this.left?.engaged && this.hearth?.rig.gesture !== "return") this.done();
  }

  /** Whatever waited for the last one home. */
  private done() {
    const run = this.after;
    this.after = null;
    run?.();
  }

  /** After Ember through the air, one behind the other. One that runs home there runs to Ember itself. */
  private follow(dt: number) {
    for (const spark of this.sparks) {
      spark.full = this.size;
      if (!spark.leaving || !spark.flying) spark.trail(this.moved, LATE.first + LATE.next * Math.max(0, spark.place), dt);
    }
    this.moved = { x: 0, y: 0 };
  }

  private later(seconds: number, run: () => void, spit = false) {
    this.due.push({ at: this.clock + seconds, run, spit });
    this.changed();
  }

  private run() {
    for (;;) {
      const next = this.due.findIndex((d) => d.at <= this.clock);
      if (next < 0) return;
      this.due.splice(next, 1)[0]?.run();
    }
  }

  // ---------- coming and going ----------

  private get size() {
    if (this.aloft) return Math.max(7, this.wide * .34);
    const { ember, places } = this.grounds;
    return Math.max(places.length ? 15 : 7, Math.round(ember * .34));
  }

  /** Ember is, or was as it took off, where no spark has a place. */
  private get outside() { return this.grounds.count !== undefined; }

  private asks(id: string | null) { return this.board.threads.some((t) => t.id === id && t.asks); }

  private takeSeats() {
    this.seating = seat(this.seating.seats, this.board.threads.map((t) => t.id), this.aloft && this.outside ? SKY : this.grounds.places);
  }

  private add(at: Vec, id = ""): Spark {
    const spark = new Spark(this.made++, id, at, this.size, this.random() * 9);
    this.sparks = [...this.sparks, spark];
    if (id) this.byId.set(id, spark);
    return spark;
  }

  private drop(which: (spark: Spark) => boolean) {
    this.sparks = this.sparks.filter((s) => !which(s));
    this.render();
  }

  /** Take a thread's spark out of its place. */
  private take(id: string): Spark | null {
    const spark = this.byId.get(id) ?? null;
    this.byId.delete(id);
    return spark;
  }

  /** Every seated spark to its place, and a new one wherever one is missing. */
  private place(asked: ReadonlySet<string> = new Set()) {
    const { ember } = this.grounds;
    for (const [id, spark] of this.byId) if (!this.seating.seats.has(id)) {
      this.take(id);
      if (!this.seen) this.drop((s) => s === spark);
      else if (this.outside) this.fold(spark);
      else spark.shrink();
    }
    for (const [id, place] of this.seating.seats) {
      const spark = this.byId.get(id);
      if (spark) {
        spark.full = this.size;
        if (this.aloft) spark.place = place;
        else spark.settle(place, { x: placeAt(place, ember), y: 0 });
        spark.ask(this.asks(id), asked.has(id));
      } else if (!this.unspat.has(id)) {
        // Whoever had the place before is let out of it first.
        if (this.homing.size) this.later(HOP_HOME, () => { this.grow(id); });
        else this.grow(id);
      }
    }
    this.mind();
    this.render();
    this.changed();
  }

  /** It was there all along, or Ember had no time to spit it out. */
  private grow(id: string) {
    const place = this.seating.seats.get(id);
    if (place === undefined || this.byId.has(id) || this.unspat.has(id)) return;
    const at = this.aloft ? this.countAt ?? { x: 0, y: 0 } : { x: placeAt(place, this.grounds.ember), y: 0 };
    const spark = this.add(at, id);
    spark.place = place;
    spark.ask(this.asks(id), false);
    this.render();
  }

  /** Ember has landed where a number stands for them, so it goes into that, or into Ember. */
  private fold(spark: Spark) {
    spark.leaving = true;
    spark.fly(this.countSpot() ?? { x: 0, y: 0 }, .3, spark.size * .6, false, () => { spark.shrink(); });
  }

  private spit(id: string | null) {
    const start = Math.max(0, this.mouthFree - this.clock);
    const first = start === 0;
    const out = SPIT_AT[first ? "first" : "next"];
    this.mouthFree = this.clock + start + out + SWALLOW;
    if (id) this.unspat.add(id);
    // One that is over before its turn came is never seen.
    const live = () => !id || (!this.byId.has(id) && this.board.threads.some((t) => t.id === id));
    this.later(start, () => {
      const place = id ? this.seating.seats.get(id) : undefined;
      const to = this.countSpot();
      const side = place !== undefined ? sideOf(place) : to && to.x < 0 ? -1 : 1;
      if (live() && this.hearth?.play("send", { side, count: first ? 1 : 2 })) {
        this.later(out, () => {
          if (id) this.unspat.delete(id);
          if (live()) this.fling(id, side);
        }, true);
        return;
      }
      if (!id) return;
      this.unspat.delete(id);
      this.grow(id);
    }, true);
    this.run();
  }

  /** Out of Ember's mouth: to its place, to the number that counts it, or just away. */
  private fling(id: string | null, side: 1 | -1) {
    const { ember } = this.grounds;
    const place = id ? this.seating.seats.get(id) : undefined;
    const spark = this.add({ x: side * ember * .15, y: ember * -.31 }, place === undefined ? "" : id ?? "");
    spark.pose.grow = .3;
    if (place !== undefined) {
      spark.place = place;
      const to = { x: placeAt(place, ember), y: 0 };
      spark.fly(to, SPIT_FLIGHT, ember * .51, true, () => { spark.land(); });
      spark.ask(this.asks(id), true);
    } else {
      const to = this.countSpot() ?? { x: side * ember * 1.1, y: 0 };
      spark.leaving = true;
      spark.fly(to, SPIT_FLIGHT, ember * .51, true, () => { spark.shrink(); });
    }
    this.render();
  }

  private countSpot(): Vec | null {
    if (this.aloft) return null;
    const { more } = this.seating;
    if (more !== null) return { x: placeAt(more, this.grounds.ember), y: 0 };
    this.countAt = this.grounds.count?.() ?? this.countAt;
    return this.countAt;
  }

  private bringHome(home: readonly { glad: boolean; spark: Spark | null }[]) {
    if (!home.length) return;
    const from = this.countSpot();
    const every = home.length > 1 ? Math.min(.2, .5 / (home.length - 1)) : 0;
    for (const [i, { glad, spark: seated }] of home.entries()) {
      const token = {};
      this.homing.add(token);
      const spark = seated ?? (from && this.hearth ? this.add(from) : null);
      if (spark) spark.leaving = true;
      const arrive = () => {
        if (!this.homing.delete(token)) return;
        if (spark) this.drop((s) => s === spark);
        if (!glad || !this.hearth || this.left) return;
        const { rig } = this.hearth;
        rig.toss(...flare(this.random));
        // Pleased, it flares by itself. Busy with something else, it still feels the warmth.
        if (rig.gesture !== "return") rig.kick("heat", 5);
      };
      this.later(i * every, () => {
        if (i === 0 && !this.left) {
          const x = spark?.x ?? from?.x ?? 1;
          this.hearth?.play("return", { side: x < 0 ? -1 : 1, glad: home.some((h) => h.glad) });
        }
        if (glad) spark?.cheer();
        else spark?.ask(false, false);
        this.later(HOP_HOME, () => { spark?.fly({ x: 0, y: 0 }, RUN_HOME, this.grounds.ember * .38, false, arrive); });
        this.later(HOP_HOME + .3, () => { if (spark) spark.want.grow = 0; });
        if (!spark) this.later(HOP_HOME + RUN_HOME, arrive);
      });
    }
    this.run();
  }

  /** Drop everything that is under way. */
  private hush() {
    this.due = [];
    this.homing.clear();
    this.unspat.clear();
    this.mouthFree = this.clock;
    for (const spark of this.sparks) if (spark.leaving) spark.shrink();
  }

  /** While its own mark would only repeat a spark's, Ember puts it away and leans to the spark instead. */
  private mind() {
    if (!this.hearth) return;
    const asking = this.board.threads.filter((t) => t.asks);
    const seats = asking.flatMap((t) => this.seating.seats.get(t.id) ?? []);
    const first = seats.length ? Math.min(...seats) : null;
    const alone = !this.emberCalls && !this.board.unnamedAsks && seats.length === asking.length;
    const minded = first === null ? "" : `${String(sideOf(first))}${alone ? "!" : ""}`;
    if (minded === this.minded) return;
    this.minded = minded;
    const side = first === null ? 1 : sideOf(first);
    const pose: Partial<Pose> = { lx: side * 1.4, ly: .5, ...(alone && { call: 0, rot: side * 7 }) };
    this.hearth.rig.mind(first === null ? null : pose);
  }

  // ---------- what React draws ----------

  private render() {
    const { seats, rest, more } = this.seating;
    const { ember } = this.grounds;
    const named = this.board.threads.filter((t) => rest.includes(t.id));
    const count = named.length + this.board.unnamed;
    this.view = {
      sparks: this.sparks,
      seated: this.aloft ? [] : this.board.threads
        .flatMap((t) => {
          const place = seats.get(t.id);
          return place === undefined ? [] : [{ ...t, x: placeAt(place, ember) }];
        })
        .sort((a, b) => a.x - b.x),
      more: !this.aloft && more !== null && count > 0 ? { x: placeAt(more, ember), count, named } : null,
    };
    for (const watcher of this.watchers) watcher();
  }

  private changed() {
    for (const listener of this.listeners) listener();
  }
}
