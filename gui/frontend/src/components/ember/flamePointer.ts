import type { Cue } from "./rig/gestures";
import { toward } from "./rig/pose";
import type { EmberRig } from "./rig/rig";

/** This many taps inside this long are too many. */
const POKES = 5;
const POKED_WITHIN = 1500;

/** Follow the pointer near the flame, even before it crosses the flame itself.
 * Only the live icon listens. Never take capture or cancel a row's click. */
export function watchFlamePointer(el: HTMLElement, rig: EmberRig, react: (kind: "hello" | "pet" | "boop" | "dizzy", cue?: Partial<Cue>) => void) {
  let frame = 0;
  let forget = 0;
  let lastStroke = 0;
  let from = 0;
  let direction = 0;
  let taps: number[] = [];

  function reset() {
    cancelAnimationFrame(frame);
    clearTimeout(forget);
    rig.look(null);
    lastStroke = 0;
    direction = 0;
  }

  function move(event: PointerEvent) {
    // Even a quick swipe counts. Sample the direction on the flame itself,
    // leaving the more expensive proximity check to the next painted frame.
    if (event.target === el && el.clientWidth) {
      const x = event.offsetX / el.clientWidth;
      const now = performance.now();
      if (!lastStroke || now - lastStroke > 500) {
        direction = 0;
        from = x;
      } else if (Math.abs(x - from) >= .3) {
        const next = Math.sign(x - from);
        if (direction && direction !== next) react("pet");
        direction = next;
        from = x;
      }
      lastStroke = now;
    }
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      const box = el.getBoundingClientRect();
      const distance = Math.hypot(event.clientX - box.left - box.width / 2, event.clientY - box.top - box.height / 2);
      if (!box.width || distance > box.width / 2 + 84) {
        if (rig.looking) reset();
        return;
      }
      rig.look(toward(box, { x: event.clientX, y: event.clientY }));
      clearTimeout(forget);
      forget = window.setTimeout(reset, 1150);
    });
  }

  const hello = () => { react("hello"); };
  const tap = (e: PointerEvent) => {
    if (e.button !== 0) return;
    const now = performance.now();
    taps = [...taps.filter((at) => now - at < POKED_WITHIN), now];
    const count = taps.length;
    if (count >= POKES) taps = [];
    react(count >= POKES ? "dizzy" : "boop", { side: count % 2 ? 1 : -1, count });
  };
  el.addEventListener("pointerenter", hello);
  el.addEventListener("pointerdown", tap);
  document.addEventListener("pointermove", move, { passive: true });
  document.addEventListener("pointerleave", reset);
  window.addEventListener("blur", reset);
  return () => {
    reset();
    el.removeEventListener("pointerenter", hello);
    el.removeEventListener("pointerdown", tap);
    document.removeEventListener("pointermove", move);
    document.removeEventListener("pointerleave", reset);
    window.removeEventListener("blur", reset);
  };
}
