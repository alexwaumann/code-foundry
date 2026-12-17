import type { Ref } from "react";
import { useViewsStore } from "@/stores/views";
import { LiveFlame } from "./LiveFlame";

/** The welcome takes no space in the dock. Its hands rest on the composer's
 * top edge, so the editor can grow and the timeline keeps its usual inset. */
export function EmberWelcome({ perch, active, reset }: { perch: Ref<HTMLSpanElement>; active: boolean; reset?: boolean }) {
  const hidden = useViewsStore((s) => s.settingsOpen);
  return (
    <div className="cf-ember-welcome">
      <div className="intro" data-testid="ember-empty">
        <span ref={perch} className="perch" aria-hidden>
          <i /><i /><i />
          <LiveFlame state="idle" size="hero" active={active && !hidden} className={reset && active && !hidden ? "cf-ember-peek" : ""} />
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
