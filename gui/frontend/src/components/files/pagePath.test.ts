import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { lookAtPath } from "@/api/files";
import { findMissing } from "./findMissing";
import { PRESSED_MS, pressPagePath, resetPressedPath, takePressedPath } from "./pagePath";

vi.mock("@/api/files", () => ({ lookAtPath: vi.fn() }));
vi.mock("./findMissing", () => ({ findMissing: vi.fn() }));

const a = { project: "p1", base: "/w", path: "src/a.ts", named: false };

beforeEach(() => {
  resetPressedPath();
  vi.mocked(lookAtPath).mockReset().mockImplementation((base, path) => Promise.resolve({ path: `${base}/${path}`, isDir: false, notFound: false }));
  vi.mocked(findMissing).mockReset();
});
afterEach(() => vi.useRealTimers());

describe("a press's find", () => {
  it("goes to the first taker only, and a second press of the same file starts no other", async () => {
    pressPagePath(a);
    pressPagePath(a);
    expect(lookAtPath).toHaveBeenCalledTimes(1);
    await expect(takePressedPath(a)).resolves.toBe("/w/src/a.ts");
    expect(takePressedPath(a)).toBeUndefined();
  });

  it.each([
    ["another file", { ...a, path: "src/b.ts" }],
    ["another project", { ...a, project: "p2" }],
    ["a file to make", { ...a, named: true }],
  ])("is not for %s", (_name, other) => {
    pressPagePath(a);
    expect(takePressedPath(other)).toBeUndefined();
    expect(takePressedPath(a)).toBeDefined();
  });

  it("is too old after PRESSED_MS, and a new press then starts again", () => {
    vi.useFakeTimers();
    pressPagePath(a);
    vi.advanceTimersByTime(PRESSED_MS);
    expect(takePressedPath(a)).toBeUndefined();
    pressPagePath(a);
    expect(lookAtPath).toHaveBeenCalledTimes(2);
    expect(takePressedPath(a)).toBeDefined();
  });

  it("looks elsewhere for a missing file, but not for one a request names", async () => {
    vi.mocked(lookAtPath).mockResolvedValue({ path: "/w/a.ts", isDir: false, notFound: true });
    vi.mocked(findMissing).mockResolvedValue("/w/src/a.ts");
    pressPagePath({ ...a, path: "a.ts" });
    await expect(takePressedPath({ ...a, path: "a.ts" })).resolves.toBe("/w/src/a.ts");
    pressPagePath({ ...a, path: "a.ts", named: true });
    await expect(takePressedPath({ ...a, path: "a.ts", named: true })).resolves.toBe("/w/a.ts");
    expect(findMissing).toHaveBeenCalledTimes(1);
  });

  it("hands a failure to its taker, and none is unhandled when nobody takes it", async () => {
    vi.mocked(lookAtPath).mockRejectedValue(new Error("gone"));
    pressPagePath({ ...a, path: "x.ts" });
    pressPagePath(a);
    await expect(takePressedPath(a)).rejects.toThrow("gone");
  });
});
