interface QueuedKey {
  data: Uint8Array;
  failed: (err: unknown) => void;
}

function concat(chunks: readonly Uint8Array[]): Uint8Array {
  if (chunks.length === 1 && chunks[0]) return chunks[0];
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  let o = 0;
  for (const c of chunks) {
    out.set(c, o);
    o += c.length;
  }
  return out;
}

/** The most one Write carries: a paste goes out in slices of this size, one at a time. */
export const WRITE_CHUNK = 64 * 1024;

/** How long to wait before sending a slice again after the daemon said its input backlog is full. */
export const BACKLOG_RETRY_MS = 50;

/**
 * How long the daemon may refuse slices for a full backlog with none accepted before the rest is
 * dropped: the program is not reading its input. Counted from the last accepted slice, so a slow
 * reader that keeps reading never runs out.
 */
export const BACKLOG_STALL_MS = 10_000;

export interface TerminalInputOptions {
  /**
   * Whether a Write was refused because the terminal's input backlog is full (the daemon queued
   * none of it, so the same bytes may be sent again). Left out, nothing is retried.
   */
  isBacklog?: (err: unknown) => boolean;
}

const wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

/**
 * Typed input on its way to the daemon: per terminal, one Write in flight and later bytes
 * coalesced, so keys cannot reorder across concurrent requests. It outlives any one view,
 * because a remount (cmd+j) brings a new AttachController while the old one's keys still
 * wait: the app keeps one of these for all of them (TerminalHost). A queue exists only while
 * it has something to send, so a closed terminal's goes with its failed Write.
 *
 * The daemon holds at most 1 MiB of input a program has not read, and refuses a Write that would
 * pass it (queuing none of it). So a batch goes out in WRITE_CHUNK slices, and a slice refused for
 * the backlog is sent again until the program reads or BACKLOG_STALL_MS passes without progress.
 * Any other failure is not retried: after a transport error the bytes may have landed.
 */
export class TerminalInput {
  private readonly queues = new Map<string, QueuedKey[]>();

  private readonly isBacklog: (err: unknown) => boolean;

  constructor(
    private readonly write: (id: string, data: Uint8Array) => Promise<void>,
    options: TerminalInputOptions = {},
  ) {
    this.isBacklog = options.isBacklog ?? (() => false);
  }

  /** Queues data for terminal id. `failed` runs if it, or a key ahead of it, cannot be written. */
  send(id: string, data: Uint8Array, failed: (err: unknown) => void): void {
    const queue = this.queues.get(id);
    if (queue) {
      queue.push({ data, failed });
      return;
    }
    const started = [{ data, failed }];
    this.queues.set(id, started);
    void this.flush(id, started);
  }

  private async flush(id: string, queue: QueuedKey[]): Promise<void> {
    try {
      while (queue.length > 0) {
        const keys = queue.splice(0);
        try {
          await this.writeAll(id, concat(keys.map((k) => k.data)));
        } catch (err) {
          // Later keys would land with a hole before them.
          const dropped = [...keys, ...queue.splice(0)];
          for (const failed of new Set(dropped.map((k) => k.failed))) failed(err);
        }
      }
    } finally {
      this.queues.delete(id);
    }
  }

  /** Sends data in WRITE_CHUNK slices, in order, each sent again while the backlog is full. */
  private async writeAll(id: string, data: Uint8Array): Promise<void> {
    let progress = Date.now();
    let o = 0;
    do {
      const slice = data.length <= WRITE_CHUNK ? data : data.subarray(o, o + WRITE_CHUNK);
      for (;;) {
        try {
          await this.write(id, slice);
          progress = Date.now();
          break;
        } catch (err) {
          if (!this.isBacklog(err) || Date.now() - progress >= BACKLOG_STALL_MS) throw err;
          await wait(BACKLOG_RETRY_MS);
        }
      }
      o += WRITE_CHUNK;
    } while (o < data.length);
  }
}
