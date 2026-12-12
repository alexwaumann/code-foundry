import { useEffect, useState } from "react";
import type { FlameState } from "@/lib/ember";
import type { Celebration } from "@/lib/emberFinish";
import { useEmberStore } from "@/stores/ember";
import { Flame } from "./Flame";

/** Only the foreground flame plays a finish. Opening a chat or switching the
 * sidebar to its rail must never replay a previous celebration. */
export function LiveFlame({ state, size, active }: { state: FlameState; size: "pane" | "row" | "rail" | "header"; active: boolean }) {
  const [gesture, setGesture] = useState<Celebration | null>(null);
  useEffect(() => {
    if (!active) return;
    return useEmberStore.subscribe((now, before) => {
      if (now.lastCelebration !== before.lastCelebration) setGesture(now.lastCelebration);
    });
  }, [active]);
  if (!active && gesture) setGesture(null);
  return (
    <Flame
      state={state}
      size={size}
      still={!active}
      celebration={gesture}
      onCelebrated={() => {
        setGesture(null);
      }}
    />
  );
}
