import { useId } from "react";
import type { FlameState } from "@/lib/ember";
import type { Celebration } from "@/lib/emberFinish";
import { cn } from "@/lib/utils";
import "./ember.css";

export type FlameSize = "pane" | "row" | "header" | "nav" | "hero" | "rail" | "setting";

// WebKit interpolates matching Bézier segments between poses. The lower
// curves stay fixed around the face while the two layers curl in succession.
type Poses = readonly [string, string, string, string];
const BASE = "C61 59 49 68 32 68C15 68 3 59 3 43Z";
const FIRE: Poses = [
  "M3 43C3 32 11 27 9 17C15 19 17 24 17 27C19 15 35 14 36 2C46 9 45 19 43 25C48 24 50 20 51 17C52 26 61 32 61 43" + BASE,
  "M3 43C3 31 12 24 7 13C14 15 17 21 18 25C19 17 28 14 26 5C38 7 44 17 42 27C47 26 51 24 53 20C51 30 61 31 61 43" + BASE,
  "M3 43C3 34 10 29 10 20C14 22 16 26 16 29C21 14 32 9 32 0C43 7 42 15 41 22C46 21 48 17 47 13C55 19 61 34 61 43" + BASE,
  "M3 43C3 30 12 25 11 16C16 20 16 23 17 26C20 16 39 16 41 6C47 14 45 22 43 27C48 26 52 22 52 17C54 27 61 31 61 43" + BASE,
];
const RIM = "C57 58 45 65 32 65S7 58 7 47Z";
const CORE: Poses = [
  "M7 47C7 32 28 31 34 15C37 20 37 25 35 29C40 29 44 28 47 27C47 34 57 35 57 47" + RIM,
  "M7 47C7 34 21 31 27 16C33 20 35 25 34 29C39 30 45 30 48 28C48 35 57 36 57 47" + RIM,
  "M7 47C7 36 22 31 29 12C35 17 35 23 33 27C38 27 43 26 45 23C45 34 57 34 57 47" + RIM,
  "M7 47C7 33 24 32 32 18C36 23 36 26 34 30C39 30 45 30 48 28C48 34 57 36 57 47" + RIM,
];

function Plume({ poses, fill, duration }: { poses: Poses; fill: string; duration: string | null }) {
  return (
    <path fill={fill} d={poses[0]}>
      {duration && (
        <animate
          attributeName="d"
          values={[...poses, poses[0]].join(";")}
          dur={duration}
          repeatCount="indefinite"
          calcMode="spline"
          keyTimes="0;.28;.52;.8;1"
          keySplines=".4 0 .6 1;.4 0 .6 1;.4 0 .6 1;.4 0 .6 1"
        />
      )}
    </path>
  );
}

function Signals({ state }: { state: FlameState }) {
  switch (state) {
    case "idle":
      return <path className="cinder" d="M17 14Q10 12 17 4Q22 13 17 14Z" />;
    case "thinking":
      return (
        <g className="thought">
          <circle cx="47" cy="5" r="3" />
          <circle cx="56.5" cy="3" r="3.5" />
          <circle cx="67" cy="1" r="4" />
        </g>
      );
    case "working":
      return (
        <g className="sparks">
          <path d="M6 33Q-1 32 0 21Q9 26 6 33Z" />
          <path d="M57 34Q54 27 65 23Q65 33 57 34Z" />
          <path d="M14 19Q8 17 10 8Q18 14 14 19Z" />
        </g>
      );
    case "attention":
      return (
        <g className="call">
          <path d="M61 2A5 5 0 0 1 71 4L66 14C65 17 60 16 60 13Z" />
          <circle cx="61" cy="22" r="3.7" />
        </g>
      );
  }
}

const STAR = "M0 -11Q1 -1 9 0Q1 1 0 11Q-1 1 -9 0Q-1 -1 0 -11Z";

function Confetti({ kind }: { kind: Celebration }) {
  if (kind === "heart") {
    return <path className="heart" d="M56 18C53 14 40 8 43 0C45 -6 53 -6 56 0C59 -6 67 -6 69 0C72 8 59 14 56 18Z" />;
  }
  if (kind === "twirl") {
    return (
      <g className="orbit">
        <path fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" d="M-5 52C-5 74 56 58 70 22" />
        <path d={STAR} transform="translate(70 22)" />
      </g>
    );
  }
  return (
    <g className="burst">
      <path d={STAR} transform="translate(-2 23)" />
      <path d={STAR} transform="translate(28 -7)" />
      <path d={STAR} transform="translate(65 14)" />
    </g>
  );
}

interface FlameProps {
  state: FlameState;
  size: FlameSize;
  className?: string;
  still?: boolean;
  asleep?: boolean;
  celebration?: Celebration | null;
  onCelebrated?: () => void;
}

/** Ember is decorative. Its row, tooltip or header carries the actual status. */
export function Flame({ state, size, className, still = false, asleep = false, celebration, onCelebrated }: FlameProps) {
  const id = useId();
  const duration = still || asleep ? null : state === "working" ? "1.2s" : "2.8s";
  return (
    <span
      className={cn("cf-flame", className)}
      data-size={size}
      data-state={state}
      data-still={still || undefined}
      data-asleep={asleep || undefined}
      data-celebration={celebration}
      data-testid="ember-flame"
      aria-hidden
    >
      <svg viewBox="0 0 64 72">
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
        </defs>
        <g
          className="sprite"
          onAnimationEnd={(event) => {
            if (event.target === event.currentTarget && celebration) onCelebrated?.();
          }}
        >
          <Plume poses={FIRE} fill={`url(#${id}-fire)`} duration={duration} />
          <Plume poses={CORE} fill={`url(#${id}-core)`} duration={duration} />
          <g className="face">
            <path fill={`url(#${id}-coal)`} d="M11 48C11 38 20 34 32 34S53 38 53 48S44 61 32 61S11 58 11 48Z" />
            <g className="expression">
              {state === "working" ? (
                <g className="command">
                  <path d="M21 41.5 28 47.5 21 53.5" />
                  <path d="M34 53.5H43" />
                </g>
              ) : (
                <>
                  <g className="cheeks">
                    <ellipse cx="17.7" cy="53.2" rx="2.1" ry="1.3" />
                    <ellipse cx="46.3" cy="53.2" rx="2.1" ry="1.3" />
                  </g>
                  <g className="gaze">
                    <g className="eyes">
                      <rect x="21" y="41" width="6.4" height="12" rx="3.2" />
                      <rect x="36.6" y="41" width="6.4" height="12" rx="3.2" />
                    </g>
                  </g>
                </>
              )}
            </g>
            <path className="smile" d="M20 49Q24 40 28 49M36 49Q40 40 44 49" />
          </g>
        </g>
        {celebration ? <Confetti kind={celebration} /> : <Signals state={state} />}
        <path className="glint" d="M2 -4Q3 5 10 6Q3 7 2 16Q1 7 -6 6Q1 5 2 -4Z" />
      </svg>
    </span>
  );
}

/** The switch owns the sleeping pose. The small Zs stay upright as Ember curls up. */
export function SettingFlame({ enabled }: { enabled: boolean }) {
  return (
    <span className="cf-ember-switch" aria-hidden>
      <Flame state="idle" size="setting" asleep={!enabled} />
      <svg className="doze" width="19" height="19" viewBox="0 0 19 19" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <path d="M2 11H7L2 16H7" />
        <path d="M10 2H17L10 9H17" />
      </svg>
    </span>
  );
}
