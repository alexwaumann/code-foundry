// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BACKLOG_RETRY_MS, BACKLOG_STALL_MS, TerminalInput, WRITE_CHUNK } from "./input";

const enc = (s: string) => new TextEncoder().encode(s);
const flush = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

/** A TerminalInput whose Writes wait for the test: settle(id) ends the oldest one to that terminal. */
function scripted() {
  const writes: string[] = [];
  const open: { id: string; done: () => void; fail: (err: Error) => void }[] = [];
  const input = new TerminalInput((id, data) => {
    writes.push(`${id}:${new TextDecoder().decode(data)}`);
    return new Promise<void>((done, fail) => open.push({ id, done, fail }));
  });
  const take = (id: string) => {
    const i = open.findIndex((w) => w.id === id);
    const [write] = open.splice(i, 1);
    if (!write) throw new Error(`no write in flight to ${id}`);
    return write;
  };
  return {
    input,
    writes,
    settle: async (id: string) => {
      take(id).done();
      await flush();
    },
    reject: async (id: string, err: Error) => {
      take(id).fail(err);
      await flush();
    },
  };
}

const ignore = () => undefined;

describe("TerminalInput", () => {
  it("keeps one Write in flight per terminal and coalesces what waits, in order", async () => {
    const { input, writes, settle } = scripted();
    for (const key of ["a", "b", "c"]) input.send("t1", enc(key), ignore);
    expect(writes).toEqual(["t1:a"]);
    await settle("t1");
    expect(writes).toEqual(["t1:a", "t1:bc"]);
  });

  it("does not hold one terminal behind another's Write, or mix their keys", async () => {
    const { input, writes, settle } = scripted();
    input.send("t1", enc("a"), ignore);
    input.send("t1", enc("b"), ignore);
    input.send("t2", enc("x"), ignore);
    input.send("t2", enc("y"), ignore);
    expect(writes).toEqual(["t1:a", "t2:x"]);
    await settle("t2");
    await settle("t1");
    expect(writes).toEqual(["t1:a", "t2:x", "t2:y", "t1:b"]);
  });

  it("sends each key once", async () => {
    const { input, writes, settle } = scripted();
    input.send("t1", enc("a"), ignore);
    input.send("t1", enc("b"), ignore);
    await settle("t1");
    await settle("t1");
    input.send("t1", enc("c"), ignore);
    await settle("t1");
    expect(writes).toEqual(["t1:a", "t1:b", "t1:c"]);
  });

  it("drops what waits behind a failed Write, tells each sender once, and starts clean", async () => {
    const { input, writes, reject, settle } = scripted();
    const first = vi.fn();
    const second = vi.fn();
    const err = new Error("no such terminal");
    input.send("t1", enc("a"), first);
    input.send("t1", enc("b"), first);
    input.send("t1", enc("c"), second);
    await reject("t1", err);
    expect(writes).toEqual(["t1:a"]);
    expect(first.mock.calls).toEqual([[err]]);
    expect(second.mock.calls).toEqual([[err]]);
    input.send("t1", enc("d"), ignore);
    await settle("t1");
    expect(writes).toEqual(["t1:a", "t1:d"]);
  });

  it("leaves other terminals' keys alone when a Write fails", async () => {
    const { input, writes, reject, settle } = scripted();
    input.send("t1", enc("a"), ignore);
    input.send("t2", enc("x"), ignore);
    input.send("t2", enc("y"), ignore);
    await reject("t1", new Error("gone"));
    await settle("t2");
    expect(writes).toEqual(["t1:a", "t2:x", "t2:y"]);
  });

  it("holds nothing for a terminal once its keys are written or refused", async () => {
    const { input, reject, settle } = scripted();
    const queues = (input as unknown as { queues: Map<string, unknown> }).queues;
    input.send("t1", enc("a"), ignore);
    await settle("t1");
    expect(queues.size).toBe(0);
    input.send("closed", enc("b"), ignore);
    input.send("closed", enc("c"), ignore);
    await reject("closed", new Error("no such terminal"));
    expect(queues.size).toBe(0);
  });
});

class Backlog extends Error {}

/**
 * A TerminalInput whose Writes the test answers one at a time, recording each one's bytes:
 * accept() takes the oldest (adding it to `accepted`), refuse() rejects it as a full backlog, fail(err) with err.
 */
function answered() {
  const writes: Uint8Array[] = [];
  const accepted: Uint8Array[] = [];
  const open: { data: Uint8Array; done: () => void; fail: (err: Error) => void }[] = [];
  const input = new TerminalInput(
    (_id, data) => {
      writes.push(data.slice());
      return new Promise<void>((done, fail) => open.push({ data: data.slice(), done, fail }));
    },
    { isBacklog: (err) => err instanceof Backlog },
  );
  const take = () => {
    const w = open.shift();
    if (!w) throw new Error("no write in flight");
    return w;
  };
  return {
    input,
    writes,
    accepted,
    inFlight: () => open.length,
    accept: async () => {
      const w = take();
      accepted.push(w.data);
      w.done();
      await vi.advanceTimersByTimeAsync(0);
    },
    refuse: async () => {
      take().fail(new Backlog("terminal input backlog full"));
      await vi.advanceTimersByTimeAsync(0);
    },
    fail: async (err: Error) => {
      take().fail(err);
      await vi.advanceTimersByTimeAsync(0);
    },
  };
}

