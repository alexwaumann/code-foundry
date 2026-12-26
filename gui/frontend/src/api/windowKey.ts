import { Events, Window } from "@wailsio/runtime";
import { inWails } from "@/lib/title";

/**
 * Whether this window is the key window, the one that keystrokes go to: what the daemon's
 * presence, the Dock's alerts and the waiting sockets mean by "focused".
 *
 * In a browser that is `document.hasFocus()`. In the app's window it is not: a page draws in
 * a web view of its own, and while it has the keyboard the shell's document has no focus
 * though the window is key, and hears no focus or blur when the user goes to another app and
 * back. There the native host says it, in its WindowFocus and WindowLostFocus events, each
 * window for itself.
 */

/** What a host tells of its window: the events of its key state, and that state now. */
export interface KeyHost {
  /** Calls `cb` with true when the window becomes key, false when it stops. Returns the unsubscribe. */
  onKey(cb: (key: boolean) => void): () => void;
  /** Whether the window is key now. */
  isKey(): Promise<boolean>;
}

/** The Wails window's host. */
const wailsHost: KeyHost = {
  onKey: (cb) => {
    const offFocus = Events.On(Events.Types.Common.WindowFocus, () => { cb(true); });
    const offLost = Events.On(Events.Types.Common.WindowLostFocus, () => { cb(false); });
    return () => {
      offFocus();
      offLost();
    };
  },
  isKey: () => Window.IsFocused(),
};

/** The host's word, once it has given one: until then, and with no host, the document says. */
let hostKey: boolean | null = null;
const listeners = new Set<() => void>();

function changed(): void {
  for (const cb of [...listeners]) cb();
}

/** Whether this window is key now (true outside a browser). */
export function isWindowKey(): boolean {
  if (typeof document === "undefined") return true;
  return hostKey ?? document.hasFocus();
}

/**
 * Calls `cb` when this window may have become key or stopped being key: the host's events
 * where there is one, and the window's focus and blur, which are all a browser has. `cb`
 * reads isWindowKey itself. Returns the unsubscribe function.
 */
export function onWindowKeyChange(cb: () => void): () => void {
  listeners.add(cb);
  if (typeof window !== "undefined") {
    window.addEventListener("focus", cb);
    window.addEventListener("blur", cb);
  }
  return () => {
    listeners.delete(cb);
    if (typeof window !== "undefined") {
      window.removeEventListener("focus", cb);
      window.removeEventListener("blur", cb);
    }
  };
}

/**
 * Follows the host's key state from now on (App, once). Without a host (a browser) there is
 * nothing to follow. Returns the stop function, after which the document says again.
 */
export function followWindowKey(host: KeyHost | null = inWails() ? wailsHost : null): () => void {
  if (!host) return () => undefined;
  // An event wins over the answer to the first question, which may have been asked before it.
  let heard = false;
  const stop = host.onKey((key) => {
    heard = true;
    if (hostKey === key) return;
    hostKey = key;
    changed();
  });
  host.isKey().then(
    (key) => {
      if (heard || hostKey === key) return;
      hostKey = key;
      changed();
    },
    () => undefined, // the document's word stands until an event
  );
  return () => {
    stop();
    hostKey = null;
    changed();
  };
}
