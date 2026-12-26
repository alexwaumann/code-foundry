import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const reads = vi.hoisted(() => ({ list: [] as { key: string; finish: (fail?: boolean) => void; signal: AbortSignal }[] }));
vi.mock("@/api/gh", async (orig) => ({
  ...(await orig<typeof import("@/api/gh")>()),
  getPullRequestDetail: (slug: string, number: number, _refresh: boolean, _opts: unknown, signal: AbortSignal) =>
    new Promise((resolve, reject) => {
      const finish = (fail?: boolean) => {
        if (fail) reject(new Error("paused until 12:00: rate limit"));
        else resolve({ pullRequest: { repoSlug: "", revision: 0 } });
      };
      reads.list.push({ key: `${slug}#${String(number)}`, signal, finish });
    }),
}));

/** The daemon's reads ahead for a plugin's page (prefetchResource). */
const ahead = vi.hoisted(() => ({ list: [] as { resource: string; argsJson: string; thread: string }[], fail: "" }));
vi.mock("@/api/plugin", async (orig) => ({
  ...(await orig<typeof import("@/api/plugin")>()),
  prefetchResource: (resource: string, argsJson: string, thread: string) => {
    ahead.list.push({ resource, argsJson, thread });
    return ahead.fail ? Promise.reject(new Error(ahead.fail)) : Promise.resolve();
  },
}));

const { pullRequestDetailResource, usePollStore } = await import("./gh");
const { applyPluginEvent, usePluginsStore } = await import("./plugins");
const { useSettingsStore } = await import("./settings");
const { viewRoles } = await import("@/api/viewRoles");
const { armPrefetch, disarmPrefetch, pressPrefetch, resetPrefetch } = await import("./prPrefetch");
const { PREFETCH_BACKOFF_MS, PREFETCH_DWELL_MS, PREFETCH_MAX_CONCURRENT, PREFETCH_MAX_PER_WINDOW, PREFETCH_WINDOW_MS } = await import("./prefetch");

const key = (n: number) => `o/r#${String(n)}`;

const detail = (plugin: string, builtInFor?: string) => ({
  id: "detail", title: "Detail", icon: "", scope: "pr", when: "", provides: "pr", builtInFor,
  showCommand: `plugin.${plugin}.show.detail`, kind: `plugin.${plugin}.detail`,
});
/**
 * What draws pull request tabs: the app's original; a plugin chosen in Settings; the view's
 * built-in, a plugin the app's map names (the daemon marks it); or the built-in standing in for a
 * chosen plugin that is off.
 */
function drawnBy(by: "original" | "chosen" | "builtIn" | "standIn"): void {
  const plugins = [
    ...(by === "chosen" || by === "standIn" ? [{ name: "reviews", displayName: "Reviews", enabled: by === "chosen", state: "running", needsConsent: false, surfaces: [detail("reviews")] }] : []),
    ...(by === "builtIn" || by === "standIn" ? [{ name: "views", displayName: "Views", enabled: true, state: "running", needsConsent: false, builtIn: true, surfaces: [detail("views", "pr")] }] : []),
  ] as never[];
  usePluginsStore.setState(applyPluginEvent({ byName: {}, order: [], loaded: false, epoch: 0, dirs: null }, { kind: "snapshot", plugins }));
  useSettingsStore.setState({ snapshot: { values: { [viewRoles.pr.setting]: by === "chosen" || by === "standIn" ? "plugin.reviews.detail" : "" } } as never });
}
const asked = () => reads.list.map((r) => r.key);

/** Lets a read's end reach the resource and the prefetch's own bookkeeping. */
async function finishAll(fail = false): Promise<void> {
  for (const r of reads.list) r.finish(fail);
  await vi.advanceTimersByTimeAsync(0);
}

/** Rests on row n for a full dwell. */
async function dwell(n: number, el: Element | null = null): Promise<void> {
  armPrefetch(key(n), el);
  await vi.advanceTimersByTimeAsync(PREFETCH_DWELL_MS);
}

beforeEach(() => {
  vi.useFakeTimers();
  reads.list = [];
  ahead.list = [];
  drawnBy("original");
  ahead.fail = "";
  resetPrefetch();
  pullRequestDetailResource.store.setState({ entries: {} });
  usePollStore.setState({ lastError: "" });
});

afterEach(async () => {
  await finishAll(); // the resource is one for the file: no read may outlive its test
  vi.useRealTimers();
});

