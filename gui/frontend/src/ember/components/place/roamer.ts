import { isCelebration } from "@/ember/lib/emberFinish";
import { clamp, type Pose, type Vec } from "../rig/pose";
import type { EmberRig } from "../rig/rig";
import { Flight, type Spot } from "./flight";
import { Meal } from "./meal";
import type { Plate } from "./morsel";
import { choose, flies, isHome, type Now, type Place, type PlaceName } from "./places";

/** Seconds. The crouch before a leap, the leap, the hop home, and the welcome's shorter dip. */
const CROUCH = .15;
const LEAP = .54;
const HOP = .48;
const DIP = .085;
const FIRST = .49;
/** Between the header and the composer: as the leap, a little rounder. */
const DOWN = { seconds: .56, lift: 24 };
/** For a message sent while Ember is up: a shorter crouch, the dive, and the way home. */
const PLUNGE = { crouch: .13, seconds: .4, lift: 10 };
const HOMEWARD = { seconds: .44, lift: 20 };
/** It finishes what it says or celebrates before it dives, but doesn't let a message wait for longer than this. */
const MANNERS = .9;
/** On the composer it looks this often whether it should still be there. */
const AGAIN = .1;
/** How long Ember waits for a place that should be there, before it settles for another. */
const PATIENCE = 1.2;
/** A place that is gone for longer than this is no longer one to fly from. */
const FRESH = .6;
/** The share of a flight after which the coals under it go out. */
const NEAR = .83;

/** On the composer its hands are on the edge. */
const HANDS: Partial<Pose> = { left: 1, right: 1, leftY: 2.5, rightY: 2.5 };
/** What a flight puts away. */
const TUCKED: Partial<Pose> = { prompt: 0, call: 0, dots: 0, left: 0, right: 0, desk: 0, h: 0 };

/** What the page shows of it. One id at a time, or the air, or for a moment neither. */
export interface Whereabouts {
  here: string | null;
  air: boolean;
  /** The place it is about to come down in. */
  near: string | null;
  /** It is in its chat, or on its way there. */
  inChat: boolean;
  /** The header it has only left for a moment, for the composer below. */
  out: string | null;
  /** And there it has no time for its sparks: it is on the way or eating. */
  busy: boolean;
}

/** What a roamer needs of the page, so that a test can hold all of it. */
export interface Ground {
  rig: EmberRig;
  now: () => Now;
  /** Where a place is, or null when it can't be seen. */
  spot: (place: Place) => Spot | null;
  /** Whether Ember would cover nothing in a place. `stays`: it is there already. */
  fits: (place: Place, stays: boolean) => boolean;
  /** Where it snaps a message out of the air over a composer, or null without the room. */
  over: (composer: Place) => Spot | null;
  /** Called on every frame that it sits on a composer. */
  sit: (composer: Place, meal: boolean) => void;
  /** Draw it in the air. */
  draw: (spot: Spot) => void;
  /** Leave a trail. False once the last spark is out. */
  trail: (dt: number, flight: Flight | null) => boolean;
  show: (whereabouts: Whereabouts) => void;
  /** Call every frame until released. */
  run: (step: (dt: number) => void) => () => void;
  visible: () => boolean;
}

/**
 * Where the one Ember is. Places come and go with the page, and after every change
 * `settle` looks at what there is now: nothing is queued, so the latest place wins.
 * It is `rest`ing in a place, `crouch`ing there, in the `air`, or `away` for want of one.
 *
 * A message sent to it is eaten where Ember is, if that is on the composer. From the header it
 * dives for it: the one flight that ends in no place, over the composer, and turns round.
 */
