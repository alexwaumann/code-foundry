import { useLayoutEffect, useRef } from "react";
import type { FlameState } from "@/ember/lib/ember";
import { useViewsStore } from "@/stores/views";
import { emberRig } from "./place/ember";
import { EmberPlace } from "./place/EmberPlace";

/** The welcome takes no space in the dock. Its hands rest on the composer's
 * top edge, so the editor can grow and the timeline keeps its usual inset. */
export function EmberWelcome({ state, reset }: { state: FlameState; reset?: boolean }) {
  const perch = useRef<HTMLSpanElement>(null);
  const hidden = useViewsStore((s) => s.settingsOpen);
  // A reset is made in the settings, over the chat. Ember comes up again as they close.
  const covered = useRef(hidden);
  useLayoutEffect(() => {
    if (covered.current && !hidden && reset && perch.current?.querySelector(".cf-flame")) emberRig.peek();
    covered.current = hidden;
  }, [hidden, reset]);
  return (
    <div className="cf-ember-welcome">
      <div className="intro" data-testid="ember-empty">
        <span ref={perch} className="perch" aria-hidden>
          <i /><i /><i />
          <EmberPlace name="perch" size="hero" state={state} />
          <span className="hands" />
        </span>
        <div className="text-center">
          <p className="text-title tracking-tight text-balance">What should we tackle?</p>
          <p className="mt-1 text-caption text-pretty text-cf-text-muted">I’ll plan the work, start threads, and report back here.</p>
        </div>
      </div>
    </div>
  );
}
