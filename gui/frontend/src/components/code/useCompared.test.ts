import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useCompared } from "./useCompared";

/** What ends the comparison that goes on in turns. */
let finish: (() => void) | null = null;
let slow = false;
vi.mock("@/pagelib/code/turns", async (original) => {
  const real = await original<typeof import("@/pagelib/code/turns")>();
  return {
    ...real,
    // Without the app's limit in real time, which a pause of the machine can use up: `slow` says which way it goes.
    atOnce: <T>(steps: Generator<undefined, T>) => (slow ? null : real.atOnce(steps, Infinity)),
    inTurns: (steps: Generator<undefined, unknown>, wanted: () => boolean) =>
      new Promise((done) => {
        finish = () => {
          let step = steps.next();
          while (!step.done) step = steps.next();
          done(wanted() ? step.value : null);
        };
      }),
  };
});
afterEach(() => { slow = false; });

const side = (contents: string, name = "a.ts") => ({ name, contents });
const run = (now: ReturnType<typeof side>) => renderHook(({ now }) => useCompared(side("a\n"), now), { initialProps: { now } });
const end = () => act(async () => { finish?.(); await Promise.resolve(); });

describe("useCompared", () => {
  it("has the diff at once, and the same one for the same texts", () => {
    const { result, rerender } = run(side("b\n"));
    const diff = result.current;
    expect(diff?.additionLines).toEqual(["b\n"]);
    rerender({ now: side("b\n") });
    expect(result.current).toBe(diff);
    expect(renderHook(() => useCompared(null, side("b\n"))).result.current?.type).toBe("new");
  });

  it("shows a long comparison that began with the first render", async () => {
    slow = true;
    const { result } = run(side("b\n"));
    expect(result.current).toBeNull();
    await end();
    expect(result.current?.additionLines).toEqual(["b\n"]);
  });

  it("shows the diff before while two texts take long, and nothing of another file", async () => {
    const { result, rerender } = run(side("b\n"));
    slow = true;
    rerender({ now: side("c\n") });
    expect(result.current?.additionLines).toEqual(["b\n"]);
    const given = finish;
    rerender({ now: side("d\n") });
    await act(async () => { given?.(); await Promise.resolve(); });
    expect(result.current?.additionLines).toEqual(["b\n"]);
    await end();
    expect(result.current?.additionLines).toEqual(["d\n"]);
    rerender({ now: side("e\n", "b.ts") });
    expect(result.current).toBeNull();
    await end();
    expect(result.current?.additionLines).toEqual(["e\n"]);
  });
});