describe("the dwell", () => {
  it("reads after the dwell, not before; leaving the row first reads nothing", async () => {
    armPrefetch(key(1));
    await vi.advanceTimersByTimeAsync(PREFETCH_DWELL_MS - 1);
    expect(asked()).toEqual([]);
    disarmPrefetch(key(1));
    await vi.advanceTimersByTimeAsync(PREFETCH_DWELL_MS);
    expect(asked()).toEqual([]);
    await dwell(2);
    expect(asked()).toEqual([key(2)]);
  });

  it("a fast sweep across thirty rows reads only the row it stops on", async () => {
    for (let n = 1; n <= 30; n++) {
      armPrefetch(key(n));
      await vi.advanceTimersByTimeAsync(PREFETCH_DWELL_MS / 3);
      disarmPrefetch(key(n));
    }
    await dwell(31);
    expect(asked()).toEqual([key(31)]);
  });

  it("a press reads at once, ends the dwell of its row, and stays within the caps", async () => {
    armPrefetch(key(1));
    pressPrefetch(key(1));
    expect(asked()).toEqual([key(1)]);
    await vi.advanceTimersByTimeAsync(PREFETCH_DWELL_MS);
    expect(asked()).toEqual([key(1)]);
    for (let n = 2; n <= 10; n++) pressPrefetch(key(n));
    expect(asked()).toHaveLength(PREFETCH_MAX_CONCURRENT);
  });

  it("leaving a row does not end the dwell of the one after it", async () => {
    armPrefetch(key(1));
    armPrefetch(key(2));
    disarmPrefetch(key(1));
    await vi.advanceTimersByTimeAsync(PREFETCH_DWELL_MS);
    expect(asked()).toEqual([key(2)]);
  });
});

describe("scrolling", () => {
  const list = document.createElement("div");
  const row = document.createElement("div");
  list.append(row);
  const other = document.createElement("div");
  document.body.append(list, other);
  const scroll = (el: Element) => el.dispatchEvent(new Event("scroll"));

  it("rows passing under a still pointer read nothing; the one it stops on does", async () => {
    for (let n = 1; n <= 10; n++) {
      armPrefetch(key(n), row);
      await vi.advanceTimersByTimeAsync(PREFETCH_DWELL_MS / 2);
      scroll(list);
    }
    await vi.advanceTimersByTimeAsync(PREFETCH_DWELL_MS);
    expect(asked()).toEqual([]);
    await dwell(11, row);
    expect(asked()).toEqual([key(11)]);
  });

  it("a scroll elsewhere (a thread streaming beside the list) does not count", async () => {
    armPrefetch(key(1), row);
    scroll(other);
    await vi.advanceTimersByTimeAsync(PREFETCH_DWELL_MS);
    expect(asked()).toEqual([key(1)]);
  });

  it("the keyboard's cursor scrolls its own row into view: that does not end its dwell", async () => {
    armPrefetch(key(1));
    scroll(list);
    await vi.advanceTimersByTimeAsync(PREFETCH_DWELL_MS);
    expect(asked()).toEqual([key(1)]);
  });
});

describe("the caps", () => {
  it("runs a few at a time and drops the rest, without queueing them", async () => {
    for (let n = 1; n <= PREFETCH_MAX_CONCURRENT + 2; n++) await dwell(n);
    expect(asked()).toEqual([key(1), key(2)]);
    await finishAll();
    await vi.advanceTimersByTimeAsync(PREFETCH_DWELL_MS * 3);
    expect(reads.list).toHaveLength(PREFETCH_MAX_CONCURRENT);
    await dwell(9);
    expect(asked()).toEqual([key(1), key(2), key(9)]);
  });

  it("a slow sweep, dwelling on every row, stops at the window's cap until the window moves", async () => {
    for (let n = 1; n <= 30; n++) {
      await dwell(n);
      await finishAll();
    }
    expect(reads.list).toHaveLength(PREFETCH_MAX_PER_WINDOW);
    await vi.advanceTimersByTimeAsync(PREFETCH_WINDOW_MS);
    await dwell(31);
    expect(reads.list).toHaveLength(PREFETCH_MAX_PER_WINDOW + 1);
  });

  it("no repeat for a key with data or a read in flight", async () => {
    await dwell(1);
    await dwell(1);
    expect(reads.list).toHaveLength(1);
    await finishAll();
    await dwell(1);
    expect(reads.list).toHaveLength(1);
  });

  it("an open surface's read counts: nothing is sent beside it", async () => {
    const release = pullRequestDetailResource.watch(key(1));
    await dwell(1);
    expect(reads.list).toHaveLength(1);
    release();
  });
});

