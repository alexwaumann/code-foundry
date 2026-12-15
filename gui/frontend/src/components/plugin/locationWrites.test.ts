import { expect, it, vi } from "vitest";
import type { LocationChange } from "@/pagelib/view";
import { locationWrites } from "./locationWrites";

const sent = vi.hoisted(() => ({ answers: [] as (() => void)[] }));
vi.mock("@/shell/host", () => ({ tabParamsSent: () => new Promise<void>((resolve) => { sent.answers.push(resolve); }) }));

it("sends one at a time, and what came meanwhile after it as one", async () => {
  const kept: LocationChange[] = [];
  const write = locationWrites("diff", "t-1", (change) => kept.push(change));
  expect(write({ path: "b.ts", oldPath: "a.ts" })).toBeUndefined();
  expect(write({ path: "c.ts", oldPath: "x.ts" })).toBeUndefined();
  expect(write({ base: { kind: "index" } })).toBeUndefined();
  expect(write({ path: "d.ts" })).toBeUndefined();
  // One that is refused changes nothing of the others.
  expect(write({ path: "/d.ts" })).toMatch(/^path is not/);
  expect(kept).toEqual([{ path: "b.ts", oldPath: "a.ts" }]);
  for (let i = 0; i < 2; i++) {
    sent.answers.at(-1)?.();
    await Promise.resolve();
    await Promise.resolve();
    expect(kept).toEqual([{ path: "b.ts", oldPath: "a.ts" }, { base: { kind: "index" }, path: "d.ts", oldPath: null }]);
  }
  // Nothing waits any more.
  write({ path: "e.ts" });
  expect(kept).toHaveLength(3);
});
