import { useRef, useState } from "react";
import { micAvailability, useDictationSettingOn, useDictationStore, useHoldDictation } from "@/stores/dictation";
import { cancelled, declined, failed } from "@/api/pageFailure";
import type { PageResult } from "@/pagelib/result";
import type { ComposeRequest } from "./ComposeDialog";

export function usePageDictation(caller: string, visible = true) {
  const enabled = useDictationSettingOn();
  useHoldDictation(enabled && visible);
  const available = useDictationStore(s => enabled && micAvailability(s.snapshot) !== "hidden");
  const [request, show] = useState<ComposeRequest | null>(null);
  const active = useRef(false);
  function start(signal: AbortSignal) {
    return new Promise<PageResult<{ text: string }>>(resolve => {
      if (!available || active.current || signal.aborted) {
        resolve(signal.aborted ? cancelled : failed("unavailable", active.current ? "this page is dictating already" : "dictation is not available"));
        return;
      }
      active.current = true;
      let finished = false;
      const cancel = () => { finish(cancelled); };
      function finish(result: PageResult<{ text: string }>) {
        if (finished) return;
        finished = true;
        signal.removeEventListener("abort", cancel);
        active.current = false;
        show(null);
        resolve(result);
      }
      signal.addEventListener("abort", cancel, { once: true });
      show({ caller, cancel: () => { finish(declined); }, insert: text => { finish({ ok: true, data: { text } }); } });
    });
  }
  return { available, request, start };
}
