import { isPageVisible, onVisibilityChange } from "@/api/stream";
import { toward } from "./pose";
import type { EmberRig } from "./rig";
import { FlameView } from "./view";

/** A frame that took longer than this is played as if it had not, so a pause never throws a spring. */
const LONGEST = .034;

interface Act { rig: EmberRig; view: FlameView; fresh: boolean; release: () => void }

/** What each rig is drawn on. One frame loop steps and draws them all. */
const acts = new Map<EmberRig, Act>();
let frame = 0;
let last = 0;
let ticking = false;
let unwatch: (() => void) | null = null;

function tick(now: number) {
  frame = 0;
  const dt = Math.min(LONGEST, Math.max(0, now - last) / 1000);
  last = now;
  ticking = true;
  for (const act of acts.values()) {
    const { rig, view } = act;
    if (!act.fresh && rig.resting) continue;
    act.fresh = false;
    const point = rig.watched?.();
    if (rig.watched) rig.look(point ? toward(view.svg.getBoundingClientRect(), point) : null);
    rig.step(dt);
    view.draw(rig);
  }
  ticking = false;
  wake();
}

/** The loop runs only while the page shows and some rig has somewhere to go. */
function wake() {
  if (frame || !isPageVisible()) return;
  for (const { rig, fresh } of acts.values()) {
    if (!fresh && rig.resting) continue;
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
    if (acts.size) return;
    cancelAnimationFrame(frame);
    frame = 0;
    unwatch?.();
    unwatch = null;
  };
  acts.set(rig, act);
  unwatch ??= onVisibilityChange((visible) => {
    if (!visible) {
      cancelAnimationFrame(frame);
      frame = 0;
    } else {
      last = performance.now();
      wake();
    }
  });
  view.mark(rig.gesture);
  view.draw(rig);
  if (!frame) last = performance.now();
  wake();
  return act.release;
}
