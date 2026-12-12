interface Subscription {
  start: () => () => void;
  stop?: (() => void) | undefined;
  hide?: (() => void) | undefined;
}

// The document keeps its subscription IDs. Pausing tears down only the
// data feeds. The separate surface watch still observes revocation and
// package replacement. A new subscription requested while hidden waits
// until the tab is shown, even during the grace period.
export class PageStreams {
  private entries = new Set<Subscription>();
  private timer?: ReturnType<typeof setTimeout> | undefined;
  hidden = false;

  subscribe(start: Subscription["start"], hide?: () => void) {
    const entry: Subscription = { start, hide };
    this.entries.add(entry);
    if (!this.hidden) entry.stop = start();
    return () => {
      if (this.entries.delete(entry)) entry.stop?.();
    };
  }

  setHidden(hidden: boolean, graceMs: number) {
    if (this.hidden === hidden) return;
    this.hidden = hidden;
    clearTimeout(this.timer);
    if (!hidden) {
      for (const entry of this.entries) entry.stop ??= entry.start();
      return;
    }
    for (const entry of this.entries) entry.hide?.();
    const pause = () => {
      for (const entry of this.entries) {
        entry.stop?.();
        entry.stop = undefined;
      }
    };
    if (graceMs > 0) this.timer = setTimeout(pause, graceMs);
    else pause();
  }

  dispose() {
    clearTimeout(this.timer);
    for (const entry of this.entries) entry.stop?.();
    this.entries.clear();
    this.hidden = false;
  }
}
