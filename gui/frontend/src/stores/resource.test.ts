import { afterEach, describe, expect, it, vi } from "vitest";
import { createResource } from "./resource";

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

afterEach(() => {
  vi.useRealTimers();
});

describe("createResource", () => {
  it("abortOnRelease aborts a released key's fetch and stops it loading; a re-watch fetches again", async () => {
    const signals: AbortSignal[] = [];
    const r = createResource(
      (_key, signal) => {
        signals.push(signal);
        return new Promise<string>((_resolve, reject) => {
          signal.addEventListener("abort", () => {
            reject(new DOMException("aborted", "AbortError"));
          });
        });
      },
      { abortOnRelease: true },
    );
    const release = r.watch("q");
    expect(r.store.getState().entries.q?.loading).toBe(true);
    release();
    expect(signals[0]?.aborted).toBe(true);
    await flush();
    expect(r.store.getState().entries.q).toEqual({ data: null, error: null, loading: false });
    r.watch("q");
    expect(signals).toHaveLength(2);
    expect(signals[1]?.aborted).toBe(false);
    // Without the option a released fetch runs on.
    const plain = createResource((_key, signal) => {
      signals.push(signal);
      return Promise.resolve("x");
    });
    plain.watch("p")();
    expect(signals[2]?.aborted).toBe(false);
  });

  it("readOnce holds its read past abortOnRelease until it ends, joins one in flight, and sends none beside a watch", async () => {
    const signals: AbortSignal[] = [];
    const reads = [deferred<string>(), deferred<string>()];
    const r = createResource(
      (_key, signal) => {
        const d = reads[signals.length] ?? deferred<string>();
        signals.push(signal);
        return d.promise;
      },
      { abortOnRelease: true },
    );
    let ended = false;
    void r.readOnce("a").then(() => {
      ended = true;
    });
    expect(r.watched()).toEqual(["a"]);
    await flush();
    expect(ended).toBe(false);
    expect(signals[0]?.aborted).toBe(false);
    // A watcher joining and leaving while it runs leaves it running.
    r.watch("a")();
    expect(signals).toHaveLength(1);
    expect(signals[0]?.aborted).toBe(false);
    reads[0]?.resolve("x");
    await flush();
    expect(ended).toBe(true);
    expect(r.watched()).toEqual([]);
    expect(r.store.getState().entries.a?.data).toBe("x");

    // A failed read ends it too, and is the entry's error, not a rejection.
    const once = r.readOnce("a");
    reads[1]?.reject(new Error("down"));
    await once;
    expect(r.store.getState().entries.a?.error).toBe("down");

    // Watched and idle: nothing to wait for, nothing sent.
    const release = r.watch("b");
    await flush();
    const sent = signals.length;
    await Promise.race([r.readOnce("b"), flush()]);
    expect(signals).toHaveLength(sent);
    release();
  });

  it("fetches watched keys only, once per invalidation, keeping data on error", async () => {
    const calls: string[] = [];
    let fail = false;
    const r = createResource((key) => {
      calls.push(key);
      return fail ? Promise.reject(new Error("down")) : Promise.resolve(`v-${key}-${String(calls.length)}`);
    });
    r.invalidate("a"); // nobody watches: no fetch
    expect(calls).toEqual([]);
    const release = r.watch("a");
    const release2 = r.watch("a"); // second watcher: no extra fetch
    await flush();
    expect(calls).toEqual(["a"]);
    expect(r.store.getState().entries.a).toEqual({ data: "v-a-1", error: null, loading: false });
    fail = true;
    r.invalidate((k) => k.startsWith("a"));
    await flush();
    expect(r.store.getState().entries.a).toMatchObject({ data: "v-a-1", error: "down", loading: false });
    release();
    expect(r.watched()).toEqual(["a"]);
    release2();
    release2(); // idempotent
    expect(r.watched()).toEqual([]);
    r.invalidate("a");
    expect(calls).toHaveLength(2);
  });

  it("coalesces invalidations during a fetch into one rerun", async () => {
    const pending: ReturnType<typeof deferred<string>>[] = [];
    const r = createResource(() => {
      const d = deferred<string>();
      pending.push(d);
      return d.promise;
    });
    r.watch("k");
    r.invalidate("k");
    r.invalidate("k");
    expect(pending).toHaveLength(1);
    pending[0]?.resolve("one");
    await flush();
    expect(pending).toHaveLength(2);
    pending[1]?.resolve("two");
    await flush();
    expect(pending).toHaveLength(2);
    expect(r.store.getState().entries.k?.data).toBe("two");
  });

  it("re-fetches watched keys every keepAliveMs until released", async () => {
    vi.useFakeTimers();
    let n = 0;
    const r = createResource(() => Promise.resolve(++n), { keepAliveMs: 1000 });
    const release = r.watch("k");
    await vi.advanceTimersByTimeAsync(2500);
    expect(n).toBe(3);
    release();
    await vi.advanceTimersByTimeAsync(5000);
    expect(n).toBe(3);
  });

  it("set writes data or an error, and supersedes a fetch in flight", async () => {
    const pending: ReturnType<typeof deferred<string>>[] = [];
    const r = createResource(() => {
      const d = deferred<string>();
      pending.push(d);
      return d.promise;
    });
    r.watch("k");
    expect(r.store.getState().entries.k?.loading).toBe(true);
    r.set("k", { data: "refreshed" });
    expect(r.store.getState().entries.k).toEqual({ data: "refreshed", error: null, loading: false });
    // The read that started before the set answers late: dropped.
    pending[0]?.resolve("older");
    await flush();
    expect(r.store.getState().entries.k).toEqual({ data: "refreshed", error: null, loading: false });
    // An error keeps the data.
    r.set("k", { error: "boom" });
    expect(r.store.getState().entries.k).toEqual({ data: "refreshed", error: "boom", loading: false });
    // Reads started after a set apply as usual.
    r.invalidate("k");
    pending[1]?.resolve("newer");
    await flush();
    expect(r.store.getState().entries.k).toEqual({ data: "newer", error: null, loading: false });
    // A set for a key nobody watches still records it (a later watch shows it while fetching).
    r.set("other", { data: "x" });
    expect(r.store.getState().entries.other?.data).toBe("x");
  });

  it("maxIdle drops the entries let go of longest ago, never one that is watched or being read", async () => {
    const reads = new Map<string, ReturnType<typeof deferred<string>>>();
    const r = createResource(
      (key) => {
        const d = deferred<string>();
        reads.set(key, d);
        return d.promise;
      },
      { maxIdle: 2 },
    );
    const keys = () => Object.keys(r.store.getState().entries);
    const look = async (key: string) => {
      const release = r.watch(key);
      reads.get(key)?.resolve(key);
      await flush();
      return release;
    };
    await look("watched");
    for (const key of ["a", "b"]) (await look(key))();
    (await look("a"))(); // seen again: b is the older one now
    r.watch("slow")(); // let go of before its read ended
    expect(keys()).toEqual(["watched", "a", "slow"]);
    (await look("c"))();
    expect(keys()).toEqual(["watched", "slow", "c"]);
    reads.get("slow")?.resolve("slow");
    await flush();
    r.set("told", { data: "x" }); // written with nobody watching: idle too
    expect(keys()).toEqual(["watched", "c", "told"]);
  });

  it("keep decides what an entry holds of a read and of a set, and runs only for what is kept", async () => {
    const d = deferred<string>();
    const kept: string[] = [];
    const r = createResource(() => d.promise, {
      keep: (key, word: string) => {
        kept.push(`${key}:${word}`);
        return word.length;
      },
    });
    r.watch("k");
    r.set("k", { data: "four" });
    d.resolve("superseded");
    await flush();
    expect(r.store.getState().entries.k?.data).toBe(4);
    expect(kept).toEqual(["k:four"]);
  });
});
