import type { Celebration } from "@/lib/emberFinish";
import { burst, glint, heart, orbit, puff, spray, type Mote } from "./motes";
import type { Channel, Pose } from "./pose";

/** How a gesture was asked for: the side it turns to, and which of several in a row it is. */
export interface Cue { side: -1 | 1; count: number }

/** What a script may do. Setting a value only moves where its spring rests. */
export interface Hands {
  set: (pose: Partial<Pose>) => void;
  kick: (channel: Channel, speed: number) => void;
  blink: () => void;
  toss: (...motes: Partial<Mote>[]) => void;
  /** The pose at this instant. */
  pose: Readonly<Pose>;
  /** Puts a prop in place while it cannot be seen. */
  place: (pose: Partial<Pose>) => void;
}

/**
 * A gesture, told in beats: each `yield` is how many seconds to hold, on the rig's
 * own clock. It can be cut anywhere. What it set is let go when it ends, and the
 * springs carry Ember back to the status.
 */
export type Script = (ember: Hands, cue: Cue) => Generator<number, void>;

/** Every gesture brings out the eyes unless it says otherwise. */
export const OPEN: Partial<Pose> = { prompt: 0, dots: 0, lidL: 1, lidR: 1, cheeks: 1 };

const PAWS_DOWN: Partial<Pose> = { leftX: 0, leftY: 0, leftTurn: 0, rightX: 0, rightY: 0, rightTurn: 0 };

/** Paws take turns on the keys, the head going with them. */
function* taps({ set, kick }: Hands, pairs: number) {
  for (let i = 0; i < pairs; i++) {
    set({ rot: -2, leftX: -2, leftY: 2, leftTurn: 0, rightX: -3, rightY: -6, rightTurn: 12 });
    kick("sq", 1.2);
    yield .144;
    set({ rot: 2, leftX: 3, leftY: -6, leftTurn: -12, rightX: 2, rightY: 2, rightTurn: 0 });
    kick("sq", .8);
    yield .144;
  }
}

const celebrations = {
  *burst({ set, kick, toss }) {
    set({ smile: 1, sq: .24 });
    yield .13;
    toss(...burst());
    set({ sq: -.06, rot: 9 });
    kick("h", 330);
    yield .4;
    set({ sq: 0, rot: 0 });
    kick("sq", 3.4);
    yield .16;
    kick("h", 110);
    yield .36;
    set({ smile: 0 });
    yield .2;
  },
  *twirl({ set, kick, toss, pose }) {
    set({ smile: 1, rot: -15, sq: .14 });
    yield .17;
    toss(...orbit());
    set({ rot: 7, sq: -.04, spin: Math.round(pose.spin) + 1 });
    kick("h", 170);
    yield .5;
    set({ rot: -8 });
    yield .2;
    set({ rot: 3 });
    kick("sq", 1.6);
    yield .2;
    set({ smile: 0, rot: 0 });
    yield .18;
  },
  *heart({ set, kick, toss }) {
    set({ smile: 1, rot: 9, sq: .2 });
    toss(heart());
    yield .2;
    set({ rot: -12, sq: -.04 });
    yield .22;
    kick("sq", 2.2);
    set({ rot: -9 });
    yield .2;
    set({ rot: -12 });
    yield .24;
    set({ rot: 4, sq: 0 });
    yield .2;
    set({ rot: 0, smile: 0 });
    yield .19;
  },
} satisfies Record<Celebration, Script>;

