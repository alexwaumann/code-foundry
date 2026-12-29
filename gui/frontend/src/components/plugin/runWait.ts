import type { PageFailure } from "@/pagelib/result";
import type { SurfaceEntry } from "@/stores/pluginSurfaces";

/** How long a call of the page waits for its plugin's run to be back (PluginPageBody, HOLDS_TEXT). */
export const RUN_WAIT_MS = 10_000;

/**
 * What a page's surface entry says of its run, for its calls that wait (RunWaits): "" while it is
 * away or not live (SurfaceEntry.away), and else which run, binding and version it is. Pure.
 */
export function runOf(entry: SurfaceEntry | undefined): string {
  return entry && entry.error === null && entry.phase === "live" && !entry.away ? JSON.stringify([entry.instance, entry.page?.preferencesId ?? "", entry.version]) : "";
}

/**
 * The page's calls that wait for its run to be back. Each looks again after a render in which the
 * run changed (`look`), so that what it checks against is what the page has then: its binding and
 * version, or its end, which calls it off.
 */
export class RunWaits {
  private waits = new Set<() => void>();

  /**
   * Waits until `check` lets the call go (null) or refuses it, at most `ms`, after which `late`
   * says why it did not go. Undefined once `signal` ends it: the page called it off, or went. It
   * looks at once too, for a run that changed before the wait began.
   */
  wait(check: () => PageFailure<never> | null | "wait", late: () => PageFailure<never>, signal: AbortSignal, ms = RUN_WAIT_MS): Promise<PageFailure<never> | null | undefined> {
    return new Promise((resolve) => {
      const done = (result: PageFailure<never> | null | undefined) => {
        clearTimeout(timer);
        this.waits.delete(look);
        signal.removeEventListener("abort", abort);
        resolve(result);
      };
      const look = () => {
        const result = check();
        if (result !== "wait") done(result);
      };
      const abort = () => { done(undefined); };
      const timer = setTimeout(() => { done(late()); }, ms);
      this.waits.add(look);
      signal.addEventListener("abort", abort);
      if (signal.aborted) abort();
      else look();
    });
  }

  /** After a render in which the page's run changed (runOf). */
  look(): void {
    for (const look of [...this.waits]) look();
  }
}
