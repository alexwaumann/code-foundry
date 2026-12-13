/**
 * EventService's one fan-out, as internal/api/events_hub.go: every live event is numbered
 * (Event.seq 1, 2, 3, ... for the daemon's lifetime, the same seq on every stream) and
 * stamped with the epoch (the daemon instance), and the last 4096 are kept so a stream can
 * resume with since_seq instead of taking the snapshots again. Transient events (UI
 * intents) are numbered but never kept: no snapshot restores them, and a resume does not
 * replay them. Snapshots and heartbeats are a stream's own: epoch, no seq.
 *
 * A daemon restart (World.restartDaemon) draws a new epoch and starts the numbering over.
 */
import { randomBytes } from "node:crypto";
import { EventSource } from "../src/gen/codefoundry/v1/events_pb";
import type { EventInit } from "./world";

/** eventLogSize. */
export const EVENT_LOG_SIZE = 4096;

/** One event of a source, as the hub carries it. */
export interface SourcedEvent {
  source: EventSource;
  event: EventInit;
}

/** The sources whose events are transient (the daemon's transient topics). */
const TRANSIENT = new Set<EventSource>([EventSource.UI]);

/** newEpoch: 12 random hex digits. */
function newEpoch(): string {
  return randomBytes(6).toString("hex");
}

interface Client {
  want: (s: EventSource) => boolean;
  push: (e: SourcedEvent) => void;
  end: () => void;
}

/** A stream's end of the hub, joined at once (join) so nothing published after it is lost. */
export interface HubClient {
  /** The kept events after since_seq the stream wants, when it resumes; undefined: take the snapshots. */
  replay: SourcedEvent[] | undefined;
  /** The live events from the moment of the join, until the signal aborts or the hub ends it. */
  live: AsyncGenerator<SourcedEvent>;
  /** Also release a join that ended while still sending its snapshot. */
  leave: () => void;
}

export class EventHub {
  private epochValue = newEpoch();
  private seq = 0n;
  /** A stream that has every event up to floor can resume from the log. */
  private floor = 0n;
  private readonly log: SourcedEvent[] = [];
  private readonly clients = new Set<Client>();
  /** How many events each source has published in the mock's lifetime. */
  private readonly counts = new Map<EventSource, number>();

  get epoch(): string {
    return this.epochValue;
  }

  /** The streams joined now. */
  get size(): number {
    return this.clients.size;
  }

  /** Numbers and stamps the event, keeps it unless transient, and queues it to every stream that wants its source. */
  publish(v: SourcedEvent): number {
    this.seq++;
    this.counts.set(v.source, (this.counts.get(v.source) ?? 0) + 1);
    const e: SourcedEvent = { source: v.source, event: { ...v.event, seq: this.seq, epoch: this.epochValue } };
    if (!TRANSIENT.has(v.source)) {
      this.log.push(e);
      if (this.log.length > EVENT_LOG_SIZE) this.floor = this.log.shift()?.event.seq ?? this.floor;
    }
    let n = 0;
    for (const c of this.clients) {
      if (!c.want(v.source)) continue;
      c.push(e);
      n++;
    }
    return n;
  }

  /** How many events source has published so far (a plugin's subscription counts them from its start). */
  published(source: EventSource): number {
    return this.counts.get(source) ?? 0;
  }

  /** A stream's own event (a snapshot's, a heartbeat): the epoch, no seq. */
  own(event: EventInit): EventInit {
    return { ...event, seq: 0n, epoch: this.epochValue };
  }

  /**
   * join: registers a stream for the sources `want` accepts now. With since inside the log
   * (and the epoch the stream last saw being this one) it also returns the kept events after
   * since that the stream wants: the stream then skips its snapshots.
   */
  join(signal: AbortSignal, want: (s: EventSource) => boolean, since = 0n, sinceEpoch = ""): HubClient {
    const queue: SourcedEvent[] = [];
    let wake: (() => void) | null = null;
    const state = { ended: false };
    const client: Client = {
      want,
      push: (e) => {
        queue.push(e);
        wake?.();
      },
      end: () => {
        state.ended = true;
        wake?.();
      },
    };
    this.clients.add(client);
    const leave = () => {
      this.clients.delete(client);
      signal.removeEventListener("abort", client.end);
    };
    signal.addEventListener("abort", client.end);
    let from = since;
    if (sinceEpoch !== "" && sinceEpoch !== this.epochValue) from = 0n;
    const replay = from === 0n || from < this.floor || from > this.seq ? undefined : this.log.filter((e) => (e.event.seq ?? 0n) > from && want(e.source));
    async function* live(): AsyncGenerator<SourcedEvent> {
      try {
        while (!signal.aborted && !state.ended) {
          const next = queue.shift();
          if (next !== undefined) {
            yield next;
            continue;
          }
          await new Promise<void>((r) => {
            wake = r;
          });
          wake = null;
        }
      } finally {
        leave();
      }
    }
    if (signal.aborted) leave();
    return { replay, live: live(), leave };
  }

  /** Hub.subscribe's shape: `initial` first, then every event published, all sources. */
  async *subscribe(signal: AbortSignal, initial: readonly SourcedEvent[] = []): AsyncGenerator<SourcedEvent> {
    const { live } = this.join(signal, () => true);
    for (const e of initial) yield { source: e.source, event: this.own(e.event) };
    yield* live;
  }

  /** Ends every stream, as the daemon going away does. */
  endAll(): void {
    for (const c of [...this.clients]) c.end();
  }

  /** A new daemon instance: a new epoch, the numbering and the log start over. */
  restart(): void {
    this.endAll();
    this.epochValue = newEpoch();
    this.seq = 0n;
    this.floor = 0n;
    this.log.length = 0;
  }
}
