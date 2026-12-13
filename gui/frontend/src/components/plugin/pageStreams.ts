interface Subscription {
  start: () => () => void;
  stop?: (() => void) | undefined;
  hide?: (() => void) | undefined;
}

// The document keeps its subscription IDs. Pausing tears down only the
// data feeds. The separate surface watch still observes revocation and
// package replacement. During ordinary grace only existing watches run.
// An active background tab can also attach new read-only feeds.
export class PageStreams {
  private entries = new Set<Subscription>();
  private timer?: ReturnType<typeof setTimeout> | undefined;
  hidden = false;
  private active: boolean | undefined;

  subscribe(start: Subscription["start"], hide?: () => void) {
    const entry: Subscription = { start, hide };
    this.entries.add(entry);
    if (!this.hidden || this.active) entry.stop = start();
    return () => {
      if (this.entries.delete(entry)) entry.stop?.();
    };
  }

  setHidden(hidden: boolean, graceMs: number, active?: boolean) {
    if (this.hidden === hidden && this.active === active) return;
    const hiding = hidden && !this.hidden;
    this.hidden = hidden;
    this.active = active;
    clearTimeout(this.timer);
    if (hiding) for (const entry of this.entries) entry.hide?.();
    if (!hidden || active) {
      for (const entry of this.entries) entry.stop ??= entry.start();
      return;
    }
    const pause = () => {
      for (const entry of this.entries) {
        entry.stop?.();
        entry.stop = undefined;
      }
    };
    if (active === undefined && graceMs > 0) this.timer = setTimeout(pause, graceMs);
    else pause();
  }

  dispose() {
    clearTimeout(this.timer);
    for (const entry of this.entries) entry.stop?.();
    this.entries.clear();
    this.hidden = false;
    this.active = undefined;
  }
}
