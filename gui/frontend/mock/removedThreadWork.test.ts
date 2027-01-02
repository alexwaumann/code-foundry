// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ThreadState, ThreadStatus } from "../src/gen/codefoundry/v1/thread_lifecycle_pb";
import { MessageDelivery } from "../src/gen/codefoundry/v1/thread_pb";
import { World } from "./world";

// What was scripted for a thread ends with it (MockThreadLogs.still): a steer Claude was to read. It used to answer into the log of a thread that was gone, and its
// "thread not found" from a timer ended the mock.

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

/** s-1 connected and working, as a steer finds it. */
function working(world: World) {
  const s = world.thread("s-1");
  s.state = ThreadState.CONNECTED;
  world.setStatus(s, ThreadStatus.BUSY, "working");
  return s;
}

/** Removed the way a fixture that replaces its threads does: gone from the list, nothing stopped. */
function dropped(world: World, id: string) {
  world.threads.delete(id);
  world.threadListEvents.publish({ event: { case: "removedId", value: id } });
}

it.each<[string, (w: World) => void]>([
  [
    "removed",
    (w) => {
      w.forgetThread("s-1");
    },
  ],
  [
    "dropped from the list with its Claude still up",
    (w) => {
      dropped(w, "s-1");
    },
  ],
])("a steer to a thread that is then %s is never read or answered", (_name, remove) => {
  const world = new World();
  working(world);
  const steer = world.logs.send("s-1", "Also the tooltip", []).id ?? "";
  const texts = () => world.logs.itemsOf("s-1").filter((i) => i.payload?.case === "assistantText").length;
  const before = texts();
  remove(world);
  expect(() => vi.advanceTimersByTime(10_000)).not.toThrow();
  expect(texts()).toBe(before);
  const msg = world.logs.itemsOf("s-1").find((i) => i.id === steer);
  expect(msg?.payload?.case === "userMessage" && msg.payload.value.delivery).not.toBe(MessageDelivery.READ);
});