describe("a rate limit", () => {
  it("nothing while the poll is failing, and again once it recovers", async () => {
    usePollStore.setState({ lastError: "paused until 12:00: rate limit" });
    await dwell(1);
    expect(asked()).toEqual([]);
    usePollStore.setState({ lastError: "" });
    await dwell(1);
    expect(asked()).toEqual([key(1)]);
  });

  it("one failed prefetch stops them all for the backoff, the failed key too", async () => {
    await dwell(1);
    await finishAll(true);
    expect(pullRequestDetailResource.store.getState().entries[key(1)]?.error).toContain("rate limit");
    await dwell(2);
    await dwell(1);
    expect(asked()).toEqual([key(1)]);
    await vi.advanceTimersByTimeAsync(PREFETCH_BACKOFF_MS);
    await dwell(2);
    expect(asked()).toEqual([key(1), key(2)]);
  });
});

describe("a prefetch and the abort on release", () => {
  it("is not aborted by its own watch, and a surface opening on it joins the read and holds it past the prefetch's end", async () => {
    await dwell(1);
    expect(reads.list[0]?.signal.aborted).toBe(false);
    const release = pullRequestDetailResource.watch(key(1));
    expect(reads.list).toHaveLength(1);
    await finishAll();
    expect(pullRequestDetailResource.watched()).toEqual([key(1)]);
    release();
    expect(pullRequestDetailResource.watched()).toEqual([]);
  });

  it("a bare watch(key)() would abort: this is why nobody may use it on the detail", () => {
    pullRequestDetailResource.watch(key(1))();
    expect(reads.list[0]?.signal.aborted).toBe(true);
  });
});

describe("a plugin's page of the tab", () => {
  const forPage = (n: number, thread: string) => ({ resource: "pr.get", argsJson: `{"repo":"o/r","number":${String(n)}}`, thread });

  it("is read ahead in the daemon as the page asks: the pull request, in the thread of the tab the click opens", async () => {
    drawnBy("chosen");
    armPrefetch(key(1), null, "thread:t-1");
    await vi.advanceTimersByTimeAsync(PREFETCH_DWELL_MS);
    expect(ahead.list).toEqual([forPage(1, "t-1")]);
    // The app's own view of the tab still has its read, for when the plugin is off or broken.
    expect(asked()).toEqual([key(1)]);
  });

  it("the built-in's page is one: alone, or standing in for a chosen plugin that is off", async () => {
    for (const [n, by] of [[1, "builtIn"], [2, "standIn"]] as const) {
      drawnBy(by);
      armPrefetch(key(n), null, "thread:t-1");
      await vi.advanceTimersByTimeAsync(PREFETCH_DWELL_MS);
      await finishAll();
    }
    expect(ahead.list).toEqual([forPage(1, "t-1"), forPage(2, "t-1")]);
  });

  it("is read ahead even when this window has read the pull request: the page does not read the window's", async () => {
    drawnBy("chosen");
    await dwell(1);
    await finishAll();
    reads.list = [];
    armPrefetch(key(1), null, "thread:t-2");
    await vi.advanceTimersByTimeAsync(PREFETCH_DWELL_MS);
    expect(asked()).toEqual([]);
    expect(ahead.list.map((r) => r.thread)).toEqual(["", "t-2"]);
  });

  it("nothing is asked of the daemon while the app's own view draws the tab", async () => {
    armPrefetch(key(1), null, "thread:t-1");
    await vi.advanceTimersByTimeAsync(PREFETCH_DWELL_MS);
    expect(asked()).toEqual([key(1)]);
    expect(ahead.list).toEqual([]);
  });

  it("a failed read ahead stops the next ones for the backoff, as a failed read does", async () => {
    drawnBy("chosen");
    ahead.fail = "paused until 12:00: rate limit";
    armPrefetch(key(1), null, "thread:t-1");
    await vi.advanceTimersByTimeAsync(PREFETCH_DWELL_MS);
    await finishAll();
    armPrefetch(key(2), null, "thread:t-1");
    await vi.advanceTimersByTimeAsync(PREFETCH_DWELL_MS);
    expect(ahead.list).toEqual([forPage(1, "t-1")]);
  });
});
