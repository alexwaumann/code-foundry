import type { Ref } from "react";
import { Flame } from "./Flame";

/** The welcome takes no space in the dock. Its hands rest on the composer's
 * top edge, so the editor can grow and the timeline keeps its usual inset. */
export function EmberWelcome({ perch, active }: { perch: Ref<HTMLSpanElement>; active: boolean }) {
  return (
    <div className="cf-ember-welcome">
      <div className="intro" data-testid="ember-empty">
        <span ref={perch} className="perch" aria-hidden>
          <i /><i /><i />
          <Flame state="idle" size="hero" still={!active} />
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
