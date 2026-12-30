/**
 * MissedCloses (internal/api/window_missed.go): each dialog.close for a window without a stream is
 * kept, and sent again once that window's stream joins. A resumed events stream replays no intent,
 * so a window that was away when its question or dialog ended would come back to a dialog whose
 * answer goes nowhere: told again, it closes it with a word of why. At most 16 windows of 32 each.
 */
import type { MockClients } from "./clients";

interface Intent {
  intent?: { case?: string; value?: unknown };
}

export class MissedCloses<I extends Intent> {
  private readonly byWindow = new Map<string, I[]>();

  /** `send` publishes an intent as it is, past this. */
  constructor(private readonly clients: MockClients, private readonly send: (intent: I) => void) {
    void (async () => {
      const changes = clients.changes.subscribe(new AbortController().signal);
      while (!(await changes.next()).done) this.flush();
    })();
  }

  /** Emit's side: keeps a dialog.close for a window that has no stream now. */
  saw(intent: I): void {
    if (intent.intent?.case !== "showView") return;
    const view = intent.intent.value as { name?: string; params?: Record<string, string> };
    const window = view.params?.window ?? "";
    if (view.name !== "dialog.close" || window === "" || this.clients.front().includes(window)) return;
    const kept = this.byWindow.get(window);
    if (!kept) {
      if (this.byWindow.size >= 16) this.byWindow.delete(this.byWindow.keys().next().value ?? "");
      this.byWindow.set(window, [intent]);
      return;
    }
    if (kept.length >= 32) kept.shift();
    kept.push(intent);
  }

  /** Sends each window that has a stream again what it missed. */
  private flush(): void {
    for (const window of this.clients.front()) {
      const kept = this.byWindow.get(window);
      if (!kept) continue;
      this.byWindow.delete(window);
      for (const intent of kept) this.send(intent);
    }
  }
}