export class Roamer {
  private readonly places = new Map<string, Place>();
  private mode: "rest" | "crouch" | "air" | "away" = "away";
  /** Seconds in this mode. */
  private since = 0;
  /** Where it lives now, and where it is going. */
  private at: Place | null = null;
  private goal: Place | null = null;
  private flight: Flight | null = null;
  /** What is left of the dip a flight starts with, in the air because its place is gone. */
  private dip = 0;
  /** What the flight is bound for and where that was last seen, for when it goes away under it. */
  private bound: Place | null = null;
  private aim: Spot | null = null;
  /** The place it had when that went away. */
  private left: { name: PlaceName; spot: Spot | null } | null = null;
  /** It has waited for its chat long enough. */
  private tired = false;
  private readonly meal: Meal;
  /** What the way it moves does to the pose. The meal goes over it. */
  private carriage: Partial<Pose> | null = null;
  /** The composer it eats on, until everything is eaten. */
  private table: Place | null = null;
  /** The composer it dives over, and where to once it has left for it. */
  private dive: { over: Place; to: Spot | null; waited: number } | null = null;
  /** Up from the perch with the first message. */
  private first = false;
  private out: string | null = null;
  private again = 0;
  private stop: (() => void) | null = null;
  private readonly ground: Ground;

  constructor(ground: Ground) {
    this.ground = ground;
    this.meal = new Meal(ground.rig, () => { this.pose(); });
  }

  enter(place: Place) {
    this.places.set(place.id, place);
    this.settle();
  }

  leave(id: string) {
    const place = this.places.get(id);
    if (!place) return;
    if (this.at === place) this.left = { name: place.name, spot: this.ground.spot(place) };
    this.places.delete(id);
    this.settle();
  }

  focus(id: string, focused: boolean) {
    const place = this.places.get(id);
    if (!place || place.focused === focused) return;
    place.focused = focused;
    this.settle();
  }

  /** A message was sent from the composer whose place has this id. Ember eats it, if it can get at it. */
  feed(id: string, plate: () => Plate | null) {
    const { at, goal, mode, meal, ground } = this;
    if (mode === "away" || !ground.visible() || !ground.now().on) return;
    if (at?.name === "perch" || (this.first && this.flight && this.flight.done < .35)) {
      // The first one goes along on the way up.
      if (meal.serve(plate) && !meal.eating) meal.sit();
      this.run();
      return;
    }
    const composer = this.places.get(id);
    if (!composer) return;
    if (at === composer || (mode === "air" && goal === composer && !this.dive)) {
      if (meal.serve(plate)) this.table = composer;
    } else if (this.dive) meal.serve(plate);
    else if (goal && (mode === "air" ? !isHome(goal.name) : at?.name === "header") && ground.over(composer) && meal.serve(plate)) {
      this.dive = { over: composer, to: null, waited: 0 };
    }
    this.settle();
    this.run();
  }

  /** The window went out of sight: nothing flies there. */
  hide() {
    this.spill(true);
    if (this.mode === "air" && this.goal) this.sprout(this.goal);
    this.settle();
  }

  settle() {
    const now = this.ground.now();
    const { table } = this;
    const { goal, awaited } = choose(this.places.values(), table ? { ...now, typing: table.id } : now, this.at ?? this.goal,
      (place) => place.name !== "composer" || place === table || this.ground.fits(place, this.at === place));
    if (!awaited) this.tired = false;
    const { dive } = this;
    const diving = dive && goal && !isHome(goal.name) && this.places.has(dive.over.id);
    if ((table && goal !== table) || (dive && !diving)) this.spill();
    if (!now.on) this.vanish();
    else if (this.dive) {
      // Wherever it goes after that.
      this.goal = goal;
      this.show();
    }
    // A chat that draws its header anew is still the one to fly to.
    else if (this.mode === "air") this.steer(awaited && this.bound && !isHome(this.bound.name) ? null : goal);
    else if (this.at && this.places.has(this.at.id)) this.stay(this.at, goal, awaited);
    else this.turnUp(goal, awaited);
  }

  /** In a place that is still there. */
  private stay(at: Place, goal: Place | null, awaited: boolean) {
    this.goal = goal ?? at;
    if (this.goal === at) {
      if (awaited && !this.tired) this.crouch();
      else if (this.mode === "crouch") this.stand();
      else this.show();
    } else if (!flies(at.name, this.goal.name) || !this.ground.visible()) this.sprout(this.goal);
    else if (isHome(at.name) || at.name === "composer" || this.goal.name === "composer") this.crouch();
    else this.launch(at.name, this.ground.spot(at), this.goal);
  }

