import { useId, useLayoutEffect, useRef } from "react";
import type { FlameState } from "@/lib/ember";
import { useShellPane } from "@/shell/paneContext";
import type { FlameSize } from "../Flame";
import { LiveFlame } from "../LiveFlame";
import { Coals } from "./Coals";
import { emberRig, enterPlace, focusPlace, useEmberHere, useEmberNear } from "./ember";
import { isHome, type PlaceName } from "./places";

/**
 * A place the one Ember can live in (places.ts says when it wants to). It keeps its
 * room whether Ember is in or out. A place in the sidebar shows coals meanwhile.
 */
export function EmberPlace({ name, size, state }: { name: PlaceName; size: FlameSize; state: FlameState }) {
  const id = useId();
  const room = useRef<HTMLSpanElement>(null);
  const focused = useShellPane()?.focused ?? true;
  const here = useEmberHere(id);
  const near = useEmberNear(id);
  useLayoutEffect(() => room.current ? enterPlace({ id, name, el: room.current, focused: false }) : undefined, [id, name]);
  useLayoutEffect(() => { focusPlace(id, focused); }, [id, focused]);
  return (
    <span ref={room} className="cf-ember-place" data-size={size} data-place={name} data-testid="ember-place" aria-hidden>
      {isHome(name) && <Coals lit={!here && !near} />}
      {here && <LiveFlame rig={emberRig} state={state} size={size} />}
    </span>
  );
}
