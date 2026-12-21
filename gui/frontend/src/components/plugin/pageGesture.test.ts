// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PageGesture } from "./pageGesture";

let gesture: PageGesture;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["performance"] });
  gesture = new PageGesture();
});
afterEach(() => { vi.useRealTimers(); });
const wait = (ms: number) => { vi.advanceTimersByTime(ms); };

it("lets nothing start without a click", () => {
  expect(gesture.allows(0)).toBe(false);
});

it("lets one click start several actions at once", () => {
  for (let i = 0; i < 3; i++) {
    expect(gesture.allows(7)).toBe(true);
    gesture.start();
  }
});

it("lets an action follow another that took long, for 2 s after it", () => {
  expect(gesture.allows(7)).toBe(true);
  const slow = gesture.start();
  wait(9000);
  expect(gesture.allows(0)).toBe(true);
  slow.end();
  wait(1999);
  expect(gesture.allows(0)).toBe(true);
  wait(1);
  expect(gesture.allows(0)).toBe(false);
  expect(gesture.allows(8)).toBe(true);
});

it("ends a chain a minute after the click, even while an action runs", () => {
  let ran = 0;
  for (let press = 7; gesture.allows(press); press = 0) {
    const action = gesture.start();
    wait(1000);
    action.end();
    ran++;
  }
  expect(ran).toBe(60);
  gesture.start();
  expect(gesture.allows(0)).toBe(false);
});

it("takes a yes as a click and a no as the end", () => {
  expect(gesture.allows(7)).toBe(true);
  const asked = gesture.start();
  wait(80_000);
  expect(gesture.allows(0)).toBe(false);
  asked.agreed();
  asked.end();
  expect(gesture.allows(0)).toBe(true);
  gesture.start().end(true);
  expect(gesture.allows(0)).toBe(false);
  // Nor for the click that it came from.
  expect(gesture.allows(7)).toBe(false);
  expect(gesture.allows(8)).toBe(true);
});

it("leaves a newer click alone when an action of the last one is declined", () => {
  gesture.allows(7);
  const first = gesture.start();
  gesture.allows(8);
  first.end(true);
  expect(gesture.allows(8)).toBe(true);
});

it("lets the actions of two clicks go on side by side", () => {
  gesture.allows(7);
  const slow = gesture.start();
  gesture.allows(8);
  gesture.start().end();
  wait(5000);
  slow.end();
  expect(gesture.allows(0)).toBe(true);
});

it("takes a pick in the tab's menu as a click, and forgets all when the page goes", () => {
  gesture.pick();
  wait(1999);
  expect(gesture.allows(0)).toBe(true);
  gesture.start();
  gesture.reset();
  expect(gesture.allows(0)).toBe(false);
});
