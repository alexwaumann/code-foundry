import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { isPageAttended, isPageVisible, onPageStateChange } from "@/api/stream";
import { workingThreads, type FlameState } from "@/lib/ember";
import { isCelebration } from "@/lib/emberFinish";
import { useEmberStore } from "@/stores/ember";
import { Flame } from "./Flame";
import { watchFlamePointer } from "./flamePointer";
import type { GestureName } from "./rig/gestures";
import { EmberRig } from "./rig/rig";

const LONG_RUN = 60_000;
const workingPose = (gesture: GestureName | null) => gesture === "typing" || gesture === "focus" || gesture === "sneeze";
const greeting = (gesture: GestureName) => gesture === "hello" || gesture === "boop" || gesture === "pet";

/** Whether a gesture may play over a status. A change of status can always take the flame back. */
function fits(gesture: GestureName, status: FlameState): boolean {
  if (status === "attention") return greeting(gesture) || isCelebration(gesture);
  if (gesture === "stretch") return status === "idle";
  return status !== "idle" || !workingPose(gesture);
}

interface LiveFlameProps {
  state: FlameState;
  size: "pane" | "row" | "rail" | "header" | "hero";
  active: boolean;
  className?: string;
  peek?: boolean;
}

/** Only the foreground flame reacts. A gesture plays over the status on the
 * rig's own clock, and nothing here renders for it. */
export function LiveFlame({ state, size, active, className, peek }: LiveFlameProps) {
  const flame = useRef<HTMLSpanElement>(null);
  const [rig] = useState(() => new EmberRig({ status: state, still: !active }));
  const phase = !active ? "still" : state === "thinking" ? "working" : state;
  const started = useRef<number | null>(null);
  const status = useRef(state);

  useLayoutEffect(() => {
    status.current = state;
    if (rig.gesture && !fits(rig.gesture, state)) rig.cancel();
  }, [rig, state]);

  useEffect(() => {
    const el = flame.current;
    if (!active || !el) return;
    const release = watchFlamePointer(el, rig, (asked, cue) => {
      const now = rig.gesture;
      if (isCelebration(now) || now === "dizzy") return;
      // Someone who needs you has no time to be dizzy.
      const kind = fits(asked, status.current) ? asked : "boop";
      // A tap always lands. A hand resting on Ember, or still rubbing, starts nothing over.
      if (kind === "hello" && (now === "pet" || now === "boop")) return;
      if (kind === now && kind !== "boop") return;
      rig.play(kind, cue);
    });
    let away: number | null = null;
    const unwatch = onPageStateChange(() => {
      if (!isPageAttended()) {
        away ??= Date.now();
        return;
      }
      if (away !== null && Date.now() - away >= LONG_RUN && !isCelebration(rig.gesture) && fits("wave", status.current)) rig.play("wave");
      away = null;
    });
    return () => { release(); unwatch(); };
  }, [active, rig]);

  useEffect(() => {
    if (!active || size === "hero") return;
    return useEmberStore.subscribe((now, before) => {
      if (now.lastCelebration !== before.lastCelebration) {
        if (now.lastCelebration) rig.play(now.lastCelebration);
        return;
      }
      // First snapshots, reconnects, and resets aren't worker handoffs.
      const a = before.board;
      const b = now.board;
      if (a === b || before.error || now.error || !a?.status.enabled || !b?.status.enabled ||
        a.status.threadId !== b.status.threadId || a.status.epoch !== b.status.epoch || a.resetId !== b.resetId || !isPageVisible()) return;
      const delta = workingThreads(b.tasks) - workingThreads(a.tasks);
      const relay = delta > 0 ? "send" : "return";
      const current = rig.gesture;
      const free = !current || workingPose(current) || current === "send" || current === "return";
      if (delta && free && current !== relay && fits(relay, status.current)) rig.play(relay);
    });
  }, [active, rig, size]);

  useEffect(() => {
    if (phase !== "working") {
      const long = started.current !== null && Date.now() - started.current >= LONG_RUN;
      // A finished reply can need attention until the user sees it. Don't
      // count time waiting for an answer toward a short run.
      if (phase === "attention" && long) return;
      started.current = null;
      if (!long || phase !== "idle") return;
      // Leave room for the worker's return and the existing finish celebration.
      const rest = setTimeout(() => { if (!rig.gesture) rig.play("stretch"); }, 2100);
      return () => { clearTimeout(rest); };
    }

    // One clock for both Ember's own turns and its workers. Short bursts
    // leave the ordinary status readable between them.
    started.current = Date.now();
    let next: "typing" | "focus" = "typing";
    let sneezeAt = Date.now() + LONG_RUN * (1 + Math.random());
    function play() {
      const pose = Date.now() >= sneezeAt ? "sneeze" : next;
      if (isPageVisible() && !rig.gesture) rig.play(pose);
      if (pose === "sneeze") sneezeAt = Date.now() + LONG_RUN * (2 + Math.random() * 2);
      else next = pose === "typing" ? "focus" : "typing";
      timer = setTimeout(play, 8500 + Math.random() * 8500);
    }
    let timer = setTimeout(play, 2200 + Math.random() * 1200);
    return () => { clearTimeout(timer); };
  }, [phase, rig]);

  return <Flame ref={flame} rig={rig} state={state} size={size} className={className} still={!active} peek={peek} />;
}
