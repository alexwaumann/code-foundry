import { useCallback, useRef, useState } from "react";
import type { ThreadOutcome, ThreadPrompt } from "./pageAction";

export interface ThreadRequest {
  intent: Parameters<ThreadPrompt>[0];
  cancel: () => void;
  accept: (run: () => Promise<boolean>, retry?: () => void) => void;
}

// Each document owns at most one chooser. Navigation, reload and revocation
// withdraw it through the same signal as the underlying action.
export function useThreadPrompt() {
  const [request, show] = useState<ThreadRequest | null>(null);
  const active = useRef(false);
  const prompt = useCallback<ThreadPrompt>((intent, signal, agree) => new Promise(resolve => {
    if (signal.aborted || active.current) {
      resolve("cancelled");
      return;
    }
    active.current = true;
    let closed = false;
    let checking = false;
    // The user has 90 s to pick. A pick stops the time, since its yes and what it runs take their
    // own; a chooser left open for another pick has it afresh.
    const arm = () => setTimeout(() => { finish("timeout"); }, 90_000);
    let timer = arm();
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
    const isOpen = () => !closed;
    function accept(run: () => Promise<boolean>, retry?: () => void) {
      if (checking || closed) return;
      checking = true;
      clearTimeout(timer);
      void agree().then(async () => {
        if (closed) return;
        if (retry && intent.operation === "ask") {
          if (await run().catch(() => false)) finish("done");
          else if (isOpen()) {
            checking = false;
            timer = arm();
            retry();
          }
          return;
        }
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