export const GESTURES = {
  ...celebrations,

  /** A light pass: a dip, a glint and a smile toward the hand. */
  *hello({ set, toss }) {
    set({ smile: 1, follow: 1, sq: .13 });
    yield .15;
    toss(glint());
    set({ sq: 0, rot: -6 });
    yield .35;
    set({ rot: -3 });
    yield .5;
    set({ smile: 0, rot: 0, follow: 0 });
    yield .2;
  },
  /** A deliberate rub, leaned into. */
  *pet({ set, toss }) {
    set({ smile: 1, follow: 1, warm: 1, heat: 1.1 });
    toss(heart());
    for (let i = 0; i < 3; i++) {
      set({ sq: .13 });
      yield .2;
      set({ sq: -.04 });
      yield .17;
    }
    set({ smile: 0, sq: 0, follow: 0, warm: 0 });
    yield .19;
  },
  /** A tap on the head. After a couple of quick ones the smile goes. */
  *boop({ set, kick, toss }, { side, count }) {
    const fun = count < 3;
    set({ smile: fun ? 1 : 0, wide: fun ? 1 : 1.15 });
    kick("sq", 4.4);
    kick("rot", side * 170);
    if (count === 1) toss(glint());
    yield .11;
    kick("h", fun ? 230 : 90);
    yield .3;
    kick("sq", 2);
    yield .34;
  },
  /** Poked too much: the eyes swim, the body reels, then the head is shaken clear. */
  *dizzy({ set, kick, blink }) {
    set({ dizzy: 1 });
    for (let i = 0; i < 5; i++) {
      set({ rot: i % 2 ? 11 : -11, sq: .05 });
      yield .3;
    }
    set({ rot: 0, sq: 0 });
    yield .18;
    blink();
    set({ dizzy: 0 });
    for (let i = 0; i < 4; i++) {
      kick("rot", i % 2 ? -240 : 240);
      yield .11;
    }
    yield .12;
  },
  /** One paw up, on the user's return. */
  *wave({ set, place, pose }) {
    if (pose.right < .05) place({ rightX: 3, rightY: -4 });
    set({ smile: 1, sq: .16 });
    yield .15;
    set({ right: 1, rightX: 14, rightY: -20, sq: -.03, rot: -6, x: -3, h: 3 });
    yield .22;
    for (let i = 0; i < 2; i++) {
      set({ rightX: 20, rightY: -30, rightTurn: 30 });
      yield .19;
      set({ rightX: 10, rightY: -33, rightTurn: -32 });
      yield .19;
    }
    set({ right: 0, rightX: 6, rightY: -12, rightTurn: 0, rot: 0, x: 0, h: 0, sq: .05 });
    yield .2;
    set({ smile: 0, sq: 0 });
    yield .22;
  },
  /** A burst at the keys, a look up at you, and Enter hit with a nod. */
  *typing(ember) {
    const { set, kick, pose, place } = ember;
    if (pose.left < .05) place(PAWS_DOWN);
    set({ prompt: 1, cheeks: 0, desk: 1, left: 1, right: 1 });
    yield .3;
    yield* taps(ember, 4);
    set({ ...OPEN, ...PAWS_DOWN, lx: .4, ly: -.7, rot: -7, sq: -.05, h: 2 });
    yield .62;
    set({ prompt: 1, cheeks: 0, lx: 0, ly: 0, h: 0, sq: 0 });
    yield .16;
    yield* taps(ember, 2);
    set({ ...PAWS_DOWN, rightX: 7, rightY: -10, rightTurn: 14, rot: 4, sq: -.04 });
    yield .19;
    set({ rightX: 8, rightY: 3, rightTurn: 0, rot: 0, sq: .13 });
    kick("sq", 1);
    yield .16;
    set({ sq: 0 });
    yield .15;
    set({ desk: 0, left: 0, right: 0 });
    yield .2;
  },
  /** Leans in to read a line twice over, then gives the head a little shake. */
  *focus({ set }) {
    set({ rot: 6, sq: .13, h: -2, lidL: .5, lidR: .5, lx: -1.2, ly: .5 });
    yield .55;
    set({ lx: 1.2 });
    yield .4;
    set({ lx: -1.2 });
    yield .3;
    set({ lx: 1.2 });
    yield .42;
    set({ rot: -9, sq: -.05, h: 0, lx: 0, ly: 0, lidL: .12, lidR: .12 });
    yield .17;
    for (const rot of [8, -6, 4]) {
      set({ rot, lidL: 1.1, lidR: 1.1 });
      yield .15;
    }
    set({ rot: 0, lidL: 1, lidR: 1 });
    yield .31;
  },
  /** Two windups, the sneeze, and a little aftershock. */
  *sneeze({ set, kick, toss, blink }) {
    for (let i = 0; i < 2; i++) {
      set({ rot: -5, x: 1, sq: -.04, lidL: .5, lidR: .5 });
      yield .2;
      set({ rot: 0, x: -1, sq: .06 });
      yield .2;
    }
    set({ x: 0, rot: -12, sq: -.13, mouth: .6, ly: -.7 });
    yield .56;
    set({ mouth: 0, squint: 1, ly: .4 });
    yield .07;
    set({ rot: 13, sq: .26 });
    kick("heat", 5);
    toss(...spray());
    yield .22;
    set({ rot: -4, sq: -.05 });
    yield .22;
    set({ rot: 0, sq: 0, squint: 0, lidL: 1, lidR: 1, ly: 0 });
    yield .26;
    blink();
    yield .56;
    set({ squint: 1, rot: 6, sq: .11 });
    toss(puff());
    yield .24;
    set({ squint: 0, rot: 0, sq: -.02 });
    yield .45;
  },
  /** Both paws up and a yawn, after a long run of work. */
  *stretch({ set, place, pose }) {
    if (pose.left < .05) place(PAWS_DOWN);
    set({ rot: 6, sq: .19, lidL: .18, lidR: .18 });
    yield .4;
    set({ rot: -4, sq: -.12, h: 2, mouth: .72, left: 1, leftX: -17, leftY: -36, right: 1, rightX: 17, rightY: -36 });
    yield 1.15;
    set({ leftY: -28, rightY: -28, mouth: 0 });
    yield .3;
    set({ rot: 0, sq: .15, h: 0, left: 0, right: 0, lidL: .55, lidR: .55 });
    yield .4;
    set({ sq: -.02, lidL: 1, lidR: 1 });
    yield .5;
  },
  /** A worker starts: a little flame pops out and hops off. */
  *send({ set, kick, place, pose }, { side }) {
    if (pose.helper < .05) place({ helperX: 31, helperY: 21, helperTurn: 0 });
    set({ rot: side * -9, sq: .17, lx: side * 1.1, ly: -.7 });
    yield .28;
    set({ rot: side * 5, x: side * -5, h: 3, sq: -.05, helper: 1, helperX: 32 + side * 25, helperY: 4, helperTurn: side * 13 });
    yield .36;
    set({ x: side * -6, h: 0, sq: 0, rot: side * 6, helperX: 32 + side * 34, helperY: 22, helperTurn: side * -9 });
    yield .26;
    kick("helperY", -90);
    set({ helperTurn: side * 8 });
    yield .26;
    set({ helper: 0, helperX: 32 + side * 49, helperY: 0, x: 0, rot: 0 });
    yield .39;
  },
  /** A worker is done: the little flame comes back for a nuzzle. */
  *return({ set, place, pose }, { side }) {
    if (pose.helper < .05) place({ helperX: 32 + side * 47, helperY: 7, helperTurn: side * -14 });
    set({ lx: side * 1.1, ly: -.5, helper: 1, helperX: 32 + side * 33, helperY: 14, helperTurn: side * -12, x: side * -6, rot: side * 6 });
    yield .42;
    set({ helperY: 25, helperTurn: side * 8, rot: side * -5, h: 3 });
    yield .33;
    set({ smile: 1, helperX: 32 + side * 27, helperY: 30, helperTurn: side * -21, x: 0, h: 0, rot: side * 7, sq: .1 });
    yield .55;
    set({ helper: 0, helperX: 32 + side * 6, helperY: 22, rot: 0, sq: -.03 });
    yield .2;
    set({ smile: 0, sq: 0 });
    yield .25;
  },
} satisfies Record<string, Script>;

export type GestureName = keyof typeof GESTURES;
