import { useEffect, useRef, useState } from "react";
import { isPageAttended, isPageVisible, onPageStateChange } from "@/api/stream";
import { workingThreads, type FlameState } from "@/lib/ember";
import { isCelebration } from "@/lib/emberFinish";
import { useEmberStore } from "@/stores/ember";
import { Flame, type FlameMotion } from "./Flame";
import { watchFlamePointer } from "./flamePointer";

const LONG_RUN = 60_000;
const workingPose = (motion: FlameMotion | null) => motion === "typing" || motion === "focus" || motion === "sneeze";

interface LiveFlameProps {
  state: FlameState;
  size: "pane" | "row" | "rail" | "header" | "hero";
  active: boolean;
  className?: string;
}

/** Only the foreground flame reacts. A gesture borrows the sprite until its
 * animation ends. A change of status can always take it back. */
export function LiveFlame({ state, size, active, className }: LiveFlameProps) {
  const flame = useRef<HTMLSpanElement>(null);
  const [motion, setMotion] = useState<FlameMotion | null>(null);
  const phase = !active ? "still" : state === "thinking" ? "working" : state;
  const started = useRef<number | null>(null);

  useEffect(() => {
    const el = flame.current;
    if (!active || !el) return;
    const release = watchFlamePointer(el, (kind) => {
      setMotion((current) => {
        if (isCelebration(current) || (kind === "hello" && (current === "pet" || current === "boop"))) return current;
        return kind;
      });
    });
    let away: number | null = null;
    const unwatch = onPageStateChange(() => {
      if (!isPageAttended()) {
        away ??= Date.now();
        return;
      }
      if (away !== null && Date.now() - away >= LONG_RUN) {
        setMotion((current) => isCelebration(current) ? current : "wave");
      }
      away = null;
    });
    return () => { release(); unwatch(); };
  }, [active]);

  useEffect(() => {
    if (!active || size === "hero") return;
    return useEmberStore.subscribe((now, before) => {
      if (now.lastCelebration !== before.lastCelebration) {
        setMotion(now.lastCelebration);
        return;
      }
      // First snapshots, reconnects, and resets aren't worker handoffs.
      const a = before.board;
      const b = now.board;
      if (a === b || before.error || now.error || !a?.status.enabled || !b?.status.enabled ||
        a.status.threadId !== b.status.threadId || a.status.epoch !== b.status.epoch || a.resetId !== b.resetId || !isPageVisible()) return;
      const delta = workingThreads(b.tasks) - workingThreads(a.tasks);
      if (delta) {
        const relay = delta > 0 ? "send" : "return";
        setMotion((current) => !current || workingPose(current) || current === "send" || current === "return" ? relay : current);
      }
    });
  }, [active, size]);

  useEffect(() => {
    if (phase !== "working") {
      const long = started.current !== null && Date.now() - started.current >= LONG_RUN;
      // A finished reply can need attention until the user sees it. Don't
      // count time waiting for an answer toward a short run.
      if (phase === "attention" && long) return;
      started.current = null;
      if (!long || phase !== "idle") return;
      // Leave room for the worker's return and the existing finish celebration.
      const rest = setTimeout(() => { setMotion((current) => current ?? "stretch"); }, 2100);
      return () => { clearTimeout(rest); };
    }

    // One clock for both Ember's own turns and its workers. Short bursts
    // leave the ordinary status readable between them.
    started.current = Date.now();
    let next: "typing" | "focus" = "typing";
    let sneezeAt = Date.now() + LONG_RUN * (1 + Math.random());
    function play() {
      const pose = Date.now() >= sneezeAt ? "sneeze" : next;
      if (isPageVisible()) setMotion((current) => current ?? pose);
      if (pose === "sneeze") sneezeAt = Date.now() + LONG_RUN * (2 + Math.random() * 2);
      else next = pose === "typing" ? "focus" : "typing";
      timer = setTimeout(play, 8500 + Math.random() * 8500);
    }
    let timer = setTimeout(play, 2200 + Math.random() * 1200);
    return () => { clearTimeout(timer); };
  }, [phase]);

  const interrupted = (phase !== "working" && workingPose(motion)) || (phase !== "idle" && motion === "stretch");
  const greeting = motion === "hello" || motion === "boop" || motion === "pet";
  if (motion && (!active || interrupted || (state === "attention" && !greeting && !isCelebration(motion)))) setMotion(null);
  return (
    <Flame ref={flame} state={state} size={size} className={className}
      still={!active} motion={motion} onMotionEnd={() => { setMotion(null); }} />
  );
}
