import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FlameArt } from "../FlameArt";
import { EmberRig } from "./rig";
import { attachRig, onFrame } from "./stage";

/** Two places Ember can be drawn: a row and a header, say. */
function places(plain = false) {
  const { container } = render(<><span className="cf-flame"><FlameArt plain={plain} /></span><span className="cf-flame"><FlameArt plain={plain} /></span></>);
  const [a, b] = container.querySelectorAll("svg");
  if (!a || !b) throw new Error("missing art");
  return [a, b] as const;
}
/** Every moving part that can be seen, as one string. */
const drawing = (svg: SVGSVGElement) => Array.from(svg.querySelectorAll("[data-part], .mote"), (el) =>
  el.getAttribute("opacity") === "0" ? "hidden" : ["d", "transform", "opacity"].map((name) => el.getAttribute(name)).join("|")).join("\n");

let visible = "visible";
beforeEach(() => {
  vi.useFakeTimers();
  visible = "visible";
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visible as DocumentVisibilityState);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});
function show(state: "visible" | "hidden") {
  visible = state;
  document.dispatchEvent(new Event("visibilitychange"));
}

describe("the stage", () => {
  it("hands a rig from one SVG to another in the middle of a move", () => {
    const [row, header] = places();
    const rig = new EmberRig({ status: "working" });
    const leave = attachRig(rig, row);
    rig.become("attention");
    rig.play("boop");
    vi.advanceTimersByTime(200);
    const pose = { ...rig.pose };
    const drawn = drawing(row);
    const release = attachRig(rig, header);
    expect(rig.pose).toEqual(pose);
    expect(drawing(header)).toBe(drawn);
    expect(row.parentElement?.dataset.motion).toBeUndefined();
    expect(header.parentElement?.dataset.motion).toBe("boop");
    // The row's release comes late, from its unmount. Ember is elsewhere by then.
    leave();
    vi.advanceTimersByTime(100);
    expect(drawing(row)).toBe(drawn);
    expect(drawing(header)).not.toBe(drawn);
    release();
  });

  it("steps every live rig in one loop, and stops with the last of them", () => {
    const [a, b] = places();
    const raf = vi.spyOn(window, "requestAnimationFrame");
    const releases = [a, b].map((svg) => attachRig(new EmberRig(), svg));
    vi.advanceTimersByTime(160);
    expect(raf.mock.calls.length).toBeLessThanOrEqual(11);
    expect(raf.mock.calls.length).toBeGreaterThan(5);
    for (const release of releases) release();
    raf.mockClear();
    vi.advanceTimersByTime(500);
    expect(raf).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("draws a still flame without a loop, and again when its status changes", () => {
    const [svg] = places(true);
    const raf = vi.spyOn(window, "requestAnimationFrame");
    const rig = new EmberRig({ status: "idle", still: true });
    const release = attachRig(rig, svg);
    const idle = drawing(svg);
    expect(svg.querySelector('[data-part="fire"]')?.getAttribute("d")).toMatch(/^M3 43C.*Z$/);
    expect(raf).not.toHaveBeenCalled();
    rig.become("attention");
    vi.advanceTimersByTime(1000);
    expect(raf).toHaveBeenCalledTimes(1);
    expect(drawing(svg)).not.toBe(idle);
    release();
  });

  it("stands still while the page is hidden, and goes on from there", () => {
    const [svg] = places();
    const rig = new EmberRig();
    const release = attachRig(rig, svg);
    vi.advanceTimersByTime(100);
    show("hidden");
    const clock = rig.clock;
    vi.advanceTimersByTime(5000);
    rig.become("working");
    vi.advanceTimersByTime(5000);
    expect(rig.clock).toBe(clock);
    show("visible");
    vi.advanceTimersByTime(50);
    expect(rig.clock).toBeGreaterThan(clock);
    expect(rig.clock).toBeLessThan(clock + .1);
    release();
  });

  it("runs what else moves in the same loop, with or without a rig, and stops with it", () => {
    const [svg] = places();
    const order: string[] = [];
    const rig = new EmberRig();
    vi.spyOn(rig, "step").mockImplementation(() => { order.push("rig"); });
    const release = attachRig(rig, svg);
    const stop = onFrame((dt) => { order.push(dt > 0 && dt < .04 ? "step" : "long"); });
    vi.advanceTimersByTime(40);
    expect(order.slice(0, 4)).toEqual(["step", "rig", "step", "rig"]);
    release();
    order.length = 0;
    vi.advanceTimersByTime(40);
    expect(order.length).toBeGreaterThan(1);
    stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("turns the eyes to a point on the screen", () => {
    const [svg] = places();
    vi.spyOn(svg, "getBoundingClientRect").mockReturnValue(new DOMRect(100, 100, 40, 45));
    const rig = new EmberRig();
    const release = attachRig(rig, svg);
    rig.watch(() => ({ x: 20, y: 122 }));
    vi.advanceTimersByTime(600);
    expect(rig.pose.lx).toBeLessThan(-1.2);
    release();
  });
});
