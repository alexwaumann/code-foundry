import { useCallback, useRef, useState } from "react";
import type { ThreadOutcome, ThreadPrompt } from "./prWindowAction";

export interface ThreadRequest {
  intent: Parameters<ThreadPrompt>[0];
  cancel: () => void;
  accept: (run: () => Promise<boolean>) => void;
}

// Each document owns at most one chooser. Navigation, reload and revocation
// withdraw it through the same signal as the underlying action.
export function useThreadPrompt() {
  const [request, show] = useState<ThreadRequest | null>(null);
  const active = useRef(false);
  const prompt = useCallback<ThreadPrompt>((intent, signal, recheck) => new Promise(resolve => {
    if (signal.aborted || active.current) {
      resolve("cancelled");
      return;
    }
    active.current = true;
    let closed = false;
    let checking = false;
    const timer = setTimeout(() => { finish("timeout"); }, 90_000);
    const abort = () => { finish("cancelled"); };
    signal.addEventListener("abort", abort, { once: true });
    function close() {
      closed = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      active.current = false;
      show(null);
    }
    function finish(outcome: ThreadOutcome) {
      if (closed) return;
      close();
      resolve(outcome);
    }
    function accept(run: () => Promise<boolean>) {
      if (checking || closed) return;
      checking = true;
      void recheck().then(async () => {
        if (closed) return;
        close();
        // A successful command may focus another tab and detach the sender.
        // Never pass the destination, user text or a host error to the page.
        resolve(await run() ? "done" : "failed");
      }).catch(() => {
        if (!closed) close();
        resolve("failed");
      });
    }
    show({ intent, accept, cancel: () => { finish("declined"); } });
  }), []);
  return { prompt, request };
}