  /** Its place is gone, or it has had none yet. */
  private turnUp(goal: Place | null, awaited: boolean) {
    const { left } = this;
    const before = this.mode === "away";
    if (!before) {
      this.become("away");
      this.at = null;
    }
    this.goal = goal;
    // The same place drawn anew, as when its chat's data comes in: carry on.
    if (goal && before && left?.name === goal.name && this.since < FRESH) {
      this.at = goal;
      this.left = null;
      this.stand();
      this.settle();
    } else if (!goal || (awaited && !this.tired && !(left && isHome(left.name)))) {
      this.show();
      this.run();
    } else if (left && this.since < FRESH && flies(left.name, goal.name)) this.launch(left.name, left.spot, goal);
    else this.sprout(goal);
  }

  /** In the air. Without a goal it flies on to where the last one was. */
  private steer(goal: Place | null) {
    const { flight, bound } = this;
    if (!flight || goal === this.goal) return;
    this.goal = goal;
    this.first = false;
    if (goal) this.bound = goal;
    const redrawn = goal && bound?.name === goal.name && !this.places.has(bound.id);
    if (goal && !redrawn) {
      const to = this.ground.spot(goal);
      if (!to || !this.ground.visible()) {
        this.sprout(goal);
        return;
      }
      this.aim = to;
      this.flight = new Flight(flight.spot, to, { seconds: isHome(goal.name) ? HOP : LEAP, turned: flight });
      this.dip = 0;
      this.hold(this.flight);
      if (isHome(goal.name)) this.out = null;
    }
    this.show();
  }

  /** Down from the header, or round in the air, to where the message is. */
  private plunge(dive: NonNullable<Roamer["dive"]>) {
    const { at, flight } = this;
    const from = at ? this.ground.spot(at) : flight?.spot;
    const to = this.ground.over(dive.over);
    if (!from || !to || !this.ground.visible()) {
      this.spill();
      this.settle();
      return;
    }
    this.flight = new Flight(from, to, { ...PLUNGE, turned: flight ?? undefined });
    dive.to = this.aim = to;
    this.dip = 0;
    if (at) {
      this.become("air");
      this.out = at.id;
      this.at = null;
      this.left = null;
      this.ground.draw(from);
    }
    this.carry(TUCKED);
    this.meal.snap(Math.sign(to.x - from.x) || -1, this.flight.seconds);
    this.show();
  }

  /** Off again from the middle of the air. */
  private setOff(from: Spot, goal: Place | null, way: { seconds: number; lift?: number }) {
    this.dive = null;
    const to = goal && this.ground.spot(goal);
    if (!to || !this.ground.visible()) {
      if (goal) this.sprout(goal);
      else this.vanish();
      return;
    }
    this.goal = this.bound = goal;
    this.aim = to;
    this.flight = new Flight(from, to, way);
    if (isHome(goal.name)) this.out = null;
    this.hold(this.flight);
    this.show();
  }

  private crouch() {
    if (this.mode !== "crouch") {
      this.become("crouch");
      this.settleDown();
    }
    this.carry(this.crouched(this.at && this.ground.spot(this.at)));
    this.show();
    this.run();
  }

  /** Low and wide, the eyes on where it is going. */
  private crouched(from: Spot | null): Partial<Pose> {
    const to = this.dive ? this.ground.over(this.dive.over) : this.goal && this.goal !== this.at ? this.ground.spot(this.goal) : null;
    const look = from && to ? { x: (to.x - from.x) / 60, y: (to.y - from.y) / 60 } : { x: 1.4, y: 0 };
    return { ...TUCKED, sq: .3, lx: clamp(look.x, -1.4, 1.4), ly: clamp(look.y, -1.2, 1.2) };
  }

  /** Get up again and stay. */
  private stand() {
    this.become("rest");
    this.carry(this.resting);
    this.show();
  }

