import { isCelebration } from "@/lib/emberFinish";
import type { GestureName } from "./gestures";
import { moteAt, type MoteShape } from "./motes";
import { core, fire } from "./plume";
import { clamp, lerp } from "./pose";
import type { EmberRig } from "./rig";

/** The motes' outlines, around the point they fly from. */
const SHAPES: Record<MoteShape, string> = {
  bit: "M0 -.62A.5 .62 0 1 1 0 .62A.5 .62 0 1 1 0 -.62Z",
  fleck: "M0 4Q-6 2 0 -6Q6 2 0 4Z",
  star: "M0 -11Q1 -1 9 0Q1 1 0 11Q-1 1 -9 0Q-1 -1 0 -11Z",
  heart: "M0 10C-3 6 -16 0 -13 -8C-11 -14 -3 -14 0 -8C3 -14 11 -14 13 -8C16 0 3 6 0 10Z",
  swoosh: "M-37 16C-37 38 24 22 38 -14",
  orbiter: "M38 -25Q39 -15 47 -14Q39 -13 38 -3Q37 -13 29 -14Q37 -15 38 -25Z",
};

const r = (v: number) => String(Math.round(v * 100) / 100);
const move = (x: number, y: number) => `translate(${r(x)} ${r(y)})`;
/** Turn and scale about a point. */
const about = (x: number, y: number, dx: number, dy: number, turn: number, sx: number, sy = sx) =>
  `${move(x + dx, y + dy)} rotate(${r(turn)}) scale(${r(sx)} ${r(sy)}) ${move(-x, -y)}`;

/** One element of the art. It is written to only when a value changes. */
class Part {
  private readonly last: Record<string, string | undefined> = {};
  private readonly el: Element;
  constructor(el: Element) { this.el = el; }
  set(name: "d" | "transform" | "opacity" | "data-shape" | "data-tone", value: string) {
    if (this.last[name] === value) return;
    this.last[name] = value;
    this.el.setAttribute(name, value);
  }
  /** Show at an opacity, and say whether there is anything to see. */
  show(opacity: number): boolean {
    const seen = opacity > .03;
    this.set("opacity", seen ? r(Math.min(1, opacity)) : "0");
    return seen;
  }
  bare(name: "data-shape") {
    if (this.last[name] === undefined) return;
    this.last[name] = undefined;
    this.el.removeAttribute(name);
  }
}

/** Writes a rig's pose to one SVG of the flame's art. It keeps nothing of Ember's. */
export class FlameView {
  private readonly parts = new Map<string, Part>();
  private readonly motes: Part[];
  private readonly host: HTMLElement | null;
  private filter = "";
  private marked: GestureName | null = null;
  readonly svg: SVGSVGElement;

  constructor(svg: SVGSVGElement) {
    this.svg = svg;
    this.host = svg.closest<HTMLElement>(".cf-flame");
    for (const el of svg.querySelectorAll("[data-part]")) this.parts.set(el.getAttribute("data-part") ?? "", new Part(el));
    this.motes = Array.from(svg.querySelectorAll(".mote"), (el) => new Part(el));
  }

  /** Name the gesture on the flame's element, for the page's CSS and tests. */
  mark(gesture: GestureName | null) {
    if (!this.host || gesture === this.marked) return;
    this.marked = gesture;
    const { dataset } = this.host;
    delete dataset.motion;
    delete dataset.celebration;
    if (isCelebration(gesture)) dataset.celebration = gesture;
    else if (gesture) dataset.motion = gesture;
  }

