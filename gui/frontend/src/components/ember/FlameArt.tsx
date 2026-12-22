import { useId, type Ref } from "react";
import { MOTE_SLOTS } from "./rig/motes";

const eye = { y: 41, width: 6.4, height: 12, rx: 3.2 };
const swirl = "q1.5 -2 2.6 0q0 3.4 -3 3q-4 -1 -3.2 -4.6q1.8 -4.2 6 -2.8";
/** Not drawn until a pose brings it out. */
const hidden = { opacity: 0 };

/**
 * Ember's art at rest, with a name on every part that moves (rig/view.ts writes to
 * them). `plain` leaves out what only a gesture shows, for a flame that holds still.
 */
export function FlameArt({ ref, plain = false }: { ref?: Ref<SVGSVGElement>; plain?: boolean }) {
  const id = useId();
  const core = `url(#${id}-core)`;
  const slots = plain ? 0 : MOTE_SLOTS;
  return (
    <svg ref={ref} viewBox="0 0 64 72">
      <defs>
        <linearGradient id={`${id}-fire`} x2="0" y2="1">
          <stop stopColor="var(--cf-flame-tip)" />
          <stop offset=".46" stopColor="var(--cf-flame-orange)" />
          <stop offset="1" stopColor="var(--cf-flame-red)" />
        </linearGradient>
        <linearGradient id={`${id}-core`} x2="0" y2="1">
          <stop stopColor="var(--cf-flame-light)" />
          <stop offset=".54" stopColor="var(--cf-flame-gold)" />
          <stop offset="1" stopColor="var(--cf-flame-orange)" />
        </linearGradient>
        <radialGradient id={`${id}-coal`} cx=".5" cy=".24" r=".8">
          <stop stopColor="var(--cf-flame-ink)" />
          <stop offset="1" stopColor="var(--cf-flame-coal)" />
        </radialGradient>
        <radialGradient id={`${id}-glow`}>
          <stop stopColor="var(--cf-flame-orange)" />
          <stop offset="1" stopColor="var(--cf-flame-orange)" stopOpacity="0" />
        </radialGradient>
      </defs>
      <ellipse data-part="glow" cx="32" cy="40" rx="52" ry="50" fill={`url(#${id}-glow)`} opacity=".2" />
      <g data-part="sprite" className="sprite">
        <path data-part="fire" fill={`url(#${id}-fire)`} />
        <path data-part="core" fill={core} />
        <g data-part="face">
          <path fill={`url(#${id}-coal)`} d="M11 48C11 38 20 34 32 34S53 38 53 48S44 61 32 61S11 58 11 48Z" />
          <g data-part="cheeks" className="cheeks">
            <ellipse cx="17.7" cy="53.2" rx="2.1" ry="1.3" />
            <ellipse cx="46.3" cy="53.2" rx="2.1" ry="1.3" />
          </g>
          <g data-part="command" className="command line" {...hidden}>
            <path d="M21 41.5 28 47.5 21 53.5" />
            <path data-part="cursor" className="cursor" d="M34 53.5H43" />
          </g>
          <g data-part="gaze" className="gaze">
            <rect data-part="eyeL" x="21" {...eye} />
            <rect data-part="eyeR" x="36.6" {...eye} />
            {!plain && (
              <>
                <path data-part="smile" className="smile line" d="M20 49Q24 40 28 49M36 49Q40 40 44 49" {...hidden} />
                <path data-part="squint" className="squint line" d="M21 42L27 46L21 50M43 42L37 46L43 50" {...hidden} />
                <g data-part="swirls" className="swirls line" {...hidden}>
                  <path data-part="swirlL" d={`M24.2 47${swirl}`} />
                  <path data-part="swirlR" d={`M39.8 47${swirl}`} />
                </g>
              </>
            )}
          </g>
          {!plain && <ellipse data-part="mouth" className="mouth" cx="32" cy="54" rx="7" ry="6.4" {...hidden} />}
        </g>
      </g>
      <g className="thought">
        <circle data-part="dot0" cx="47" cy="5" r="3" {...hidden} />
        <circle data-part="dot1" cx="56.5" cy="1" r="3.5" {...hidden} />
        <circle data-part="dot2" cx="67" cy="-3" r="4" {...hidden} />
      </g>
      <g data-part="call" className="call" {...hidden}>
        <path d="M61 2A5 5 0 0 1 71 4L66 14C65 17 60 16 60 13Z" />
        <circle cx="61" cy="22" r="3.7" />
      </g>
      {!plain && (
        <>
          <g className="doze">
            <path data-part="z0" d="M45.7 18.3H53.4L45.7 25.9H53.4" {...hidden} />
            <path data-part="z1" d="M57.9 4.6H68.6L57.9 15.2H68.6" {...hidden} />
          </g>
          <g data-part="desk" className="keyboard" {...hidden}>
            <rect x="1" y="62" width="62" height="12" rx="4" fill="var(--cf-flame-ink)" />
            <path d="M2 67 5 61Q6 59 9 59H55Q58 59 59 61L62 67Q63 71 59 71H5Q1 71 2 67Z" fill="var(--cf-flame-coal)" />
            <path d="M7 63H57M5 67H20M43 67H53" stroke="var(--cf-flame-eye)" strokeWidth="2.8" strokeDasharray="5 2" opacity=".64" />
            <path d="M23 67H41" stroke="var(--cf-flame-eye)" strokeWidth="2.8" />
            <path d="M54 67H59" stroke="var(--cf-flame-tip)" strokeWidth="3" />
          </g>
          <g fill={core} stroke="var(--cf-flame-orange)" strokeWidth="1.5">
            <ellipse data-part="left" className="paw" cx="17" cy="62" rx="6.5" ry="5.4" {...hidden} />
            <ellipse data-part="right" className="paw" cx="47" cy="62" rx="6.5" ry="5.4" {...hidden} />
          </g>
          <g data-part="helper" className="helper" {...hidden}>
            <path d="M-9 1Q-9 -3 -6 -7L-5 -4Q0 -7 0 -14Q6 -10 5 -5L7 -7Q12 2 7 6Q4 9 0 9Q-9 9 -9 1" fill="var(--cf-flame-orange)" />
            <path d="M-7 2Q-7 -1 -4 -3L-3 -1Q1 -4 1 -7Q7 -1 7 3Q7 7 0 7Q-7 7 -7 2" fill={core} />
            <path d="M-2.8 0V2M2.8 0V2" stroke="var(--cf-flame-ink)" strokeWidth="2.2" strokeLinecap="round" />
          </g>
        </>
      )}
      {Array.from({ length: slots }, (_, i) => <path key={i} className="mote" {...hidden} />)}
    </svg>
  );
}
