import { useId, useLayoutEffect, useRef, type RefObject } from "react";
import type { FlameState } from "@/ember/lib/ember";
import { useShellPane } from "@/shell/paneContext";
import type { FlameSize } from "../Flame";
import { SparkArts, SparkFlights } from "../EmberSparks";
import { LiveFlame } from "../LiveFlame";
import { Coals } from "./Coals";
import { emberCrew, emberRig, enterPlace, focusPlace, useEmberHere, useEmberNear, useEmberOut, useSparksApart } from "./ember";
import { isHome, type PlaceName } from "./places";

/**
 * A place the one Ember can live in (places.ts says when it wants to). It keeps its
 * room whether Ember is in or out. A place in the sidebar shows coals meanwhile.
 * So does its chat's header while Ember is only down at the composer, and there its sparks
 * stay. Anywhere else they are where it is. `count` is a number on screen that stands for them there.
 */
export function EmberPlace({ id: given, name, size, state, count }: {
  id?: string; name: PlaceName; size: FlameSize; state: FlameState; count?: RefObject<HTMLElement | null>;
}) {
  const own = useId();
  const id = given ?? own;
  const room = useRef<HTMLSpanElement>(null);
  const focused = useShellPane()?.focused ?? true;
  const here = useEmberHere(id);
  const near = useEmberNear(id);
  const out = useEmberOut(id);
  const apart = useSparksApart();
  useLayoutEffect(() => room.current ? enterPlace({ id, name, el: room.current, focused: false }) : undefined, [id, name]);
  useLayoutEffect(() => { focusPlace(id, focused); }, [id, focused]);
  return (
    <span ref={room} className="cf-ember-place" data-size={size} data-place={name} data-testid="ember-place" aria-hidden>
      {(isHome(name) || name === "header") && <Coals lit={!here && !near && (out || isHome(name))} />}
      {here && <LiveFlame rig={emberRig} state={state} size={size} />}
      {name === "header" ? (here || out) && <SparkArts crew={emberCrew} /> : here && !apart && <SparkFlights crew={emberCrew} count={count} />}
    </span>
  );
}
