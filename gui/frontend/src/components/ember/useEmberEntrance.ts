import { useCallback, useLayoutEffect, useRef } from "react";

/** Measure both ends in the same commit. Reading the perch as it detaches
 * avoids stale coordinates after the user resizes a pane or pastes a draft. */
export function useEmberEntrance(threadId: string, inChat: boolean) {
  const from = useRef<DOMRect | null>(null);
  const perch = useCallback((el: HTMLSpanElement | null) => {
    if (!el) return;
    return () => {
      from.current = el.getBoundingClientRect();
    };
  }, []);
  const landing = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const start = from.current;
    from.current = null;
    const slot = landing.current;
    const flame = slot?.firstElementChild;
    if (!inChat || !start?.width || !slot || !flame) return;
    const end = slot.getBoundingClientRect();
    if (!end.width) return;
    const zoom = end.width / slot.offsetWidth;
    const x = (start.left + start.width / 2 - end.left - end.width / 2) / zoom;
    const y = (start.top + start.height / 2 - end.top - end.height / 2) / zoom;
    if (y < 50) return;
    const scale = start.width / end.width;
    const arc = Math.min(36, y * .12);
    const pose = (dx: number, dy: number, sx: number, sy: number, tilt: number, offset: number) => ({
      transform: `translate(${String(dx)}px, ${String(dy)}px) scale(${String(sx)}, ${String(sy)}) rotate(${String(tilt)}deg)`, offset,
    });
    const flight = flame.animate([
      pose(x, y, scale, scale, 0, 0),
      pose(x - 2, y + 7, scale * 1.06, scale * .84, 0, .14),
      pose(x + arc, y * .54, scale * .7, scale * .78, -8, .4),
      pose(4, Math.min(38, y * .22), 1.38, 1.48, -6, .65),
      pose(-3, -3, 1.08, 1.08, -8, .85),
      pose(0, 0, 1, 1, 0, 1),
    ], { duration: 575, easing: "ease-in-out" });

    const trail = [0, 8, 19, arc, arc * .6, -x * .32].map((dx, i) => {
      const spark = document.createElement("i");
      spark.style.left = `${String(x + dx + slot.offsetWidth / 2 - 2)}px`;
      spark.style.top = `${String(y * (1 - i * .117) + slot.offsetHeight * .64)}px`;
      slot.append(spark);
      spark.animate([
        { opacity: 0, transform: "scale(.1)" },
        { opacity: .92, transform: "scale(1)" },
        { opacity: 0, transform: "translate(-7px, 8px) scale(.2)" },
      ], { duration: 365, delay: 85 + i * 55, fill: "both" }).onfinish = () => {
        spark.remove();
      };
      return spark;
    });
    return () => {
      flight.cancel();
      for (const spark of trail) spark.remove();
    };
  }, [inChat, threadId]);
  return { perch, landing };
}