  draw(rig: EmberRig) {
    const { pose: p, heat, lag, phase, clock } = rig;
    const at = (name: string) => this.parts.get(name);
    const place = (name: string, transform: string) => { at(name)?.set("transform", transform); };

    at("fire")?.set("d", fire(phase, heat, lag));
    at("core")?.set("d", core(phase * 1.08, heat, lag * .72));
    const sq = clamp(p.sq, -.35, .6);
    const show = clamp(p.show, 0, 1);
    place("sprite", `${move(32 + p.x, 65 - p.h)} rotate(${r(p.rot + p.follow * p.lx * 8)}) `
      + `scale(${r((1 + sq * .62) * Math.cos(p.spin * Math.PI * 2))} ${r(1 - sq)}) translate(-32 -65)`);
    at("sprite")?.show(show * (1 - .28 * clamp(p.drain, 0, 1)));
    at("glow")?.show(clamp(.2 * heat + .3 * p.warm, 0, .7) * show * (1 - .5 * clamp(p.drain, 0, 1)));
    place("glow", about(32, 40, 0, 0, 0, clamp(.6 + heat * .4, .7, 1.5) + .14 * p.warm));
    this.drain(p.drain);

    // The face turns a little, and the eyes a little more within it.
    const yawn = clamp(p.mouth, 0, 1.4);
    place("face", move(p.lx * 1.3, p.ly * .9));
    place("gaze", move(p.lx * 2.1, p.ly * 1.7 - yawn * 3.2));
    const dizzy = clamp(p.dizzy, 0, 1);
    const squint = clamp(p.squint, 0, 1);
    const open = clamp(1 - p.prompt * 1.25, 0, 1) * clamp(1 - p.smile * 1.5, 0, 1)
      * clamp(1 - dizzy * 1.75, 0, 1) * clamp(1 - squint * 1.6, 0, 1);
    const eye = (name: string, x: number, lid: number) => {
      if (!at(name)?.show(open > .06 ? 1 : 0)) return;
      place(name, about(x, 47, 0, 0, 0,
        p.wide * (1 + (1 - clamp(lid, 0, 1)) * .16), Math.max(.09, clamp(lid, 0, 1.2) * open) * p.wide));
    };
    eye("eyeL", 24.2, p.lidL);
    eye("eyeR", 39.8, p.lidR);
    // Each other face opens out of the shut line the eyes leave.
    const opens = (name: string, amount: number, y: number) => {
      if (at(name)?.show(amount > .05 ? 1 : 0)) place(name, about(32, y, 0, 0, 0, 1, amount));
    };
    opens("smile", clamp((p.smile - .35) * 1.6, 0, 1), 47);
    opens("squint", clamp((squint - .4) * 1.7, 0, 1), 46);
    opens("command", clamp((p.prompt - .45) * 1.9, 0, 1.1), 47.5);
    at("cursor")?.show(rig.still || clock % 1 < .55 ? 1 : .3);
    const swim = clamp(dizzy * 2 - 1, 0, 1);
    if (at("swirls")?.show(swim * 4)) {
      for (const [name, x] of [["swirlL", 24.2], ["swirlR", 39.8]] as const) place(name, about(x, 47, 0, 0, clock * -420 % 360, .5 + .6 * swim));
    }
    at("cheeks")?.show(clamp(p.cheeks, 0, 1));
    if (at("mouth")?.show(yawn > .05 ? 1 : 0)) place("mouth", about(32, 54, 0, yawn * -.6, 0, yawn));

    for (let i = 0; i < 3; i++) {
      const [x, y] = ([[47, 5], [56.5, 1], [67, -3]] as const)[i] ?? [0, 0];
      const size = clamp(p.dots * 1.5 - i * .22, 0, 1.05);
      const bob = rig.still ? 0 : -3 * Math.max(0, Math.sin(clock * 3.5 - i * .7));
      if (at(`dot${String(i)}`)?.show(size > .04 ? 1 : 0)) place(`dot${String(i)}`, about(x, y, 0, bob, 0, size));
    }
    const call = clamp(p.call, 0, 1.4);
    if (at("call")?.show(call > .04 ? 1 : 0)) place("call", about(61, 24, 0, p.h * -1.15, 6 + clamp(rig.speed.call * .5, -14, 14), call));
    for (let i = 0; i < 2; i++) {
      const size = clamp(p.z * 1.6 - i * .6, 0, 1);
      const bob = rig.still ? 0 : Math.sin(clock * 1.8 - i * .5);
      if (at(`z${String(i)}`)?.show(size * size)) place(`z${String(i)}`, about(i ? 63 : 50, i ? 12 : 22, bob - 4 * (1 - size), bob * -2 + 6 * (1 - size), 0, .4 + .6 * size));
    }

    const desk = clamp(p.desk, 0, 1);
    if (at("desk")?.show(desk)) place("desk", about(32, 74, 0, 5 * (1 - desk), 0, 1, .9 + .1 * desk));
    const paw = (name: "left" | "right", x: number) => {
      const size = clamp(p[name], 0, 1.3);
      if (at(name)?.show(size > .05 ? 1 : 0)) place(name, about(x, 62, p[`${name}X`], p[`${name}Y`], p[`${name}Turn`], size));
    };
    paw("left", 17);
    paw("right", 47);
    const helper = clamp(p.helper, 0, 1.2);
    if (at("helper")?.show(helper > .04 ? 1 : 0)) place("helper", about(0, 0, p.helperX, p.helperY, p.helperTurn, helper));

    for (const [slot, part] of this.motes.entries()) {
      const mote = rig.motes[slot];
      const now = mote && moteAt(mote);
      if (!now || !part.show(now.opacity)) {
        if (!mote) {
          part.show(0);
          part.bare("data-shape");
        }
        continue;
      }
      part.set("d", SHAPES[mote.shape]);
      part.set("data-shape", mote.shape);
      part.set("data-tone", mote.tone);
      part.set("transform", `${move(now.x, now.y)} rotate(${r(now.turn)}) scale(${r(now.scale)})`);
    }
  }

  /** Greying needs a filter, which only the SVG as a whole can have in WebKit. */
  private drain(amount: number) {
    const filter = amount > .01 ? `saturate(${r(lerp(1, .12, clamp(amount, 0, 1)))})` : "";
    if (filter === this.filter) return;
    this.filter = filter;
    this.svg.style.filter = filter;
  }
}
