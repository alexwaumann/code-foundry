import { useLayoutEffect, useRef } from "react";
import type { FlameState } from "@/ember/lib/ember";
import { useFlameState, useShownEmberThreadId } from "@/ember/stores/ember";
import { Flame } from "../Flame";
import { SparkArts } from "../EmberSparks";
import { EmberLife } from "../LiveFlame";
import { emberCrew, emberRig, enterLayer, useEmberInAir, useSparksInAir } from "./ember";

/**
 * The layer Ember flies on, over the sidebar and the panes and under every menu and
 * dialog. It is also where Ember's life goes on whichever place it is in: what it does
 * by itself, at work or for a finished board, has one source in the window.
 */
export function EmberAir() {
  const threadId = useShownEmberThreadId();
  return threadId ? <Air threadId={threadId} /> : null;
}

function Air({ threadId }: { threadId: string }) {
  const state = useFlameState(threadId);
  const el = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLSpanElement>(null);
  const feet = useRef<HTMLSpanElement>(null);
  const trail = useRef<SVGSVGElement>(null);
  useLayoutEffect(() => el.current && body.current && feet.current && trail.current
    ? enterLayer({ el: el.current, body: body.current, feet: feet.current, trail: trail.current }) : undefined, []);
  return (
    <div ref={el} className="cf-ember-air" data-testid="ember-air" aria-hidden>
      <EmberLife rig={emberRig} crew={emberCrew} state={state} />
      <svg ref={trail} />
      <span ref={body} className="body"><InAir state={state} /></span>
      <span ref={feet} className="feet"><SparksInAir /></span>
    </div>
  );
}

function InAir({ state }: { state: FlameState }) {
  return useEmberInAir() ? <Flame rig={emberRig} state={state} size="air" /> : null;
}

function SparksInAir() {
  return useSparksInAir() ? <SparkArts crew={emberCrew} /> : null;
}
