import { useLayoutEffect, useRef } from "react";

const cues = {
  reply: { duration: 220, frames: [{ transform: "translateY(0)" }, { transform: "translateY(2px)", offset: 0.45 }, { transform: "translateY(0)" }] },
  send: { duration: 90, frames: [{ transform: "translateY(0)" }, { transform: "translateY(-2px)", opacity: 0.65 }] },
};

/**
 * Play only on the edge, never for a state the view mounted with. The arrow stays in the
 * button through a quick send, so its acknowledgement can finish even if the RPC already did.
 */
export function useArrowCue(kind: keyof typeof cues, active: boolean) {
  const arrow = useRef<SVGSVGElement>(null);
  const wasActive = useRef(active);
  const playing = useRef<Animation | null>(null);
  useLayoutEffect(() => {
    const start = active && !wasActive.current;
    wasActive.current = active;
    const el = arrow.current;
    if (!start || !el || typeof el.animate !== "function") return;
    playing.current?.cancel();
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const { duration, frames } = cues[kind];
    playing.current = el.animate(frames, { duration, easing: "ease-out" });
  }, [active, kind]);
  return arrow;
}
