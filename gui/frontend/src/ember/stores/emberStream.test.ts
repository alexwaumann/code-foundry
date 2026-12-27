import { afterEach, describe, expect, it, vi } from "vitest";
import type { EmberBoardView } from "@/ember/api/ember";
import { EmberWorld } from "@/ember/test/emberBoard";

/** The board's stream, played by hand. */
interface Handlers { onEvent: (board: EmberBoardView) => void; onStatus: (status: string, err?: string) => void }
const streams = vi.hoisted(() => [] as unknown[]);
vi.mock("@/api/stream", async (orig) => ({
  ...(await orig<typeof import("@/api/stream")>()),
  runStream: (handlers: unknown) => {
    streams.push(handlers);
    return () => undefined;
  },
}));
const { holdEmberBoard, useEmberStore } = await import("./ember");

afterEach(() => { useEmberStore.setState({ board: null, error: null, run: 0 }); });

describe("the board's stream", () => {
  it("tells the first board of a stream, or after a retry, from those that follow it", () => {
    const board = new EmberWorld().board();
    const run = () => useEmberStore.getState().run;
    const open = () => {
      const release = holdEmberBoard();
      const stream = streams.at(-1) as Handlers;
      stream.onEvent({ ...board });
      return { release, stream };
    };
    const { release, stream } = open();
    const first = run();
    stream.onEvent({ ...board });
    expect(run()).toBe(first);
    stream.onStatus("retrying", "gone");
    stream.onEvent({ ...board });
    const again = run();
    expect(again).not.toBe(first);
    // The store still has the last board when another view opens the stream anew.
    release();
    open().release();
    expect(run()).not.toBe(again);
  });
});
