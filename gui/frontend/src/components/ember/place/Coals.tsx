import { useEffect, useId, useRef } from "react";
import { cn } from "@/lib/utils";
import { onFrame } from "../rig/stage";

/** What Ember leaves where it was: warm coals. They glow on the same clock as Ember, and only while they are lit. */
export function Coals({ lit = true, className }: { lit?: boolean; className?: string }) {
  const id = useId();
  const art = useRef<SVGSVGElement>(null);
  useEffect(() => {
    if (!lit) return;
    const hot = Array.from(art.current?.querySelectorAll("[data-hot]") ?? []);
    let t = 0;
    let shown = "";
    return onFrame((dt) => {
      t += dt;
      const glow = (.72 + .28 * Math.sin(t * 1.3)).toFixed(2);
      if (glow === shown) return;
      shown = glow;
      for (const el of hot) el.setAttribute("opacity", glow);
    });
  }, [lit]);
  return (
    <svg ref={art} viewBox="0 0 32 20" preserveAspectRatio="xMidYMax" className={cn("cf-ember-coals", className)} data-lit={lit || undefined} data-testid="ember-coals" aria-hidden>
      <defs>
        <radialGradient id={`${id}-glow`}>
          <stop stopColor="var(--cf-flame-orange)" stopOpacity=".95" />
          <stop offset=".55" stopColor="var(--cf-flame-orange)" stopOpacity=".7" />
          <stop offset="1" stopColor="var(--cf-flame-orange)" stopOpacity="0" />
        </radialGradient>
      </defs>
      <ellipse data-hot cx="16" cy="13.5" rx="20" ry="10.5" fill={`url(#${id}-glow)`} />
      <path className="ash" d="M3 18Q2 12 8 11Q14 11 13 18Z" />
      <path className="coal" d="M12 18Q10 9 17 8Q24 9 22 18Z" />
      <path className="ash" d="M20 18Q20 12 25 12Q31 13 29 18Z" />
      <path data-hot className="ember" d="M6 14L9 13M15 12L18 11.5L17 15M24 15L27 14.5" />
    </svg>
  );
}
