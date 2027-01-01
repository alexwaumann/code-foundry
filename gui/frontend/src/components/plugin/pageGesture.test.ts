// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PageGesture, questionAnswer } from "./pageGesture";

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

it("lets a page act after a read of 3 s that it started with the click, for 2 s after the read", () => {
  const read = gesture.hold(7);
  expect(read).toBeDefined();
  wait(3000);
  expect(gesture.allows(0)).toBe(true);
  read?.end();
  wait(1999);
  expect(gesture.allows(0)).toBe(true);
  wait(1);
  expect(gesture.allows(0)).toBe(false);
});

it("holds nothing for a read that came without the press", () => {
  expect(gesture.hold(0)).toBeUndefined();
  wait(3000);
  expect(gesture.allows(0)).toBe(false);
});

it("lets reads hold the press no longer than a minute after the click, and a no still ends it", () => {
  for (let press = 7, n = 0; n < 59; press = 0, n++) {
    const read = gesture.hold(press);
    expect(read).toBeDefined();
    wait(1000);
    read?.end();
  }
  const last = gesture.hold(0);
  wait(1000);
  expect(gesture.allows(0)).toBe(false);
  last?.end();
  expect(gesture.hold(0)).toBeUndefined();
  expect(gesture.hold(8)).toBeDefined();
  gesture.start().end(true);
  expect(gesture.hold(0)).toBeUndefined();
});

it("takes a question's button as a click and its close as the end", () => {
  expect(questionAnswer({ status: "resolved", data: { button: "publish" } })).toBe("agreed");
  expect(questionAnswer({ status: "cancelled", reason: "escape" })).toBe("declined");
  // A pick, picker.show's.
  expect(questionAnswer({ status: "resolved", data: { item: "main" } })).toBe("agreed");
  expect(questionAnswer({ status: "cancelled", reason: "outside" })).toBe("declined");
  expect(gesture.allows(7)).toBe(true);
  const asked = gesture.start();
  asked.end(questionAnswer({ status: "cancelled", reason: "cancel" }) === "declined");
  // A page that asks again after the close: refused until the next click.
  expect(gesture.allows(0)).toBe(false);
  expect(gesture.allows(8)).toBe(true);
});
