import { useLayoutEffect, useRef } from "react";
import type { FlameState } from "@/lib/ember";
import { useFlameState, useShownEmberThreadId } from "@/stores/ember";
import { Flame } from "../Flame";
import { EmberLife } from "../LiveFlame";
import { emberRig, enterLayer, useEmberInAir } from "./ember";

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
  const trail = useRef<SVGSVGElement>(null);
  useLayoutEffect(() => el.current && body.current && trail.current
    ? enterLayer({ el: el.current, body: body.current, trail: trail.current }) : undefined, []);
  return (
    <div ref={el} className="cf-ember-air" data-testid="ember-air" aria-hidden>
      <EmberLife rig={emberRig} state={state} />
      <svg ref={trail} />
      <span ref={body} className="body"><InAir state={state} /></span>
    </div>
  );
}

function InAir({ state }: { state: FlameState }) {
  return useEmberInAir() ? <Flame rig={emberRig} state={state} size="air" /> : null;
}
