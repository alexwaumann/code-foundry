import { isPageVisible, onVisibilityChange } from "@/api/stream";
import { toward } from "./pose";
import type { SparkCrew } from "./crew";
import type { EmberRig } from "./rig";
import type { Spark } from "./spark";
import { FlameView } from "./view";

/** A frame that took longer than this is played as if it had not, so a pause never throws a spring. */
const LONGEST = .034;

interface Act { rig: EmberRig; view: FlameView; fresh: boolean; release: () => void }

/** What each rig is drawn on. One frame loop steps and draws them all. */
const acts = new Map<EmberRig, Act>();
/** What else moves with them, before the rigs do. */
const steps = new Set<(dt: number) => void>();
/** The sparks beside them, stepped and drawn on the same frames. */
const crews = new Map<SparkCrew, (spark: Spark) => void>();
let frame = 0;
let last = 0;
let ticking = false;
let unwatch: (() => void) | null = null;

function tick(now: number) {
  frame = 0;
  const dt = Math.min(LONGEST, Math.max(0, now - last) / 1000);
  last = now;
  ticking = true;
  for (const step of [...steps]) step(dt);
  for (const act of acts.values()) {
    const { rig, view } = act;
    if (!act.fresh && rig.resting) continue;
    act.fresh = false;
    const point = rig.watched?.();
    if (rig.watched) rig.look(point ? toward(view.svg.getBoundingClientRect(), point) : null);
    rig.step(dt);
    view.draw(rig);
  }
  for (const [crew, draw] of crews) if (!crew.resting) play(crew, draw, dt);
  ticking = false;
  wake();
}

function play(crew: SparkCrew, draw: (spark: Spark) => void, dt: number) {
  crew.step(dt);
  for (const spark of crew.snapshot().sparks) draw(spark);
}

/** The loop runs only while the page shows and some rig has somewhere to go. */
function wake() {
  if (frame || !isPageVisible()) return;
  if (steps.size) {
    frame = requestAnimationFrame(tick);
    return;
  }
  for (const { rig, fresh } of acts.values()) {
    if (!fresh && rig.resting) continue;
    frame = requestAnimationFrame(tick);
    return;
  }
  for (const crew of crews.keys()) {
    if (crew.resting) continue;
    frame = requestAnimationFrame(tick);
    return;
  }
}

/** The first order after a rest starts the clock again. A script's own come in the middle of a frame. */
function rouse(act: Act) {
  act.fresh = true;
  if (frame || ticking) return;
  last = performance.now();
  wake();
}

/** Start again after a rest, or when the page comes back. */
function start() {
  unwatch ??= onVisibilityChange((visible) => {
    if (!visible) {
      cancelAnimationFrame(frame);
      frame = 0;
    } else {
      last = performance.now();
      wake();
    }
  });
  if (!frame && !ticking) last = performance.now();
  if (!ticking) wake();
}

/** Nothing left to draw or to step. */
function close() {
  if (acts.size || steps.size || crews.size) return;
  cancelAnimationFrame(frame);
  frame = 0;
  unwatch?.();
  unwatch = null;
}

/** Run on every frame, on the rigs' own clock and just before them, until released. */
export function onFrame(step: (dt: number) => void): () => void {
  steps.add(step);
  start();
  return () => {
    if (steps.delete(step)) close();
  };
}

/**
 * Step a crew's sparks with the flames, and hand each to `draw` on every frame one of them
 * moves. Like a rig a crew is drawn in one place: the last to ask has it.
 */
export function attachCrew(crew: SparkCrew, draw: (spark: Spark) => void): () => void {
  crews.set(crew, draw);
  const mute = crew.listen(start);
  start();
  return () => {
    mute();
    if (crews.get(crew) !== draw) return;
    crews.delete(crew);
    close();
  };
}

/**
 * Draw a rig on an SVG of the flame's art (FlameArt), at once and then on every frame
 * it moves. A rig is drawn in one place and an SVG draws one rig: attaching takes both
 * from wherever they were, and the pose carries on. Returns a release that does
 * nothing once the rig has moved on.
 */
export function attachRig(rig: EmberRig, svg: SVGSVGElement): () => void {
  acts.get(rig)?.release();
  for (const other of [...acts.values()]) if (other.view.svg === svg) other.release();
  const view = new FlameView(svg);
  const act: Act = { rig, view, fresh: false, release: () => undefined };
  const mute = rig.listen(() => {
    view.mark(rig.gesture);
    rouse(act);
  });
  act.release = () => {
    if (acts.get(rig) !== act) return;
    acts.delete(rig);
    mute();
    view.mark(null);
    close();
  };
  acts.set(rig, act);
  view.mark(rig.gesture);
  view.draw(rig);
  start();
  return act.release;
}
