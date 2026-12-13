import { useRef, useState } from "react";
import { micAvailability, useDictationSettingOn, useDictationStore, useHoldDictation } from "@/stores/dictation";
import type { BackendResult } from "@/pagelib/view";
import type { ComposeRequest } from "./ComposeDialog";

export function usePageDictation(caller: string, visible = true) {
  const enabled = useDictationSettingOn();
  useHoldDictation(enabled && visible);
  const available = useDictationStore(s => enabled && micAvailability(s.snapshot) !== "hidden");
  const [request, show] = useState<ComposeRequest | null>(null);
  const active = useRef(false);
  function start(signal: AbortSignal) {
    return new Promise<BackendResult<string>>(resolve => {
      const cancelled = { ok: false, error: "Dictation cancelled", reason: "cancelled" } as const;
      if (!available || active.current || signal.aborted) {
        resolve(cancelled);
        return;
      }
      active.current = true;
      let finished = false;
      const cancel = () => { finish(cancelled); };
      function finish(result: BackendResult<string>) {
        if (finished) return;
        finished = true;
        signal.removeEventListener("abort", cancel);
        active.current = false;
        show(null);
        resolve(result);
      }
      signal.addEventListener("abort", cancel, { once: true });
      show({ caller, cancel, insert: text => { finish({ ok: true, data: text }); } });
    });
  }
  return { available, request, start };
}