/** n bytes counting 0..250 over and over, so a slice out of place or twice shows. */
function bytes(n: number): Uint8Array {
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i++) out[i] = i % 251;
  return out;
}

function joined(chunks: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  let o = 0;
  for (const c of chunks) {
    out.set(c, o);
    o += c.length;
  }
  return out;
}

describe("TerminalInput with a paste larger than one Write", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("sends it in ordered slices of at most WRITE_CHUNK, one in flight", async () => {
    const { input, writes, inFlight, accept } = answered();
    const paste = bytes(200 * 1024);
    input.send("t1", paste, ignore);
    for (let i = 0; i < 4; i++) {
      expect(inFlight()).toBe(1);
      await accept();
    }
    expect(inFlight()).toBe(0);
    expect(writes.map((w) => w.length)).toEqual([WRITE_CHUNK, WRITE_CHUNK, WRITE_CHUNK, 200 * 1024 - 3 * WRITE_CHUNK]);
    expect(joined(writes)).toEqual(paste);
  });

  it("sends a slice refused for a full backlog again after a pause, with no gap or repeat", async () => {
    const { input, writes, accepted, inFlight, accept, refuse } = answered();
    const paste = bytes(3 * WRITE_CHUNK);
    const failed = vi.fn();
    input.send("t1", paste, failed);
    await accept();
    await refuse();
    expect(inFlight()).toBe(0);
    await vi.advanceTimersByTimeAsync(BACKLOG_RETRY_MS);
    expect(inFlight()).toBe(1);
    await accept();
    await accept();
    expect(failed).not.toHaveBeenCalled();
    expect(writes.map((w) => w.length)).toEqual([WRITE_CHUNK, WRITE_CHUNK, WRITE_CHUNK, WRITE_CHUNK]);
    expect(writes[1]).toEqual(writes[2]);
    expect(joined(accepted)).toEqual(paste);
  });

  it("gives up once nothing is accepted for BACKLOG_STALL_MS: tells each sender once, drops what waits, starts clean", async () => {
    const { input, writes, inFlight, accept, refuse } = answered();
    const paster = vi.fn();
    const typist = vi.fn();
    input.send("t1", bytes(2 * WRITE_CHUNK), paster);
    await accept();
    input.send("t1", enc("x"), typist);
    const start = Date.now();
    while (Date.now() - start < BACKLOG_STALL_MS) {
      await refuse();
      if (inFlight() === 0) await vi.advanceTimersByTimeAsync(BACKLOG_RETRY_MS);
    }
    if (inFlight() > 0) await refuse();
    expect(inFlight()).toBe(0);
    expect(paster).toHaveBeenCalledTimes(1);
    expect(paster.mock.calls[0]?.[0]).toBeInstanceOf(Backlog);
    expect(typist).toHaveBeenCalledTimes(1);
    const before = writes.length;
    input.send("t1", enc("y"), ignore);
    expect(writes.length).toBe(before + 1);
    expect(new TextDecoder().decode(writes.at(-1))).toBe("y");
    await accept();
  });

  it("counts the stall from the last accepted slice, so a slow reader never runs out", async () => {
    const { input, accepted, inFlight, accept, refuse } = answered();
    const failed = vi.fn();
    const paste = bytes(5 * WRITE_CHUNK);
    input.send("t1", paste, failed);
    await accept();
    // Each slice is refused for 8 s before it is taken: 32 s in all, never 10 s without progress.
    for (let slice = 1; slice < 5; slice++) {
      const start = Date.now();
      while (Date.now() - start < 8000) {
        await refuse();
        await vi.advanceTimersByTimeAsync(BACKLOG_RETRY_MS);
      }
      expect(inFlight()).toBe(1);
      await accept();
    }
    expect(failed).not.toHaveBeenCalled();
    expect(joined(accepted)).toEqual(paste);
  });

  it("does not send again after a failure that is not a full backlog", async () => {
    const { input, writes, inFlight, accept, fail } = answered();
    const failed = vi.fn();
    const err = new Error("Code Foundry's daemon is not reachable");
    input.send("t1", bytes(2 * WRITE_CHUNK), failed);
    await accept();
    await fail(err);
    await vi.advanceTimersByTimeAsync(BACKLOG_STALL_MS);
    expect(inFlight()).toBe(0);
    expect(writes).toHaveLength(2);
    expect(failed.mock.calls).toEqual([[err]]);
  });

  it("sends keys typed while a slice waits after the whole paste, in order", async () => {
    const { input, writes, accepted, accept, refuse } = answered();
    const paste = bytes(WRITE_CHUNK + 10);
    input.send("t1", paste, ignore);
    await refuse();
    input.send("t1", enc("a"), ignore);
    input.send("t1", enc("b"), ignore);
    await vi.advanceTimersByTimeAsync(BACKLOG_RETRY_MS);
    await accept();
    await accept();
    await accept();
    expect(writes.map((w) => w.length)).toEqual([WRITE_CHUNK, WRITE_CHUNK, 10, 2]);
    expect(new TextDecoder().decode(writes[3])).toBe("ab");
    expect(joined(accepted.slice(0, 2))).toEqual(paste);
  });

  it("sends a batch of WRITE_CHUNK bytes or fewer as one Write", async () => {
    const { input, writes, accept } = answered();
    input.send("t1", bytes(WRITE_CHUNK), ignore);
    await accept();
    expect(writes).toHaveLength(1);
  });
});
