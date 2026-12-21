import { afterEach, expect, it, vi } from "vitest";
import { hearAWhile, LAST_WRITES_MS } from "./lastWrites";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("hears the window for a while, then lets it go", () => {
  vi.useFakeTimers();
  const heard: string[] = [];
  hearAWhile("message", (e) => heard.push(e.type));
  window.dispatchEvent(new Event("message"));
  vi.advanceTimersByTime(LAST_WRITES_MS);
  window.dispatchEvent(new Event("message"));
  expect(heard).toEqual(["message"]);
});

// A test's jsdom is gone when its file ends, and the while can outlast it: the teardown takes
// the window and its methods off the globals.
it("ends once the window is gone from the globals", () => {
  vi.useFakeTimers();
  const heard: string[] = [];
  hearAWhile("message", (e) => heard.push(e.type));
  for (const name of ["window", "addEventListener", "removeEventListener", "dispatchEvent"]) vi.stubGlobal(name, undefined);
  expect(() => vi.advanceTimersByTime(LAST_WRITES_MS)).not.toThrow();
  vi.unstubAllGlobals();
  window.dispatchEvent(new Event("message"));
  expect(heard).toEqual([]);
});
