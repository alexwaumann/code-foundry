import { parsePrompt, tagLabel } from "@/lib/prompt";
import { lerp, smooth, type Vec } from "../rig/pose";

const LONGEST = 24;

/**
 * What a sent message looks like in the air: one plain line, cut short. Tags are the names
 * the composer shows them by. A message of files alone is their name, or how many there are.
 */
export function morselText(text: string, files: readonly { name: string }[]): string {
  const said = parsePrompt(text).map((line) => line.map((piece) => piece.kind === "text" ? piece.text : tagLabel(piece)).join(""))
    .join(" ").replace(/\s+/g, " ").trim();
  const line = Array.from(said || (files.length > 1 ? `${String(files.length)} files` : files[0]?.name ?? ""));
  return line.length > LONGEST ? `${line.slice(0, LONGEST - 1).join("")}…` : line.join("");
}

/** What draws a morsel. `at` is the middle of where it lies in the composer. */
export interface Plate {
  at: Vec;
  draw: (morsel: Morsel) => void;
  clear: () => void;
}

/** Seconds it takes to lift, and to fade when no one eats it after all. */
const LIFT = .22;
const FADE = .14;
/** How far it lifts, and how much further each one that waits behind another. */
const HIGH = 46;
const STACK = 28;

/** A sent message, lifted out of the composer. It hovers until Ember is ready for it, then homes in on the mouth. */
export class Morsel {
  x: number;
  y: number;
  turn = 0;
  scale = 1;
  opacity = 1;
  gone = false;
  private t = 0;
  private bite: { from: Vec; at: number; seconds: number; arc: number } | null = null;
  private spilt = 0;
  private readonly start: Vec;
  private readonly high: number;
  private readonly plate: Plate;

  constructor(plate: Plate, behind: number) {
    this.plate = plate;
    this.start = plate.at;
    this.high = HIGH + STACK * behind;
    this.x = plate.at.x;
    this.y = plate.at.y;
    plate.draw(this);
  }

  /** To the mouth, wherever that goes meanwhile. */
  fly(seconds: number, arc: number) { this.bite = { from: { x: this.x, y: this.y }, at: this.t, seconds, arc }; }

  /** No one eats it. */
  spill() { this.spilt ||= FADE; }

  drop() {
    if (this.gone) return;
    this.gone = true;
    this.plate.clear();
  }

  step(dt: number, mouth: Vec) {
    this.t += dt;
    const { bite, start } = this;
    if (this.spilt > 0) {
      this.spilt -= dt;
      this.opacity = Math.max(0, this.spilt / FADE);
      if (this.spilt <= 0) {
        this.drop();
        return;
      }
    } else if (bite) {
      const u = Math.min(1, (this.t - bite.at) / bite.seconds);
      const along = u * u * (2 - u);
      this.x = lerp(bite.from.x, mouth.x, along);
      this.y = lerp(bite.from.y, mouth.y, along) - bite.arc * 4 * u * (1 - u);
      this.turn = lerp(-3, 20, u);
      this.scale = u < .6 ? 1 : lerp(1, .1, (u - .6) / .4);
      if (u >= 1) {
        this.drop();
        return;
      }
    } else {
      const u = Math.min(1, this.t / LIFT);
      this.y = start.y - this.high * smooth(u) + Math.sin(this.t * 5) * 2 * u;
      this.turn = -3 * u;
    }
    this.plate.draw(this);
  }
}