  private launch(name: PlaceName, from: Spot | null, goal: Place) {
    const to = this.ground.spot(goal);
    if (!from || !to || !this.ground.visible()) {
      this.sprout(goal);
      return;
    }
    // The first message: the perch is gone already, so it dips where the perch was.
    const first = this.first = name === "perch" && goal.name === "header";
    const down = name === "composer" || goal.name === "composer";
    this.become("air");
    this.settleDown();
    this.goal = this.bound = goal;
    this.aim = to;
    this.dip = first ? DIP : 0;
    this.flight = new Flight(from, to, isHome(goal.name) ? { seconds: HOP, lift: 30 } : down ? DOWN : { seconds: first ? FIRST : LEAP });
    if (goal.name === "composer" && name === "header") this.out = this.at?.id ?? null;
    else if (isHome(goal.name)) this.out = null;
    if (first) this.carry({ ...this.crouched(from), sq: .16 });
    else this.hold(this.flight);
    this.at = null;
    this.left = null;
    this.ground.draw(from);
    this.show();
    this.run();
  }

  /** Stretched along the way: leaning into it, and back again before it lands. */
  private hold(flight: Flight) {
    const { aim } = this;
    if (!aim) return;
    const steep = flight.steep(aim);
    const side = Math.sign(aim.x - flight.spot.x) || 1;
    const home = !!this.goal && isHome(this.goal.name);
    const rot = steep ? -8 : home ? side * 12 : side * (flight.done < .55 ? 13 : -7);
    this.carry({ ...TUCKED, sq: home ? -.15 : -.17, rot, lx: steep ? 0 : side, ly: clamp((aim.y - flight.spot.y) / 60, -1.2, 1.2) });
  }

  private fly(dt: number) {
    const { flight, goal, ground: { rig } } = this;
    if (!flight) return;
    if (this.dip > 0) {
      this.dip -= dt;
      if (this.dip <= 0) this.hold(flight);
      return;
    }
    this.aim = this.dive?.to ?? (goal && this.places.has(goal.id) ? this.ground.spot(goal) : null) ?? this.aim ?? flight.spot;
    const { done } = flight;
    const spot = flight.step(dt, this.aim);
    rig.carry({ x: flight.speed.x / spot.w, y: flight.speed.y / spot.w });
    if (done < .55 && flight.done >= .55 && !this.dive) this.hold(flight);
    if (done < NEAR && flight.done >= NEAR) this.show();
    this.ground.draw(spot);
    if (flight.done < 1) return;
    if (this.dive?.to) {
      // There it hangs for as long as it takes to eat.
      this.flight = null;
      rig.carry(STILL);
    } else this.land(spot);
  }

  private land(spot: Spot) {
    const { goal, ground: { rig } } = this;
    this.flight = null;
    if (!goal) {
      this.become("away");
      this.letGo();
      this.show();
      return;
    }
    this.at = goal;
    if (goal.name !== "composer") this.out = null;
    this.become("rest");
    this.letGo();
    this.meal.settle();
    const home = isHome(goal.name);
    rig.kick("sq", home ? 8 : 7);
    rig.kick("heat", home ? 4 : 3);
    // The puff is as big on the screen whatever size Ember is.
    const k = 64 / spot.w;
    if (!home) rig.toss(...[-2, -1, 0, 1, 2].map((i) => ({
      tone: i % 2 ? "orange" as const : "gold" as const, size: 3.4 * k, life: .4,
      x: 32 + i * 5 * k, y: 65 - 3 * k, dx: i * 11 * k, dy: (-8 - Math.random() * 8) * k,
    })));
    this.show();
    // Things may have changed since it was last aimed.
    this.settle();
  }

  /** Be there without a flight, growing out of the ground. */
  private sprout(goal: Place) {
    this.spill(true);
    this.out = null;
    this.flight = null;
    this.at = this.goal = goal;
    this.left = null;
    this.become("rest");
    this.letGo();
    if (goal.name === "perch") this.ground.rig.peek();
    else this.ground.rig.sprout();
    this.show();
    // Its chat may still be on the way.
    if (isHome(goal.name)) this.settle();
  }

  /** Ember was turned off. */
  private vanish() {
    this.spill(true);
    this.out = null;
    this.flight = null;
    this.at = this.goal = this.left = null;
    if (this.mode !== "away") this.become("away");
    this.letGo();
    this.show();
  }

