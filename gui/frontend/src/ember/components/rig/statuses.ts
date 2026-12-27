import type { FlameState } from "@/ember/lib/ember";
import type { Pose, Vec } from "./pose";

export type RigStatus = FlameState | "asleep";

/** What a status may read: the seconds since it began, whether the flame is live (1)
 * or holds still (0), a wave that is flat on a still one, and where the eyes wander. */
export interface Moment {
  t: number;
  live: 0 | 1;
  wave: (rate: number, phase?: number) => number;
  glance: Vec;
}

const strike = (p: number, at: number) => Math.exp(-(((p - at) * 14) ** 2));

/** Where each status wants the pose, at any moment. What it leaves out rests. */
export const STATUSES: Record<RigStatus, (now: Moment) => Partial<Pose>> = {
  idle: ({ wave, glance }) => ({ h: 1.6 + 1.8 * wave(2.1), sq: .015 * wave(2.1, 1), lx: glance.x, ly: glance.y }),
  thinking: ({ wave }) => ({ rot: -10 - 2.5 * wave(1.75), h: 1 + wave(1.75), lx: .9, ly: -1, lidL: .66, dots: 1, speed: 1.3 }),
  working: ({ t, live, wave }) => {
    const beat = (t % 1.6) / 1.6;
    return {
      prompt: 1, cheeks: 0, speed: 2.3,
      heat: 1.04 + .07 * wave(7),
      // Two quick strikes at the work, then a breath.
      sq: live * .09 * (strike(beat, .02) + strike(beat, .27)),
    };
  },
  attention: ({ wave }) => ({ rot: -6 + 1.5 * wave(2), call: 1, wide: 1.18, h: .8 + .8 * wave(2.4) }),
  // The eyes are shut by now. The head nods, the last of the colour goes, then the Zs come.
  asleep: ({ t, wave }) => ({
    lidL: .12, lidR: .12, cheeks: 0, speed: .35, heat: .92,
    rot: -9, sq: .24 + .02 * wave(1.1),
    drain: t > .16 ? 1 : 0,
    z: t > .4 ? 1 : 0,
  }),
};
