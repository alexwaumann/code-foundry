import { moteAt, thrown, type Flying } from "../rig/motes";
import type { Flight } from "./flight";

/** Seconds between two sparks, or pixels when it goes fast. */
const EVERY = .026;
const APART = 16;
const SHAPE = "M0 -.62A.5 .62 0 1 1 0 .62A.5 .62 0 1 1 0 -.62Z";
const r = (v: number) => String(Math.round(v * 100) / 100);

/** The sparks a flight leaves behind. They stay where they were thrown, so they are the layer's and not the rig's. */
export class Trail {
  private readonly sparks = new Map<SVGPathElement, Flying>();
  private next = 0;

  /** Throw, move and burn out. False once there is nothing left to see. */
  step(dt: number, flight: Flight | null, svg: SVGSVGElement | null): boolean {
    const speed = flight ? Math.hypot(flight.speed.x, flight.speed.y) : 0;
    this.next -= dt * Math.max(1, speed * EVERY / APART);
    if (svg && flight && this.next <= 0) {
      this.next = EVERY;
      const { spot: { x, y, w }, speed: going } = flight;
      const el = document.createElementNS("http://www.w3.org/2000/svg", "path");
      el.setAttribute("d", SHAPE);
      el.setAttribute("data-tone", Math.random() < .5 ? "orange" : "gold");
      el.setAttribute("opacity", "0");
      svg.append(el);
      this.sparks.set(el, thrown({
        x: x - going.x * .02, y: y - w * .35,
        dx: going.x * -.05 + Math.random() * 14 - 7, dy: 14 + Math.random() * 10,
        size: 2.5 + Math.random() * 3, life: .46,
      }));
    }
    for (const [el, spark] of this.sparks) {
      spark.age += dt;
      if (spark.age >= spark.life || !el.isConnected) {
        el.remove();
        this.sparks.delete(el);
        continue;
      }
      const now = moteAt(spark);
      el.setAttribute("opacity", r(now.opacity));
      el.setAttribute("transform", `translate(${r(now.x)} ${r(now.y)}) scale(${r(now.scale)})`);
    }
    return this.sparks.size > 0;
  }
}
