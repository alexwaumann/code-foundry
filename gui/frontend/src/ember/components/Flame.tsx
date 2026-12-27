import { useLayoutEffect, useRef, useState, type Ref } from "react";
import type { FlameState } from "@/ember/lib/ember";
import { cn } from "@/lib/utils";
import { FlameArt } from "./FlameArt";
import { EmberRig } from "./rig/rig";
import { attachRig } from "./rig/stage";
import "./ember.css";

export type FlameSize = "pane" | "row" | "header" | "nav" | "hero" | "rail" | "setting" | "composer" | "air";

interface FlameProps {
  ref?: Ref<HTMLSpanElement>;
  state: FlameState;
  size: FlameSize;
  className?: string;
  /** Hold still: one frame of the status, and no time spent on it after. */
  still?: boolean;
  asleep?: boolean;
  /** Come up from behind what stands in front, each time this turns true. */
  peek?: boolean;
  /** The rig to draw, for a flame that others play on. Otherwise it has its own. */
  rig?: EmberRig;
}

/** Ember is decorative. Its row, tooltip or header carries the actual status. */
export function Flame({ ref, state, size, className, still = false, asleep = false, peek = false, rig: given }: FlameProps) {
  const status = asleep ? "asleep" : state;
  const [own] = useState(() => given ?? new EmberRig({ status, still }));
  const rig = given ?? own;
  const art = useRef<SVGSVGElement>(null);

  // The orders come before the first drawing, so a peek never shows the flame it starts without.
  useLayoutEffect(() => { rig.freeze(still); }, [rig, still]);
  useLayoutEffect(() => { rig.become(status); }, [rig, status]);
  useLayoutEffect(() => { if (peek) rig.peek(); }, [rig, peek]);
  useLayoutEffect(() => art.current ? attachRig(rig, art.current) : undefined, [rig, still]);

  return (
    <span
      ref={ref}
      className={cn("cf-flame", className)}
      data-size={size}
      data-state={state}
      data-still={still || undefined}
      data-asleep={asleep || undefined}
      data-testid="ember-flame"
      aria-hidden
      onPointerEnter={size === "setting" && !asleep ? () => { rig.play("hello"); } : undefined}
    >
      <FlameArt ref={art} plain={still} />
    </span>
  );
}

/** The switch owns the sleeping pose. */
export function SettingFlame({ enabled }: { enabled: boolean }) {
  return <span className="cf-ember-switch" aria-hidden><Flame state="idle" size="setting" asleep={!enabled} /></span>;
}
