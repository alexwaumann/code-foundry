// @vitest-environment node
import { describe, expect, it } from "vitest";
import { Hub, SlowSubscriberError } from "./hub";

describe("Hub.subscribe with a limit", () => {
  it("drops a subscriber that far behind, after what was queued for it; the others keep theirs", async () => {
    const hub = new Hub<number>();
    const stop = new AbortController();
    const slow = hub.subscribe(stop.signal, [], 2);
    const other = hub.subscribe(stop.signal);
    const [first, kept] = [slow.next(), other.next()];
    // Read as it comes: never behind.
    hub.publish(0);
    expect((await first).value).toBe(0);
    for (const n of [1, 2, 3, 4]) hub.publish(n);
    expect([(await slow.next()).value, (await slow.next()).value]).toEqual([1, 2]);
    await expect(slow.next()).rejects.toBeInstanceOf(SlowSubscriberError);
    expect(hub.size).toBe(1);
    expect([(await kept).value, (await other.next()).value]).toEqual([0, 1]);
    stop.abort();
  });
});
