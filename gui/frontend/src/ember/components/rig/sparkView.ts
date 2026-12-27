import { clamp } from "./pose";
import type { Spark } from "./spark";
import { Part, r } from "./view";

/** The art's box: 24 × 28 pixels, the floor 26 down (SparkArt). */
const WIDTH = 24;
const FEET = 26;

/** Writes one spark to its art, in pixels from Ember's feet. */
export class SparkView {
  private readonly svg: SVGSVGElement;
  private readonly parts = new Map<string, Part>();
  private transform = "";

  constructor(svg: SVGSVGElement) {
    this.svg = svg;
    for (const el of svg.querySelectorAll("[data-part]")) this.parts.set(el.getAttribute("data-part") ?? "", new Part(el));
  }

  draw(spark: Spark) {
    const { pose: p, size, bob } = spark;
    const grow = Math.max(0, p.grow) * size / WIDTH;
    const transform = `translate(${r(spark.x - WIDTH / 2)}px, ${r(spark.y - FEET - size * spark.up)}px) `
      + `rotate(${r(p.lean)}deg) scale(${r(grow * (1 - bob))}, ${r(grow * (1 + bob))})`;
    if (transform !== this.transform) {
      this.transform = transform;
      this.svg.style.transform = transform;
    }
    const glad = clamp(p.glad, 0, 1);
    const open = (name: string, y: number, amount: number) => {
      const part = this.parts.get(name);
      if (part?.show(amount > .05 ? 1 : 0)) part.set("transform", `translate(0 ${r(y * (1 - amount))}) scale(1 ${r(amount)})`);
    };
    open("eyes", 1, clamp(1 - glad * 1.5, 0, 1));
    open("smile", 1, clamp((glad - .35) * 1.6, 0, 1));
    const call = clamp(p.call, 0, 1.4);
    const mark = this.parts.get("call");
    if (mark?.show(call > .04 ? 1 : 0)) mark.set("transform", `translate(9.2 -9) scale(${r(call)}) translate(-9.2 9)`);
  }
}
