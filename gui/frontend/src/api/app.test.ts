import { beforeEach, describe, expect, it, vi } from "vitest";

const listeners = new Map<string, (ev: { data: unknown }) => void>();
vi.mock("@wailsio/runtime", () => ({
  Browser: { OpenURL: vi.fn() },
  Events: {
    On: (name: string, fn: (ev: { data: unknown }) => void) => {
      listeners.set(name, fn);
      return () => listeners.delete(name);
    },
  },
}));

const binding = vi.hoisted(() => ({ host: false, picked: null as string[] | null, startDir: "", calls: [] as string[] }));
vi.mock("../../bindings/github.com/alexwaumann/code-foundry/gui/appservice", () => ({
  Info: () => (binding.host ? Promise.resolve({ version: "v1" }) : Promise.reject(new Error("no host"))),
  QuitHeard: () => {
    binding.calls.push("heard");
    return Promise.resolve();
  },
  QuitStillAsking: () => {
    binding.calls.push("still");
    return Promise.resolve();
  },
  QuitAnswered: (quit: boolean) => {
    binding.calls.push(`answered ${String(quit)}`);
    return Promise.resolve();
  },
  PickFiles: (startDir: string) => {
    binding.startDir = startDir;
    return Promise.resolve(binding.picked);
  },
}));

beforeEach(() => {
  vi.resetModules();
  listeners.clear();
  binding.host = false;
  binding.picked = null;
  binding.startDir = "";
  binding.calls = [];
});

describe("filesDroppedOf", () => {
  it.each([
    { name: "a drop", data: { paths: ["/a/x.png", "/b"], target: "r1" }, want: { paths: ["/a/x.png", "/b"], target: "r1" } },
    { name: "no target id", data: { paths: ["/a"], target: "" }, want: { paths: ["/a"], target: "" } },
    { name: "drops empty and non-string paths", data: { paths: ["", 3, "/a"], target: "r1" }, want: { paths: ["/a"], target: "r1" } },
    { name: "no paths left", data: { paths: [""], target: "r1" }, want: null },
    { name: "paths not a list", data: { paths: "/a", target: "r1" }, want: null },
    { name: "target missing", data: { paths: ["/a"] }, want: null },
    { name: "null", data: null, want: null },
    { name: "a string", data: "/a", want: null },
  ])("$name", async ({ data, want }) => {
    const { filesDroppedOf } = await import("./app");
    expect(filesDroppedOf(data)).toEqual(want);
  });
});

describe("onFilesDropped", () => {
  it("calls back with each well-formed drop and unsubscribes", async () => {
    const { EVENT_FILES_DROPPED, onFilesDropped } = await import("./app");
    const got: unknown[] = [];
    const off = onFilesDropped((d) => got.push(d));
    const fire = listeners.get(EVENT_FILES_DROPPED);
    expect(EVENT_FILES_DROPPED).toBe("app:files-dropped");
    fire?.({ data: { paths: ["/a/x.png"], target: "r1" } });
    fire?.({ data: { nonsense: true } });
    expect(got).toEqual([{ paths: ["/a/x.png"], target: "r1" }]);
    off();
    expect(listeners.has(EVENT_FILES_DROPPED)).toBe(false);
  });
});

describe("pickFiles", () => {
  it("is null without a host (the binding is not called)", async () => {
    const { pickFiles } = await import("./app");
    expect(await pickFiles("/src/web")).toBeNull();
    expect(binding.startDir).toBe("");
  });

  it("returns the host's paths, [] for a cancel", async () => {
    binding.host = true;
    const { pickFiles } = await import("./app");
    binding.picked = ["/src/web/a.png", "/src/web/notes.txt"];
    expect(await pickFiles("/src/web")).toEqual(["/src/web/a.png", "/src/web/notes.txt"]);
    expect(binding.startDir).toBe("/src/web");
    binding.picked = null;
    expect(await pickFiles("")).toEqual([]);
  });
});

describe("scaleNativeDrops", () => {
  it("turns the host's view points into whole CSS px at the window zoom", async () => {
    const { scaleNativeDrops } = await import("./app");
    const over: number[][] = [];
    const dropped: [string[], number, number][] = [];
    const hooks = {
      handleDragOver: (x: number, y: number) => over.push([x, y]),
      handlePlatformFileDrop: (files: string[], x: number, y: number) => dropped.push([files, x, y]),
    };
    let zoom = 1.5;
    expect(scaleNativeDrops(hooks, () => zoom)).toBe(true);
    hooks.handleDragOver(698.25, 1039);
    hooks.handlePlatformFileDrop(["/a/x.png"], 698.25, 1039);
    // 698.25 / 1.5 = 465.5 and 1039 / 1.5 = 692.67: rounded, since the host refuses a fraction.
    expect(over).toEqual([[466, 693]]);
    expect(dropped).toEqual([[["/a/x.png"], 466, 693]]);
    zoom = 1;
    hooks.handleDragOver(300, 200);
    expect(over[1]).toEqual([300, 200]);
  });

  it("waits for the runtime's hooks", async () => {
    const { scaleNativeDrops } = await import("./app");
    expect(scaleNativeDrops(undefined, () => 1)).toBe(false);
    expect(scaleNativeDrops({}, () => 1)).toBe(false);
  });
});

describe("onQuit", () => {
  it.each([
    { name: "a ⌘Q", data: { asks: true, ends: "" }, want: [true, ""] },
    { name: "a relaunch", data: { asks: false, ends: "" }, want: [false, ""] },
    { name: "a log out", data: { asks: true, ends: "logout" }, want: [true, "logout"] },
    { name: "a restart", data: { asks: true, ends: "restart" }, want: [true, "restart"] },
    { name: "a shutdown", data: { asks: true, ends: "shutdown" }, want: [true, "shutdown"] },
    { name: "an end it does not know asks as a quit", data: { asks: true, ends: "sleep" }, want: [true, ""] },
    { name: "a host that sends whether it asks", data: false, want: [false, ""] },
  ])("hears $name", async ({ data, want }) => {
    const { onQuit } = await import("./app");
    const got: unknown[] = [];
    onQuit((asks, ends) => {
      got.push(asks, ends);
      return Promise.resolve(true);
    });
    listeners.get("app:quit")?.({ data });
    expect(got).toEqual(want);
  });

  it.each([
    { name: "lets a quit of the app go", ends: "", want: "answered true" },
    { name: "calls a log out off", ends: "logout", want: "answered false" },
    { name: "calls a shutdown off", ends: "shutdown", want: "answered false" },
  ])("on a failure, $name", async ({ ends, want }) => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const { onQuit } = await import("./app");
      onQuit(() => Promise.reject(new Error("broken")));
      listeners.get("app:quit")?.({ data: { asks: true, ends } });
      await vi.waitFor(() => {
        expect(binding.calls).toContain(want);
      });
    } finally {
      warn.mockRestore();
    }
  });

  it("says every second that it still asks, until it answers", async () => {
    vi.useFakeTimers();
    try {
      const { onQuit } = await import("./app");
      let answer: (quit: boolean) => void = () => {};
      onQuit(() => new Promise<boolean>((done) => (answer = done)));
      listeners.get("app:quit")?.({ data: { asks: true, ends: "logout" } });
      await vi.advanceTimersByTimeAsync(2500);
      expect(binding.calls).toEqual(["heard", "still", "still"]);
      answer(false);
      await vi.advanceTimersByTimeAsync(3000);
      expect(binding.calls).toEqual(["heard", "still", "still", "answered false"]);
    } finally {
      vi.useRealTimers();
    }
  });
});