  /** Drop the meal, wherever it had got to. Hanging in the air it sets off for its goal. */
  private spill(now = false) {
    const { dive, flight, meal } = this;
    this.table = this.dive = null;
    if (!meal.over || meal.pose) meal.clear(now);
    if (!dive?.to || this.mode !== "air") return;
    // The flight is bound for no place, so any goal is a new one.
    this.goal = null;
    if (flight) this.bound = null;
    else this.flight = new Flight(dive.to, dive.to, { seconds: .3 });
  }

  /** The meal's own turn: begin the next bite, and move on after the last. */
  private dine(dt: number) {
    const { meal, dive, mode, at } = this;
    meal.step(dt, dive?.to ?? this.flight?.spot ?? (meal.over || !at ? null : this.ground.spot(at)));
    if (meal.eating) return;
    if (dive && !dive.to) {
      if (mode === "rest") {
        dive.waited += dt;
        const gesture = this.ground.rig.gesture;
        const mouthful = isCelebration(gesture) || gesture === "send" || gesture === "return";
        if (!mouthful || dive.waited > MANNERS) this.crouch();
      } else if (mode === "air" || this.since >= PLUNGE.crouch) this.plunge(dive);
      return;
    }
    if (meal.waiting) {
      if ((dive && !this.flight) || (mode === "rest" && at === this.table)) {
        meal.sit();
        this.show();
      }
    } else if (dive && !this.flight && dive.to) {
      meal.savour();
      this.setOff(dive.to, this.goal, HOMEWARD);
    } else if (this.table) {
      this.table = null;
      this.settle();
    }
  }

  private readonly step = (dt: number) => {
    this.since += dt;
    if (this.mode === "air") this.fly(dt);
    this.dine(dt);
    if (this.mode === "crouch" && !this.dive && this.at && this.goal && this.goal !== this.at) {
      if (this.since >= CROUCH) this.launch(this.at.name, this.ground.spot(this.at), this.goal);
    } else if ((this.mode === "crouch" || this.mode === "away") && this.since >= PATIENCE) {
      this.tired = true;
      this.settle();
    }
    const { at } = this;
    if (this.mode === "rest" && at?.name === "composer") {
      this.ground.sit(at, this.meal.eating);
      this.again -= dt;
      if (this.again <= 0) {
        this.again = AGAIN;
        this.settle();
      }
    }
    const sparks = this.ground.trail(dt, this.dip > 0 ? null : this.flight);
    if (sparks || this.dive || !this.meal.over || this.at?.name === "composer" || this.mode === "air" || this.mode === "crouch" || (this.mode === "away" && this.since < PATIENCE)) return;
    this.stop?.();
    this.stop = null;
  };

  private run() { this.stop ??= this.ground.run(this.step); }

  private become(mode: Roamer["mode"]) {
    this.mode = mode;
    this.since = 0;
  }

  /** A gesture doesn't come along, unless Ember is celebrating. */
  private settleDown() {
    const { rig } = this.ground;
    if (!isCelebration(rig.gesture)) rig.cancel();
  }

  private letGo() {
    this.dip = 0;
    this.carry(this.resting);
    this.ground.rig.carry(STILL);
  }

  private get resting() { return this.at?.name === "composer" ? HANDS : null; }

  private carry(pose: Partial<Pose> | null) {
    this.carriage = pose;
    this.pose();
  }

  private pose() {
    const { carriage, meal } = this;
    this.ground.rig.hold(carriage || meal.pose ? { ...carriage, ...meal.pose } : null);
  }

  private show() {
    this.ground.show({
      here: this.at?.id ?? null,
      air: this.mode === "air",
      near: this.flight && !this.dive && this.flight.done >= NEAR ? this.goal?.id ?? null : null,
      inChat: !!this.goal && !isHome(this.goal.name),
      out: this.out,
      busy: this.out !== null && (this.mode !== "rest" || this.meal.eating || this.meal.waiting),
    });
  }
}

const STILL: Vec = { x: 0, y: 0 };
